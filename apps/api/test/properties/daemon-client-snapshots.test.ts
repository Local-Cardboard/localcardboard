import { copyFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshCardNames } from "@/db/card-names";
import { publishImports } from "@/db/publish-search";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { searchWithTimeLimit, type SearchRequest } from "@/db/search/engine";
import { cardsAnswerReads, suggest } from "@/db/search/suggest";
import { loadShops } from "@/db/shops";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { searchWords } from "@/lib/search/words";
import { runSnapshot } from "@/tools/searchd-snapshot";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import * as fixtures from "../search-fixtures";
import { runs } from "./runs";

const availability = daemonTestGate("test/properties/daemon-client-snapshots.test.ts");

interface Card {
  id: string;
  oracle_id?: string;
  name: string;
  set: string;
  type_line?: string;
  oracle_text?: string;
  flavor_text?: string;
  artist?: string;
  watermark?: string;
  mana_cost?: string;
  collector_number: string;
  released_at: string;
  finishes: ("nonfoil" | "foil" | "etched")[];
  keywords?: string[];
}

// Every real printing the search tests use, and some of the well-known cards that names
// are suggested for.
const lines = new Map<string, string>();
for (const list of [
  ...Object.entries(fixtures)
    .filter(([name]) => name.endsWith("Lines") && name !== "suggestCardLines")
    .map(([, value]) => value as string[]),
  fixtures.suggestCardLines.slice(0, 120),
]) {
  for (const line of list) {
    const { id, object } = JSON.parse(line) as { id: string; object?: string };
    if (object === "set" || lines.has(id)) continue;
    try {
      if (processPrintingLine(line, 1).kind === "printing") lines.set(id, line);
    } catch {
      // Not a printing, such as a set.
    }
  }
}
const cards = [...lines.values()].map((line) => JSON.parse(line) as Card);
const wordsIn = (text = "") => text.toLowerCase().match(/[a-z0-9']+/g) ?? [];
const oneOf = (read: (card: Card) => string[]) =>
  fc.constantFrom(...new Set(cards.flatMap(read).filter((value) => value !== "")));
const quoted = (value: fc.Arbitrary<string>) => value.map((text) => `"${text.replace(/"/g, "")}"`);
const phraseOf = (read: (card: Card) => string | undefined) =>
  quoted(
    fc
      .tuple(
        fc.constantFrom(...cards.map(read).filter((text) => text !== undefined)),
        fc.nat({ max: 200 }),
        fc.integer({ min: 1, max: 24 }),
      )
      .map(([text, from, length]) => text.slice(from % text.length).slice(0, length)),
  );
const letters = fc.string({ unit: fc.constantFrom(..."aeioulnrst"), minLength: 1, maxLength: 4 });
const pattern = fc.constantFrom(
  ..."/^s/ /ring$/ /[0-9]+/ /./ /(/ /\\bdragon\\b/ /a.*e/ /^[^aeiou]+$/ /~/ /\\+1\\/\\+1/".split(
    " ",
  ),
);
const number = fc.oneof(
  fc.integer({ min: -1, max: 12 }).map(String),
  fc.constantFrom("0.5", "1.5", "2.0", "+1", "*", "1995", "2020", "100", "5000", "even", "odd"),
  fc.constantFrom("pow", "tou", "mv", "loy", "abc"),
);
const symbols = fc
  .array(fc.constantFrom(..."W U B R G C X 0 1 2 3 W/U B/G 2/W G/P S".split(" ")), {
    minLength: 1,
    maxLength: 4,
  })
  .map((list) => list.map((symbol) => `{${symbol}}`).join(""));
const colours = fc.oneof(
  fc.string({ unit: fc.constantFrom(..."wubrgcm"), minLength: 1, maxLength: 4 }),
  fc.constantFrom("azorius", "jund", "colorless", "multicolor", "red", "2", "5"),
);
const text = (read: (card: Card) => string | undefined) =>
  fc.oneof(
    oneOf((card) => wordsIn(read(card))),
    phraseOf(read),
    letters,
    pattern,
  );
const set = oneOf((card) => [card.set]);
const price = fc.constantFrom("0", "0.5", "1", "1.00", "2.5", "2.49", "10", "100", "abc");

// What to type after each word. A listed word's values come from its list.
const VALUES: Record<string, fc.Arbitrary<string>> = {
  name: text((card) => card.name),
  t: text((card) => card.type_line),
  o: text((card) => card.oracle_text),
  fo: text((card) => card.oracle_text),
  ft: text((card) => card.flavor_text),
  kw: oneOf((card) => (card.keywords ?? []).map((keyword) => `"${keyword}"`)),
  a: fc.oneof(
    oneOf((card) => wordsIn(card.artist)),
    phraseOf((card) => card.artist),
  ),
  wm: oneOf((card) => wordsIn(card.watermark)),
  border: fc.constantFrom("black", "white", "silver", "borderless", "gold", "pink"),
  c: colours,
  id: colours,
  produces: colours,
  m: fc.oneof(
    symbols,
    oneOf((card) => [card.mana_cost ?? ""]),
  ),
  devotion: symbols,
  s: set,
  b: set,
  g: set,
  in: fc.oneof(set, fc.constantFrom("rare", "paper", "core", "ja", "nowhere")),
  cn: fc.oneof(
    oneOf((card) => [card.collector_number]),
    number,
  ),
  oracleid: oneOf((card) => [card.oracle_id ?? ""]),
  date: fc.oneof(
    oneOf((card) => [card.released_at]),
    fc.constantFrom("2020", "2020-13", "lea", "now"),
  ),
  lang: fc.constantFrom("en", "ja", "any", "german", "klingon", "xx"),
  shop: fc.constantFrom("downtown", "midtown", "okc", "test", "test-downtown", "unlisted", "x"),
  shopprice: price,
  usd: price,
  usdfoil: price,
  function: fc.constantFrom("removal", "ramp"),
  art: fc.constantFrom("dragon", "zircon"),
};
const COMPARISONS = [":", "=", "!=", "<", "<=", ">", ">="];

function termOf(words: string[]) {
  return fc.constantFrom(...words).chain((word) => {
    const { comparisons, comparesNumbers, values, aliases = [] } = searchWords[word]!;
    const value =
      VALUES[word] ??
      (values ? fc.constantFrom(...Object.keys(values)) : comparesNumbers ? number : letters);
    return fc
      .tuple(
        fc.constantFrom(word, word, word, ...aliases),
        fc.oneof(
          { arbitrary: fc.constantFrom(...(comparisons ?? COMPARISONS)), weight: 12 },
          { arbitrary: fc.constantFrom(...COMPARISONS), weight: 1 },
        ),
        fc.oneof({ arbitrary: value, weight: 12 }, { arbitrary: letters, weight: 1 }),
      )
      .map((parts) => parts.join(""));
  });
}

const words = Object.keys(searchWords);
const isOption = (word: string) => searchWords[word]!.kind === "display-option";
const nameWord = oneOf((card) => wordsIn(card.name));
const plain = fc.oneof(
  { arbitrary: nameWord, weight: 4 },
  { arbitrary: phraseOf((card) => card.name), weight: 1 },
  { arbitrary: oneOf((card) => [`!"${card.name.replace(/"/g, "")}"`]), weight: 1 },
);
const { part } = fc.letrec<{ part: string }>((tie) => ({
  part: fc.oneof(
    { depthSize: "small", withCrossShrink: true },
    { arbitrary: plain, weight: 3 },
    { arbitrary: termOf(words.filter((word) => !isOption(word))), weight: 9 },
    { arbitrary: tie("part").map((inner) => `-${inner}`), weight: 2 },
    {
      arbitrary: fc
        .tuple(tie("part"), fc.constantFrom(" or ", " "), tie("part"))
        .map(([left, join, right]) => `(${left}${join}${right})`),
      weight: 3,
    },
  ),
}));
const anySearch: fc.Arbitrary<SearchRequest> = fc.record(
  {
    text: fc
      .tuple(
        fc.array(part, { minLength: 1, maxLength: 3 }),
        fc.constantFrom(" ", " ", " or "),
        fc.array(termOf(words.filter(isOption)), { maxLength: 2 }),
      )
      .map(([parts, join, options]) => [parts.join(join), ...options].join(" ")),
    area: fc.record({
      place: fc.constant(fixtures.testPoint),
      miles: fc.constantFrom(1, 10, 100),
    }),
    page: fc.constantFrom(1, 1, 2, 3),
    pageSize: fc.constantFrom(1, 3, 10, 60),
    includeUnstocked: fc.boolean(),
  },
  { requiredKeys: ["text"] },
);

const typo = fc
  .tuple(nameWord, nameWord, fc.nat(), fc.constantFrom("swap", "drop", "double", "keep"))
  .map(([first, second, at, change]) => {
    const typed = `${first} ${second}`;
    const k = at % typed.length;
    if (change === "keep") return typed;
    if (change === "drop") return typed.slice(0, k) + typed.slice(k + 1);
    if (change === "double") return typed.slice(0, k + 1) + typed.slice(k);
    return typed.slice(0, k) + (typed[k + 1] ?? "") + typed[k] + typed.slice(k + 2);
  });
const cardName = oneOf((card) => [card.name]);
const typedName = fc.oneof(
  fc
    .tuple(cardName, fc.integer({ min: 1, max: 40 }))
    .map(([name, length]) => name.toLowerCase().slice(0, length)),
  typo,
  fc.tuple(nameWord, nameWord).map((both) => both.join(" ")),
  fc.tuple(cardName, nameWord).map(([name, word]) => `${name} or ${word}`),
  letters,
);

describe.skipIf(availability.skip)("the search daemon", () => {
  let database: TestDatabase;
  let running: RunningDaemon;

  beforeAll(async () => {
    const binary = availability.requireBinary();
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, fixtures.testShops);
    const sets = new Map(
      [...fixtures.suggestSetLines, ...fixtures.setListLines].map((line) => [
        (JSON.parse(line) as { code: string }).code,
        line,
      ]),
    );
    await fixtures.loadSets(database, [...sets.values()]);
    await fixtures.loadPrintings(database, [...lines.values()]);
    await database.db.execute(sql`ANALYZE card_printing`);
    await refreshCardNames(database.db);
    await fixtures.loadPrices(
      database,
      cards
        .filter((_, k) => k % 3 === 0)
        .flatMap(({ id, finishes }, k) =>
          finishes.map((finish) => ({
            ...{ scryfallId: id, finish },
            price: ["0.50", "1.00", "2.50", "12.00"][k % 4]!,
          })),
        ),
    );
    await fixtures.loadStock(
      database,
      cards
        .filter((_, k) => k % 2 === 0)
        .flatMap(({ id, finishes }, k) =>
          fixtures.testShops
            .filter((_shop, n) => (k + n) % 3 !== 0)
            .map(({ slug }, n) => ({
              ...{ shop: slug, scryfallId: id, finish: finishes[k % finishes.length] },
              condition: (["near_mint", "lightly_played", "damaged"] as const)[(k + n) % 3],
              lang: k % 11 === 0 ? "ja" : "en",
              quantity: k % 7 === 0 ? 0 : (k % 3) + 1,
              shopPrice: k % 13 === 0 ? null : ["1.00", "2.49", "2.50", "30.00"][(k + n) % 4],
            })),
        ),
    );
    running = await startSearchDaemon(binary, "lcb-daemon-client-property-");
  });

  beforeEach(async () => {
    await verified(database, running.checkedGeneration());
    vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  });

  afterEach(() => {
    closeSearchDaemons();
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    try {
      await running?.stop();
    } finally {
      await closeDaemonDatabase(database);
    }
  });

  const LONG_MS = 30_000;

  async function onPostgres<T>(work: () => Promise<T>): Promise<T> {
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    try {
      return await work();
    } finally {
      vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
    }
  }

  it("finds the same cards, shops, prices, order and warnings as Postgres for any search", async () => {
    // Every word a player can type is tried.
    expect(Object.keys(VALUES).filter((word) => !searchWords[word])).toEqual([]);
    let found = 0;
    let asked = 0;
    await fc.assert(
      fc.asyncProperty(anySearch, async (request) => {
        const daemon = await searchWithTimeLimit(database.db, request, LONG_MS, () => {
          throw new Error("the daemon left this search to Postgres");
        });
        const postgres = await onPostgres(() => searchWithTimeLimit(database.db, request, LONG_MS));
        expect(daemon).toEqual(postgres);
        asked++;
        if (postgres.ok && postgres.total > 0) found++;
      }),
      // About half find something. Of 40, too few did about once in 10,000 runs (LCB-517).
      runs(80),
    );
    expect(found).toBeGreaterThan(asked / 5);
  });

  it("suggests the same names as Postgres for anything a player types", async () => {
    let suggested = 0;
    await fc.assert(
      fc.asyncProperty(typedName, async (typed) => {
        const ask = async () => ({
          names: await suggest(database.db, typed),
          read: await cardsAnswerReads(database.db, typed),
        });
        const daemon = await ask();
        const postgres = await onPostgres(ask);
        expect(daemon).toEqual(postgres);
        if (JSON.stringify(postgres.names).includes('"cardKey"')) suggested++;
      }),
      runs(25),
    );
    expect(suggested).toBeGreaterThan(3);
  });

  it("answers a search or suggestion only from the snapshot it asks for (#966)", async () => {
    // The requests the site really sends, with the snapshot each one names.
    const call = vi.spyOn(DaemonConnection.prototype, "call");
    await searchWithTimeLimit(database.db, { text: "bolt or t:dragon" }, LONG_MS);
    await suggest(database.db, "bolt");
    const requests = call.mock.calls.map(([body]) => body).filter(({ gen }) => gen !== undefined);
    call.mockRestore();
    expect(requests.map(({ op }) => op).sort()).toEqual(["search", "suggest"]);
    const own = running.checkedGeneration();
    const hex = fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), maxLength: 65 });
    const other = fc.oneof(
      fc.string({
        unit: fc.constantFrom(..."0123456789abcdef"),
        minLength: 64,
        maxLength: 64,
      }),
      hex,
      hex.map((more) => own + more),
      fc.nat({ max: 63 }).map((length) => own.slice(0, length)),
      fc
        .nat({ max: 63 })
        .map((k) => own.slice(0, k) + (own[k] === "0" ? "1" : "0") + own.slice(k + 1)),
      fc.constantFrom<unknown>(own.toUpperCase(), ` ${own}`, null, 0, true, [own], { own }),
    );
    const connection = new DaemonConnection(running.socket, () => {});
    try {
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom(...requests),
          fc.oneof({ arbitrary: fc.constant(own), weight: 1 }, { arbitrary: other, weight: 4 }),
          async (request, gen) => {
            const reply = await connection.call({ ...request, gen }, 5_000);
            if (gen === own) expect(reply.ok).toBe(true);
            else expect(reply).toMatchObject({ ok: false, error: "stale generation" });
          },
        ),
        runs(100),
      );
    } finally {
      connection.close();
    }
  });

  describe("after a publish", () => {
    const start = fc.record({
      // Which of two snapshots Postgres names, the file holds and the daemon serves.
      row: fc.constantFrom("first", "second", "none"),
      file: fc.constantFrom("first", "second", "missing", "damaged"),
      serves: fc.constantFrom("first", "second"),
      waiting: fc.constantFrom("nothing", "stock", "cards"),
    });

    it("Postgres, the file and the daemon hold one snapshot, whatever each held before (#966)", async () => {
      const second = join(running.folder, "second.bin");
      const out = join(running.folder, "published.bin");
      expect(runSnapshot(["--binary", running.binary, "--out", second])).toBe(0);
      const paths = { first: running.snapshot, second };
      const generations = {
        first: running.checkedGeneration(),
        second: running.checkedGeneration(second),
        none: null,
      };
      vi.stubEnv("LCB_SEARCH_SNAPSHOT", out);
      vi.stubEnv("LCB_SEARCH_FULL_BUILD", "allow");
      try {
        await fc.assert(
          fc.asyncProperty(start, async ({ row, file, serves, waiting }) => {
            rmSync(out, { force: true });
            if (file === "damaged") writeFileSync(out, "old format");
            else if (file !== "missing") copyFileSync(paths[file], out);
            await running.ask({ op: "reload", path: paths[serves] });
            const revision = waiting === "nothing" ? 7 : 8;
            const cards = waiting === "cards" ? 8 : 7;
            await database.rows(sql`UPDATE search_publication SET revision = ${revision},
              full_revision = ${cards}, published_revision = 7, generation = ${generations[row]}`);

            const agreed = row === file && row === serves;
            const published = await publishImports(running.binary);
            const [saved] = await database.rows<{ generation: string; revisions: string }>(
              sql`SELECT generation,
                concat_ws(' ', revision, full_revision, published_revision) AS revisions
                FROM search_publication`,
            );
            const { generation } = saved!;
            expect(saved!.revisions).toBe(`${revision} ${cards} ${revision}`);
            expect(running.checkedGeneration(out)).toBe(generation);
            expect((await running.ask({ op: "ping" })).generation).toBe(generation);
            if (agreed && waiting === "nothing") {
              expect(published).toEqual({ status: "idle" });
              expect(generation).toBe(generations[row]);
            } else {
              const refresh = agreed && waiting === "stock" ? "stock" : "full";
              expect(published).toMatchObject({ status: "published", refresh, generation });
              expect(Object.values(generations)).not.toContain(generation);
            }
          }),
          {
            ...runs(4),
            examples: (
              [
                ["first", "missing", "first", "nothing"],
                ["first", "first", "first", "nothing"],
                ["first", "first", "first", "stock"],
              ] as const
            ).map(
              ([row, file, serves, waiting]) => [{ row, file, serves, waiting }] satisfies [object],
            ),
          },
        );
      } finally {
        await running.ask({ op: "reload", path: running.snapshot });
      }
    }, 60_000);
  });
});
