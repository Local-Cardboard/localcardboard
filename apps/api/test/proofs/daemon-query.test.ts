import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { snapshotPlan } from "@/db/search/closed-sql";
import { SearchDaemon } from "@/db/search/daemon-client";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { search } from "@/db/search/engine";
import { countedShopOrder, loadShops } from "@/db/shops";
import { isShown } from "@/db/shown-printings";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  TABLES_REPLY,
  verified,
  withSilentDaemon,
  type RunningDaemon,
} from "../search-daemon-fixture";
import {
  importSnapshot,
  loadPrices,
  loadStock,
  searchLines,
  setIdOf,
  suggestSetLines,
  testShops,
} from "../search-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

// Where the site, Postgres and the search daemon must say the same thing in three
// languages. Each law runs the real code of every side on a small domain, and
// LCB_PROOFS=full on a larger one.
const full = process.env.LCB_PROOFS === "full";

const gate = daemonTestGate("test/proofs/daemon-query.test.ts");

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => closeDaemonDatabase(database));

// Every list of up to `most` of `items`, joined.
function joined(items: string[], most: number): string[] {
  let longest = [""];
  const all = [...longest];
  for (let size = 1; size <= most; size++) {
    longest = longest.flatMap((text) => items.map((item) => text + item));
    all.push(...longest);
  }
  return all;
}

describe("the order of shops the same distance away", () => {
  const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  const inOrder = joined(["a", "b", "z", "0", "9", "-"], full ? 6 : 4)
    .filter((text) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(text))
    .sort(byBytes);

  it("is the order of bytes for the site's own warning", () => {
    expect(inOrder.toSorted((a, b) => a.localeCompare(b, "en-US"))).toEqual(inOrder);
    // Neighbours in order never tie, so the whole order is fixed.
    const tied = inOrder.filter((slug, i) => i > 0 && slug.localeCompare(inOrder[i - 1]!) === 0);
    expect(tied).toEqual([]);
  });

  // countedShopOrder leaves the collation to the database. docs/agents/server.md makes it
  // with C.UTF-8, which no check reads, and en_US.UTF-8 gives another order.
  it("is the order of bytes in Postgres if the database's collation is", async () => {
    const rows = await database.rows<{ slug: string }>(sql`
      SELECT slug FROM (
        SELECT held COLLATE "C" AS slug, NULL::float8 AS distance_miles
        FROM jsonb_array_elements_text(${JSON.stringify(inOrder)}::text::jsonb) AS t (held)
      ) AS found ORDER BY ${countedShopOrder}`);
    expect(rows.map((row) => row.slug)).toEqual(inOrder);
  });
});

describe("today", () => {
  // The format the site makes when a snapshot names its time zone.
  async function siteFormat(timeZone: string): Promise<Intl.DateTimeFormat> {
    const formats: Intl.DateTimeFormat[] = [];
    const tables = { ...TABLES_REPLY, meta: { ...TABLES_REPLY.meta, timeZone } };
    await withSilentDaemon(tables, async () => {
      const daemon = new SearchDaemon(process.env.LCB_SEARCH_SOCKET!);
      const keep = async ({ dateFormat }: { dateFormat: Intl.DateTimeFormat }) =>
        formats.push(dateFormat);
      try {
        await daemon.withTables(performance.now() + 5_000, keep, false, TABLES_REPLY.generation);
      } finally {
        daemon.close();
      }
    });
    return formats[0]!;
  }

  it.each(["America/Chicago", "UTC", "America/New_York", "Asia/Kolkata"])(
    "is the same day to the site and to Postgres at every hour in %s",
    async (timeZone) => {
      const from = Date.UTC(2026, 0, 1);
      const hours = (full ? 10 : 1) * 366 * 24;
      const rows = await database.rows<{ day: string }>(sql`
        SELECT ((${new Date(from).toISOString()}::timestamptz + n * interval '1 hour')
          AT TIME ZONE ${timeZone})::date::text AS day
        FROM generate_series(0, ${hours}) AS n ORDER BY n`);
      const format = await siteFormat(timeZone);
      const site = rows.map((_, n) => format.format(from + n * 3_600_000));
      expect(site).toEqual(rows.map((row) => row.day));
    },
  );
});

describe.skipIf(gate.skip)("the search daemon and Postgres", () => {
  const CARDS = 48;
  // Every mana cost of a few symbols, each on a card of its own.
  const COSTS = joined(["{R}", "{G}", "{R/G}", "{2}", "{12}"], full ? 3 : 2);
  let daemon: RunningDaemon | undefined;

  // Cards of four printings, whose dates, sets, languages and kinds run through every mix.
  function pickPrintings() {
    const days = ["2019-05-03", "2024-02-09", "2024-02-09", "2099-01-01"];
    const sets = ["m11", "pdom", "uma", "blb"];
    const prices = [null, "0.25", "3.00", "3.00"];
    return Array.from({ length: CARDS * 4 }, (_, n) => {
      const [k, at] = [Math.floor(n / 4), n % 4];
      const mix = (n * 2_654_435_761) % 2 ** 32;
      const pick = <T>(values: T[], shift: number) =>
        values[Math.floor(mix / 2 ** shift) % values.length]!;
      const set = pick(sets, 5);
      const id = 5_000 + n;
      return {
        price: pick(prices, 9),
        shops: ["test-downtown", "test-midtown"].filter((_, shop) => pick([0, 1, 2], shop) === 0),
        scryfallId: syntheticId(id),
        line: syntheticPrinting(id, {
          name: `Pick ${String(k).padStart(2, "0")}`,
          oracle_id: syntheticId(9_000 + k),
          illustration_id: syntheticId(20_000 + 2 * k + (at % 2)),
          set,
          set_id: setIdOf(set),
          collector_number: `${1 + (mix % 40)}${pick(["", "s", "★"], 3)}`,
          released_at: pick(days, 7),
          lang: pick(["en", "en", "ja"], 11),
          promo: pick([true, false], 13),
          promo_types: pick([["universesbeyond"], ["prerelease"], undefined], 15),
          frame_effects: pick([undefined, ["showcase"]], 17),
          rarity: pick(["common", "rare", "mythic"], 19),
          artist: pick(["Ann Ray", "Bo Lee"], 21),
          finishes: ["nonfoil", "foil"],
          edhrec_rank: k % 3 === 0 ? undefined : 100 + k,
        }),
      };
    });
  }

  beforeAll(async () => {
    await resetScryfall(database);
    await resetShops(database);
    await loadShops(database.db, testShops);
    const picks = pickPrintings();
    await importSnapshot(database, {
      sets: suggestSetLines,
      printings: [
        ...searchLines,
        ...picks.map((pick) => pick.line),
        ...COSTS.map((mana_cost, k) =>
          syntheticPrinting(7_000 + k, {
            name: `Tally ${k}`,
            oracle_id: syntheticId(8_000 + k),
            type_line: "Creature — Elf",
            mana_cost,
          }),
        ),
        syntheticPrinting(6_999, {
          name: "Marauder",
          oracle_id: syntheticId(7_999),
          oracle_text: "Whenever this creature attacks, exile a card at random",
        }),
      ],
    });
    await loadPrices(
      database,
      picks.flatMap(({ price, scryfallId }) =>
        price === null ? [] : [{ scryfallId, finish: "nonfoil" as const, price }],
      ),
    );
    await loadStock(
      database,
      picks.flatMap(({ shops, scryfallId }) => shops.map((shop) => ({ shop, scryfallId }))),
    );
    daemon = await startSearchDaemon(gate.requireBinary(), "lcb-proofs-");
    await verified(database, daemon.checkedGeneration());
  });

  afterAll(async () => {
    await daemon?.stop();
  });

  // A request nested `levels` deep, by lists, by objects or by both in turn.
  function nested(levels: number, kind: "lists" | "objects" | "both"): Record<string, unknown> {
    let x: unknown = 0;
    for (let level = 2; level <= levels; level++) {
      x = kind === "lists" || (kind === "both" && level % 2 === 0) ? [x] : { x };
    }
    return { op: "ping", x };
  }

  // What the daemon answers a request sent without the site's own check.
  async function answered(body: object): Promise<Record<string, unknown>> {
    const socket = connect({ path: `\0${daemon!.socket.slice(1)}` });
    try {
      const json = Buffer.from(JSON.stringify({ id: 1, ...body }));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(json.length);
      socket.write(Buffer.concat([head, json]));
      let held = Buffer.alloc(0);
      for await (const chunk of socket) {
        held = Buffer.concat([held, chunk as Buffer]);
        if (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) break;
      }
      return JSON.parse(held.toString("utf8", 4)) as Record<string, unknown>;
    } finally {
      socket.destroy();
    }
  }

  it.each(["lists", "objects", "both"] as const)(
    "the site refuses exactly the requests nested too deep to read, by %s",
    async (kind) => {
      const connection = new DaemonConnection(daemon!.socket, vi.fn());
      try {
        const some = [1, 2, 3, 64, 126, 127, 128, 129, 200];
        for (const levels of full ? Array.from({ length: 200 }, (_, n) => n + 1) : some) {
          const body = nested(levels, kind);
          const refusal = await connection.call(body, 5_000).then(
            (reply) => (reply.ok ? undefined : reply.error),
            (error: Error) => error.message,
          );
          const reply = await answered(body);
          if (levels <= 127) {
            expect({ levels, refusal, ok: reply.ok }).toEqual({ levels, ok: true });
          } else {
            expect(refusal).toMatch(/nested over 127 levels/);
            expect({ levels, id: reply.id }).toEqual({ levels, id: null });
            expect(reply.error).toMatch(/recursion limit exceeded/);
          }
        }
      } finally {
        connection.close();
      }
    },
  );

  // A snapshot holds each yes-or-no word's answer at the place the site looks it up by. So
  // that any two answers in each other's places show, each word gets a condition of its own
  // here: true, false or unknown by a hash of the printing and the word's place.
  it("find each word a snapshot answers in advance at the word's own place", async () => {
    const plan = snapshotPlan();
    const keys = plan.terms.map((term) => term.key);
    expect(keys.length).toBeGreaterThan(300);
    const { meta } = await daemon!.ask({ op: "meta" });
    expect((meta as { closedKeys: string[] }).closedKeys).toEqual(keys);

    const hash = (k: string) => `(hashtextextended("card_printing"."scryfall_id"::text, ${k}) & 3)`;
    const answer = (k: number) => `CASE ${hash(String(k))} WHEN 0 THEN true WHEN 1 THEN false END`;
    const terms = keys.map((key, k) => ({ key, sql: answer(k) }));
    const [planned, built] = ["own-plan.json", "own.lcb-snap.bin"].map((file) =>
      join(daemon!.folder, file),
    ) as [string, string];
    writeFileSync(planned, JSON.stringify({ ...plan, terms }));
    const build = ["build", "--closed-sql", planned, "--out", built];
    expect(spawnSync(daemon!.binary, build, { stdio: "ignore" }).status).toBe(0);

    const place = sql.raw(hash("k"));
    const right = await database.rows<{ yes: string[]; no: string[] }>(sql`
      SELECT array_agg(scryfall_id::text ORDER BY scryfall_id) FILTER (WHERE ${place} = 0) AS yes,
        array_agg(scryfall_id::text ORDER BY scryfall_id) FILTER (WHERE ${place} = 1) AS no
      FROM card_printing, generate_series(0, ${keys.length - 1}) AS k
      WHERE ${isShown} GROUP BY k ORDER BY k`);
    expect(new Set(right.map((row) => row.yes.join())).size).toBe(keys.length);

    const connection = new DaemonConnection(daemon!.socket, vi.fn());
    const finds = async (k: number, n: boolean) => {
      const reply = await connection.call(
        {
          op: "search",
          today: 0,
          hidden: [],
          leaves: [{ p: { op: "closed", k } }],
          tree: { l: 0, n },
          copy: false,
          extrasAll: true,
          unique: "prints",
          order: "name",
          desc: false,
          unstocked: true,
          page: 1,
          pageSize: 5_000,
        },
        5_000,
      );
      return (reply.rows as unknown[][]).map((row) => row[3] as string).sort();
    };
    try {
      await daemon!.ask({ op: "reload", path: built });
      for (const [k, key] of keys.entries()) {
        expect({ key, yes: await finds(k, false) }).toEqual({ key, yes: right[k]!.yes });
        if (!full && k % 8 > 0) continue;
        expect({ key, no: await finds(k, true) }).toEqual({ key, no: right[k]!.no });
      }
    } finally {
      connection.close();
      await daemon!.ask({ op: "reload", path: daemon!.snapshot });
    }
  });

  async function shown(socket: string, text: string, includeUnstocked: boolean) {
    vi.stubEnv("LCB_SEARCH_SOCKET", socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    const result = await search(database.db, { text, includeUnstocked, pageSize: 250 });
    if (!result.ok) throw new Error(result.refusal);
    return result.cards.map((card) => `${card.name} ${card.printing.scryfallId} ${card.inStock}`);
  }

  const PREFERENCES = [
    ...["best", "oldest", "newest", "promo", "default", "atypical", "usd-low", "usd-high"],
    ...["universesbeyond", "notuniversesbeyond"],
  ];
  it.each(PREFERENCES)("show the same printing of each card with prefer:%s", async (preference) => {
    const some: [string, boolean][] = [
      ["cards", true],
      ["art", false],
    ];
    const more: [string, boolean][] = [
      ["cards", false],
      ["art", true],
    ];
    for (const [unique, unstocked] of full ? [...some, ...more] : some) {
      const text = `pick unique:${unique} prefer:${preference}`;
      const right = await shown("", text, unstocked);
      expect(right.length).toBeGreaterThan(CARDS / 2);
      expect(await shown(daemon!.socket, text, unstocked)).toEqual(right);
    }
  });

  // Each counts over all of a card's printings, whatever else the search narrows them to.
  const COUNTS = [
    ...["prints=4", "prints>=4 lang:ja", "papersets>=3 r:mythic", "illustrations=2 s:blb"],
    ...["is:unique", "-is:unique lang:ja", "in:blb s:uma", "-in:blb s:uma", "in:mythic r:common"],
  ];
  it.each(COUNTS)("find the same printings for %s", async (count) => {
    const text = `${count} unique:prints`;
    const right = await shown("", text, true);
    expect(right.length).toBeGreaterThan(0);
    expect(await shown(daemon!.socket, text, true)).toEqual(right);
  });

  const COMPARISONS = full ? [":", "=", "!=", "<", "<=", ">", ">="] : [":", "!=", "<", ">"];
  const MANA = [
    "m{R}",
    "m{2}{R}",
    "m{R/G}{R}",
    "m{14}",
    "devotion{R}",
    "devotion{R}{R}",
    "devotion{R/G}",
  ];
  it.each(MANA)("count the same mana for %s by every comparison", async (word) => {
    for (const comparison of COMPARISONS) {
      const text = `tally unique:prints ${word.replace("{", `${comparison}{`)}`;
      const right = await shown("", text, true);
      if (comparison === ":") expect(right.length).toBeGreaterThan(0);
      expect(await shown(daemon!.socket, text, true), text).toEqual(right);
    }
  });

  // The daemon caps how often a pattern may go back over a text (BACKTRACK_LIMIT in
  // regex_engine.rs), so one that Postgres would finish may still time out. The site
  // passes that on, and doesn't ask Postgres.
  it("say a search timed out when its pattern goes back too often", async () => {
    const text = String.raw`marauder o:/(\w+\s?)+\1xx?z/`;
    const answer = async (socket: string, fallback: string) => {
      vi.stubEnv("LCB_SEARCH_SOCKET", socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", fallback);
      return search(database.db, { text, includeUnstocked: true });
    };
    expect(await answer("", "off")).toMatchObject({ ok: true, total: 0 });
    for (const fallback of ["off", "postgres"]) {
      const late = { ok: false, refusal: "timed-out" };
      expect(await answer(daemon!.socket, fallback)).toMatchObject(late);
    }
  });

  // Every collector number here has a digit. Postgres still puts one without in the wrong
  // place (test/counterexamples/daemon-query.test.ts).
  const ORDERS = [
    ...["name", "cmc", "released", "power", "toughness", "edhrec", "rarity", "set", "artist"],
    ...["penny", "spoiled", "color", "usd", "shopprice"],
  ];
  it.each(ORDERS)("list the same printings in the same order with order:%s", async (order) => {
    const some = ["unique:cards direction:asc", "unique:prints direction:desc"];
    const more = ["unique:cards direction:desc", "unique:prints direction:asc"];
    for (const options of full ? [...some, ...more] : some) {
      const text = `pick order:${order} ${options}`;
      const right = await shown("", text, true);
      expect(right.length).toBeGreaterThanOrEqual(CARDS);
      expect(await shown(daemon!.socket, text, true)).toEqual(right);
    }
  });
});
