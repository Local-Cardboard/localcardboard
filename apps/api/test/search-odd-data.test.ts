import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "./search-daemon-fixture";
import { importSnapshot, markMissing, setIdOf } from "./search-fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";

// Cards as Scryfall may send them, though most don't look like this: a field or a format
// left out, a printing it has dropped, a collector number with no digits. Each search is
// asked of Postgres and of the search daemon, which reads its own copy of the conditions.

const setLine = (code: string, changes: Record<string, unknown> = {}) =>
  JSON.stringify({
    ...{ object: "set", id: setIdOf(code), code, name: `Set ${code}`, set_type: "expansion" },
    ...{ released_at: "2020-01-01", digital: false, card_count: 1 },
    icon_svg_uri: "https://svgs.scryfall.io/sets/default.svg",
    ...changes,
  });

// A printing of a card of its own, unless `changes` name another card's oracle ID.
const printing = (n: number, name: string, changes: Record<string, unknown> = {}) =>
  syntheticPrinting(n, {
    ...{ name, oracle_id: syntheticId(1_000 + n), oracle_text: "", collector_number: `${n}` },
    ...{ set: "aaa", set_id: setIdOf("aaa"), released_at: "2020-01-01" },
    all_parts: undefined,
    ...changes,
  });
const inSet = (code: string) => ({ set: code, set_id: setIdOf(code) });
const cardOf = (n: number) => ({ oracle_id: syntheticId(1_000 + n) });
const LEGAL_NOWHERE = { legalities: { vintage: "not_legal" }, type_line: "Contraption" };
const face = (changes: Record<string, unknown>) => ({
  ...{ object: "card_face", name: "Unlisted Layout", mana_cost: "{R}", type_line: "Instant" },
  ...{ oracle_text: "", ...changes },
});

const printings = [
  printing(1, "Usual Card", { flavor_text: "Usual." }),
  printing(2, "Modern Alone", { legalities: { modern: "legal" } }),
  printing(3, "Null Cost", { mana_cost: null }),
  printing(4, "Dated Number", { collector_number: "20261231001" }),
  printing(5, "Unlisted Layout", {
    ...{ layout: "new_layout", flavor_text: "Seen before." },
    card_faces: [face({}), face({ flavor_text: "Seen before." })],
  }),
  printing(6, "Lim-Du\u0302l's Vault"),
  // One card's three printings, numbered as Secret Lair numbers its own.
  ...["12", "SCTLR", "3"].map((collector_number, k) =>
    printing(10 + k, "Numbered", { ...inSet("num"), ...cardOf(10), collector_number }),
  ),
  // Two printings that share a set, a number and a day, the later ID stored first.
  printing(21, "Twin", { ...cardOf(20), lang: "ja" }),
  printing(20, "Twin", { ...cardOf(20), lang: "de", collector_number: "21" }),
  // Scryfall has dropped the printing that lists a related card.
  printing(30, "Once Related", {
    all_parts: [
      {
        ...{ object: "related_card", id: syntheticId(900), component: "token", name: "Elf" },
        ...{ type_line: "Token Creature — Elf", uri: "https://api.scryfall.com/cards/900" },
      },
    ],
  }),
  printing(31, "Once Related", cardOf(30)),
  // Scryfall has dropped the one printing of prm that wasn't a promo.
  printing(40, "Promo First", { ...inSet("prm"), promo: true }),
  printing(41, "Promo First", { ...inSet("zzy"), ...cardOf(40) }),
  printing(42, "Promo Last", inSet("zzy")),
  printing(43, "Promo Last", { ...inSet("prm"), ...cardOf(42), promo: true }),
  printing(44, "Dropped", inSet("prm")),
  // Scryfall has dropped the one printing of this card named as a shock land is.
  printing(50, "Blood Crypt"),
  printing(51, "Renamed Crypt", cardOf(50)),
  // Scryfall has dropped this card's one printing in a set of jokes.
  printing(60, "Once a Joke", { ...inSet("fun"), ...LEGAL_NOWHERE }),
  printing(61, "Once a Joke", { ...cardOf(60), ...LEGAL_NOWHERE }),
];
const MISSING = [syntheticId(30), syntheticId(44), syntheticId(50), syntheticId(60)];

const gate = daemonTestGate("test/search-odd-data.test.ts");
let database: TestDatabase;
let daemon: RunningDaemon | undefined;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetScryfall(database);
  const sets = ["aaa", "num", "prm", "zzy"].map((code) => setLine(code));
  await importSnapshot(database, {
    sets: [
      ...sets,
      setLine("und", { released_at: undefined }),
      setLine("fun", { set_type: "funny" }),
    ],
    printings,
  });
  await markMissing(database, MISSING);
  if (gate.skip) return;
  daemon = await startSearchDaemon(gate.requireBinary(), "lcb-odd-data-");
  await verified(database, daemon.checkedGeneration());
});

afterAll(async () => {
  await daemon?.stop();
  await closeDaemonDatabase(database);
});

describe.each(["Postgres", "the search daemon"])("a search %s answers", (engine) => {
  const isDaemon = engine === "the search daemon";
  const test = it.skipIf(isDaemon && gate.skip);

  const found = async (text: string) => {
    vi.stubEnv("LCB_SEARCH_SOCKET", isDaemon ? daemon!.socket : "");
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    try {
      const result = await search(database.db, { text, includeUnstocked: true, pageSize: 60 });
      if (!result.ok) throw new Error(`${text}: ${result.message}`);
      expect(result.warnings, text).toEqual([]);
      return result.cards.map((card) => ({ name: card.name, ...card.printing }));
    } finally {
      vi.unstubAllEnvs();
    }
  };
  const names = async (text: string) => (await found(text)).map(({ name }) => name);
  const numbers = async (text: string) =>
    (await found(text)).map(({ collectorNumber }) => collectorNumber);
  const ids = async (text: string) => (await found(text)).map(({ scryfallId }) => scryfallId);

  test.each(["f:vintage", "banned:vintage", "restricted:vintage", "is:hybrid", "date:und"])(
    "finds each printing once with %s or its negation, whatever its card data leaves out",
    async (text) => {
      const either = [
        ...(await ids(`${text} unique:prints`)),
        ...(await ids(`-${text} unique:prints`)),
      ];
      expect(either.toSorted()).toEqual((await ids("game:paper unique:prints")).toSorted());
      expect(either).toHaveLength(printings.length - MISSING.length);
    },
  );

  test("finds new art whatever the size of a collector number", async () => {
    expect(await names('new:art "dated number"')).toEqual(["Dated Number"]);
  });

  test("compares new:flavor by the front's flavour text, whatever the layout", async () => {
    expect(await names('new:flavor "usual card"')).toEqual(["Usual Card"]);
    expect(await names('new:flavor "unlisted layout"')).toEqual([]);
  });

  test("finds a name whose accents are separate marks by the name in quotes", async () => {
    expect(await names('"lim-dûl\'s vault"')).toEqual(["Lim-Du\u0302l's Vault"]);
    expect(await names('"lim-dul\'s vault"')).toEqual([]);
  });

  test.each(["set", "released"])(
    "turns order:%s round with the direction, a number with no digits too",
    async (order) => {
      const text = `numbered unique:prints order:${order}`;
      expect(await numbers(`${text} direction:asc`)).toEqual(["3", "12", "SCTLR"]);
      expect(await numbers(`${text} direction:desc`)).toEqual(["SCTLR", "12", "3"]);
    },
  );

  test("pictures the printing with the lower ID of two alike in all else", async () => {
    for (const prefer of ["best", "oldest", "newest", "promo", "default", "usd-low"]) {
      expect(await ids(`twin prefer:${prefer}`), prefer).toEqual([syntheticId(20)]);
    }
  });

  test("finds a card with is:related only by a printing Scryfall still lists", async () => {
    expect(await names('is:related "once related"')).toEqual([]);
    expect(await names('-is:related "once related"')).toEqual(["Once Related"]);
  });

  test("finds a card in a land cycle only by a printing Scryfall still lists", async () => {
    expect(await names('is:shockland "renamed crypt"')).toEqual([]);
  });

  test("calls a card a joke only by a printing Scryfall still lists", async () => {
    expect(await names("is:funny")).toEqual([]);
    expect(await names("t:contraption")).toEqual(["Once a Joke"]);
    expect(await names('"once a joke"')).toEqual(["Once a Joke"]);
  });

  // The oldest is the one outside the promo set and the newest the one in it, else the one
  // with the lower ID (LOC-33).
  test("counts a set as a promo set by the printings Scryfall still lists", async () => {
    for (const [prefer, first, last] of [
      ["oldest", "41", "42"],
      ["newest", "40", "43"],
    ]) {
      expect(await numbers(`"promo first" prefer:${prefer}`), prefer).toEqual([first]);
      expect(await numbers(`"promo last" prefer:${prefer}`), prefer).toEqual([last]);
    }
  });
});
