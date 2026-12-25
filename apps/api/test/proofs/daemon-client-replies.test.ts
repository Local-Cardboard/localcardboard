// Claims: what the search daemon sends back fits what the client asked for. A group's parts
// give the same cards in any order. The lists in a reply line up with what was asked and with
// the tables. Near a player, a search counts and warns about the same shops on the daemon and
// on Postgres. The daemon can read every request the client sends, and a text nested too
// deeply for it is refused. "Today" starts at the same second on both.
// Bounds: every "and" or "or" of up to three parts that hold, don't or can't be known, each
// negated or not (LCB_PROOFS=full: four), and every midnight from 2020 to 2037. The rest is
// tried on random input. LCB_PROPERTY_SCALE tries more.
// Stands for: src/db/search/daemon-search.ts (Query) and daemon-client.ts, against the built
// daemon.
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DaemonConnection, type Reply } from "@/db/search/daemon-connection";
import { closeSearchDaemons, SearchDaemon } from "@/db/search/daemon-client";
import type { Meta } from "@/db/search/daemon-ops";
import { searchWithTimeLimit, type SearchRequest } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { searchWords } from "@/lib/search/words";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import { runs } from "../properties/runs";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import {
  importSnapshot,
  loadStock,
  printingId,
  searchLines,
  setListLines,
  testShops,
} from "../search-fixtures";

const full = process.env.LCB_PROOFS === "full";
const gate = daemonTestGate("test/proofs/daemon-client-replies.test.ts");

describe.skipIf(gate.skip)("a reply of the search daemon", () => {
  let database: TestDatabase;
  let daemon: RunningDaemon | undefined;
  let connection: DaemonConnection;
  let meta: Meta;

  beforeAll(async () => {
    const binary = gate.requireBinary();
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    await loadShops(database.db, testShops);
    await importSnapshot(database, { sets: setListLines, printings: searchLines });
    const stocked = testShops.map(({ slug }) => ({ shop: slug, scryfallId: printingId("Shock") }));
    await loadStock(database, stocked);
    daemon = await startSearchDaemon(binary, "lcb-replies-");
    await verified(database, daemon.checkedGeneration());
    connection = new DaemonConnection(daemon.socket, () => {});
    meta = (await ask({ op: "meta" })).meta as Meta;
  }, 60_000);

  afterAll(async () => {
    connection?.close();
    try {
      await daemon?.stop();
    } finally {
      await closeDaemonDatabase(database);
    }
  });

  afterEach(() => {
    closeSearchDaemons();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function ask(request: Record<string, unknown>): Promise<Reply> {
    const reply = await connection.call(request, 10_000);
    expect(reply.ok, JSON.stringify(reply)).toBe(true);
    return reply;
  }

  // The same search on the daemon alone and on Postgres alone.
  async function onBoth(request: SearchRequest) {
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    const answers = [];
    for (const socket of [daemon!.socket, ""]) {
      vi.stubEnv("LCB_SEARCH_SOCKET", socket);
      answers.push(await searchWithTimeLimit(database.db, request, 5_000));
    }
    return answers;
  }

  const everything = {
    ...{ op: "search", today: 20_000, hidden: [], copy: false, extrasAll: true, unique: "cards" },
    ...{ order: "name", desc: false, unstocked: true, page: 1, pageSize: 5, dym: null },
  };

  it("holds the same cards whatever order a group's parts are sent in", async () => {
    // Each part holds, doesn't or isn't known, by its Kleene value 1, 0 or 0.5.
    const kinds = [0, 0.5, 1].flatMap((value) => [false, true].map((n) => ({ value, n })));
    const leaves = [0, 2, 1].map((v) => ({ p: { op: "const", v } }));
    const part = ({ value, n }: (typeof kinds)[number]) => ({ l: value * 2, n });
    const truth = ({ value, n }: { value: number; n: boolean }) => (n ? 1 - value : value);
    const most = full ? 4 : 3;
    let groups: (typeof kinds)[] = [[]];
    const [all] = [(await ask({ ...everything, leaves, tree: { l: 2, n: false } })).total];
    expect(all).toBeGreaterThan(10);
    let asked = 0;
    for (let size = 1; size <= most; size++) {
      groups = groups.flatMap((group) => kinds.map((kind) => [...group, kind]));
      const searches = groups.flatMap((parts) =>
        ["and", "or"].flatMap((j) => [false, true].map((n) => ({ parts, j, n }))),
      );
      asked += searches.length;
      for (let k = 0; k < searches.length; k += 100) {
        await Promise.all(
          searches.slice(k, k + 100).map(async ({ parts, j, n }) => {
            const tree = { j, n, c: parts.map(part) };
            const { total } = await ask({ ...everything, leaves, tree });
            const values = parts.map(truth);
            const value = j === "and" ? Math.min(...values) : Math.max(...values);
            const holds = truth({ value, n }) === 1;
            expect(total, JSON.stringify(tree)).toBe(holds ? all : 0);
          }),
        );
      }
    }
    expect(asked).toBe(full ? 6_216 : 1_032);
  }, 120_000);

  const place = fc.record({
    lat: fc.oneof(fc.double({ min: -90, max: 90, noNaN: true }), fc.constantFrom(36.154, 35.4676)),
    lng: fc.oneof(
      fc.double({ min: -180, max: 180, noNaN: true }),
      fc.constantFrom(-95.9928, -97.5164),
    ),
  });
  const miles = fc.oneof(
    fc.constantFrom(1, 5, 10, 25, 50, 100, 12_500),
    fc.double({ min: 0.001, max: 13_000, noNaN: true }),
  );

  it("lists as many answers as were asked for, and shops the tables hold", async () => {
    const { shops, sets } = meta;
    const listed = Object.values(shops).map((column) => column.length);
    expect(new Set(listed)).toEqual(new Set([4]));
    expect(new Set(Object.values(sets).map((column) => column.length)).size).toBe(1);
    const word = fc.string({ maxLength: 6 });
    await fc.assert(
      fc.asyncProperty(place, miles, fc.array(word), fc.boolean(), async (at, far, words, near) => {
        const [checked, counted, away, found] = await Promise.all([
          ask({ op: "regex_check", patterns: words }),
          ask({ op: "tags", keys: words.map((name) => `art|${name}`), hidden: [] }),
          ask({ op: "distances", ...at }),
          ask({
            ...{
              ...everything,
              unstocked: false,
              pageSize: 175,
              leaves: [{ p: { op: "const", v: 1 } }],
            },
            ...{ tree: { l: 0, n: false }, ...(near && { area: { ...at, miles: far } }) },
          }),
        ]);
        expect(checked.problems).toHaveLength(words.length);
        expect(counted.counts).toHaveLength(words.length);
        expect(away.metres).toHaveLength(shops.slug.length);
        const rows = found.rows as unknown[][];
        expect(found.images).toHaveLength(rows.length);
        const inside = (found.areaShops as [number, unknown][]).map(([k]) => k);
        expect(inside.every((k) => Number.isInteger(k) && k >= 0 && k < 4)).toBe(true);
        for (const row of rows) {
          expect(row.length % 2).toBe(0);
          for (let z = 8; z < row.length; z += 2) expect(inside).toContain(row[z]);
        }
      }),
      runs(50),
    );
  }, 120_000);

  // PostGIS rounds a distance to 10 nanometres, and the daemon can round it apart.
  const roundedApart = (found: Awaited<ReturnType<typeof onBoth>>[number]) =>
    found.ok
      ? {
          ...found,
          cards: found.cards.map((card) => ({
            ...card,
            shops: card.shops.map((shop) => ({
              ...shop,
              distanceMiles: expect.closeTo(shop.distanceMiles!, 10),
            })),
          })),
        }
      : found;

  it("counts and warns about the shops near a player as Postgres does", async () => {
    const text = testShops.map(({ slug }) => `shop:${slug}`).join(" or ");
    const warned = new Set<number>();
    await fc.assert(
      fc.asyncProperty(place, miles, async (at, far) => {
        const metres = (await ask({ op: "distances", ...at })).metres as number[];
        // Most tries end a centimetre before a shop or past it.
        const edges = metres.flatMap((away) => [away - 0.01, away + 0.01]);
        const distances = [far, ...edges.map((edge) => edge / 1_609.344)];
        for (const chosen of distances.filter((each) => each > 0)) {
          const area = { place: at, miles: chosen };
          const [onDaemon, onPostgres] = await onBoth({ text, area });
          expect(onDaemon, JSON.stringify(area)).toEqual(roundedApart(onPostgres!));
          warned.add(onDaemon!.warnings.length);
        }
      }),
      runs(2),
    );
    // The unlisted shop always gets a warning, and the others when they are too far.
    expect(warned.size).toBeGreaterThan(1);
    expect(Math.min(...warned)).toBeGreaterThan(0);
  }, 300_000);

  const orPostgres = (text: string) =>
    searchWithTimeLimit(
      database.db,
      { text, includeUnstocked: true, pageSize: 1 },
      5_000,
      () => "postgres" as const,
    );

  it("comes for any text of search words, marks and signs", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", daemon!.socket);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const sent: string[] = [];
    const { call } = DaemonConnection.prototype;
    vi.spyOn(DaemonConnection.prototype, "call").mockImplementation(function (
      this: DaemonConnection,
      body,
      ms,
    ) {
      sent.push(JSON.stringify(body));
      return call.call(this, body, ms);
    });
    const piece = fc.oneof(
      { weight: 4, arbitrary: fc.constantFrom(...Object.keys(searchWords)) },
      { weight: 4, arbitrary: fc.constantFrom(..."()()-\"'/!:=<>~*\\ .^$[]{}|") },
      { weight: 2, arbitrary: fc.constantFrom(" and ", " or ", ":", "=", ">=", " ", "1", "bolt") },
      { weight: 1, arbitrary: fc.constantFrom("🐉", "Æ", "é", "\u0301", "½", "“", "’", "İ", "𝕏") },
      { weight: 1, arbitrary: fc.string({ unit: "binary", maxLength: 3 }) },
    );
    const text = fc.array(piece, { maxLength: 60 }).map((pieces) => pieces.join(""));
    await fc.assert(
      fc.asyncProperty(text, async (typed) => {
        expect(await orPostgres(typed)).not.toBe("postgres");
      }),
      runs(150),
    );
    // Some texts are refused without asking.
    expect(sent.length).toBeGreaterThan(50);
    // A lone half of a pair is written as an escape, and the daemon refuses it.
    expect(sent.filter((request) => /\\ud[89a-f]/i.test(request))).toEqual([]);
    expect(Math.max(...sent.map((request) => Buffer.byteLength(request)))).toBeLessThan(100_000);
  }, 120_000);

  // The daemon reads JSON nested 127 deep, and each bracket takes two levels.
  it("comes for 62 brackets inside each other, and 63 are refused", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", daemon!.socket);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const nested = (depth: number) => {
      let text = "bolt";
      for (let k = 0; k < depth; k++) text = k % 2 ? `(${text} a)` : `(${text} or a)`;
      return text;
    };
    expect(await orPostgres(nested(62))).toMatchObject({ ok: true });
    expect(await orPostgres(nested(63))).toMatchObject({ ok: false, refusal: "timed-out" });
  });

  it("is read on the day Postgres calls today, on both sides of every midnight", async () => {
    const reader = new SearchDaemon(daemon!.socket);
    const day = await reader
      .withTables(
        performance.now() + 5_000,
        async ({ dateFormat }) => dateFormat,
        false,
        daemon!.checkedGeneration(),
      )
      .finally(() => reader.close());
    // What current_date is in a session of the time zone the snapshot was built in.
    const midnights = await database.rows<{ second: string; day: string }>(sql`
      SELECT extract(epoch FROM at)::bigint::text AS second,
        (at AT TIME ZONE current_setting('TimeZone'))::date::text AS day
      FROM generate_series(DATE '2020-01-01', DATE '2037-12-31', '1 day') AS midnight,
        unnest(ARRAY[-1, 0]) AS shift,
        LATERAL (SELECT midnight::timestamp AT TIME ZONE current_setting('TimeZone')
          + make_interval(secs => shift)) AS moment (at)`);
    const apart = midnights.filter((at) => day.format(Number(at.second) * 1_000) !== at.day);
    expect(apart).toEqual([]);
    expect(midnights).toHaveLength(2 * 6_575);
  });
});
