import fs, {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { inventoryRoutes, weekdays } from "@/lib/shop-file";
import { importShopFile } from "@/lib/shop-import";
import { importStockFile, STOCK_FILE_SOURCE, stockImportSource } from "@/lib/stock-import";
import { checkStock } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { resetScryfall, resetShops } from "../db";
import { withTestDatabase } from "../import-helpers";
import { syntheticId } from "../scryfall-fixtures";
import { loadPrintings, printingId, searchLine, testShops } from "../search-fixtures";
import { withoutCopies } from "../stock-alert-copies";

// Claim: the stock check reads the right things and writes a history an operator can
// trust. A shop's latest arrival is its newest accepted file, whatever order its files load
// in, every saved change to shops or stock raises the search's revision, the due day turns
// at 6 am Central time, each missed day a check sees gets one alert, a delivery closes every
// one, and they all reach the receiver in order even when a tool is killed.
// Stands for checkStock (src/tools/check-stock.ts), sendStockAlerts
// (src/tools/send-stock-alerts.ts), importStockFile, importShopFile and
// runImport (src/db/import-run.ts).
// An earlier version's incident of one day at a time is still opened, closed and sent as it was.
// Bounds: each test names its own. LCB_PROOFS=full widens them (about two minutes).
// The tests of arrivals and alerts take one step from every state, so their laws then hold
// after any number of steps. Checks and imports of one shop wait for each other
// (check-stock.test.ts and import-run.test.ts).

const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 1_800_000 };
const shop = "test-downtown";

const database = withTestDatabase();
let directory: string;
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "stock-check-proof-"));
  await resetShops(database);
  await resetScryfall(database);
  await loadShops(database.db, testShops);
  await loadPrintings(database, [searchLine("Shock"), searchLine("Firebolt")]);
});
beforeEach(() => emptyStock());
afterEach(() => vi.restoreAllMocks());
afterAll(() => rmSync(directory, { recursive: true, force: true }));

// Deleting a few rows is quicker than truncating, and these tests start over often.
const emptyStock = () =>
  database.rows(sql`WITH lines AS (DELETE FROM stock_line), dropped AS (DELETE FROM dropped_stock_line),
      arrivals AS (DELETE FROM stock_arrival), runs AS (DELETE FROM import_run)
    DELETE FROM search_publication`);

const listing = (name: string, shopPrice: string) => ({
  scryfallId: printingId(name),
  finish: "nonfoil" as const,
  condition: "near_mint" as const,
  lang: "en",
  shopPrice,
  quantity: 1,
});

const file = (name: string, contents: string, date?: string) => {
  const path = join(directory, name);
  writeFileSync(path, contents);
  if (date) utimesSync(path, new Date(date), new Date(date));
  return path;
};

// The search's revision, and every row of the tables that hold shops and stock as one text.
const stored = async () => {
  const [found] = await database.rows<{ revision: number; rows: string }>(sql`SELECT
    (SELECT coalesce(max(revision), 0)::int FROM search_publication) AS revision,
    concat_ws('|',
      (SELECT json_agg(t ORDER BY id) FROM shop AS t),
      (SELECT json_agg(t ORDER BY id) FROM shop_weekly_event AS t),
      (SELECT json_agg(t ORDER BY t::text) FROM stock_line AS t),
      (SELECT json_agg(t ORDER BY t::text) FROM dropped_stock_line AS t),
      (SELECT json_agg(t ORDER BY shop_id, source) FROM stock_arrival AS t)) AS rows`);
  return found!;
};

// The law for one import: shops and stock change only together with the search's revision.
const raisesTheRevision = async (act: () => Promise<unknown>) => {
  const before = await stored();
  await act();
  const now = await stored();
  expect(now.revision - before.revision).toBe(now.rows === before.rows ? 0 : 1);
  return now.revision > before.revision;
};

describe("a shop's latest stock arrival", () => {
  const days = ["2026-03-10T10:00:00Z", "2026-03-11T10:00:00Z", "2026-03-12T10:00:00Z"];
  const contents = [
    JSON.stringify([listing("Shock", "1.00")]),
    "[]",
    JSON.stringify([{ ...listing("Shock", "1.00"), scryfallId: syntheticId(1) }]),
    "not a stock file",
  ];
  // Another source's stock from before all of these. A forced older file can take it over
  // without being the shop's newest, and then has to put it back.
  const earlier = "2026-03-09T10:00:00Z";
  const states = [
    { loaded: undefined, other: undefined },
    ...(full ? days : [days[1]!]).flatMap((day) =>
      (full ? [0, 1] : [1]).flatMap((content) =>
        (full ? [undefined, earlier, days[1]!] : [earlier]).map((other) => ({
          loaded: { day, content },
          other,
        })),
      ),
    ),
  ];
  const steps = full
    ? days.flatMap((day) =>
        [0, 1, 2, 3].flatMap((content) => [false, true].map((force) => ({ day, content, force }))),
      )
    : [
        ...days.map((day) => ({ day, content: 0, force: true })),
        { day: days[2]!, content: 2, force: false },
      ];

  it("is its newest accepted file, and moves with the search's revision", TIMEOUT, async () => {
    let changes = 0;
    for (const { loaded, other } of states) {
      for (const { day, content, force } of steps) {
        await emptyStock();
        if (other)
          await writeShopStock(database.db, {
            shop,
            source: "other",
            arrivedAt: new Date(other),
            lines: [listing("Shock", "2.00"), listing("Firebolt", "2.00")],
          });
        if (loaded) {
          const path = file("loaded.json", contents[loaded.content]!, loaded.day);
          expect((await importStockFile(database.db, shop, path)).status).toBe("succeeded");
        }
        const next = file("next.json", contents[content]!, day);
        const load = () => importStockFile(database.db, shop, next, { force });
        if (await raisesTheRevision(load)) changes++;
        const [found] = await database.rows<{
          arrived: string | null;
          accepted: string | null;
          sameRevision: boolean;
        }>(sql`SELECT
          (SELECT arrived_at::text FROM stock_arrival JOIN shop ON shop.id = shop_id
            WHERE slug = ${shop} AND source = ${STOCK_FILE_SOURCE}) AS arrived,
          (SELECT max(file_updated_at)::text FROM import_run
            WHERE source = ${stockImportSource(shop)} AND status = 'succeeded') AS accepted,
          (SELECT max(search_revision) FROM import_run) IS NOT DISTINCT FROM
            (SELECT max(revision) FROM search_publication) AS "sameRevision"`);
        expect(found).toEqual({
          arrived: found!.accepted,
          accepted: found!.accepted,
          sameRevision: true,
        });
      }
    }
    expect([states.length * steps.length, changes]).toEqual(full ? [456, 84] : [8, 4]);
  });
});

describe("a shop's stock files", () => {
  it("leave the newest one's listings, in whatever order they load", TIMEOUT, async () => {
    // Every order of 4 files (2 orders of 3 unless in full), two of them for one time with
    // different listings. --force loads the older ones too, and each is refused.
    const files = [
      { day: 10, lines: [listing("Shock", "1.00")] },
      { day: 10, lines: [listing("Firebolt", "1.00")] },
      { day: 11, lines: [listing("Shock", "2.00")] },
      { day: 12, lines: [listing("Firebolt", "2.00")] },
    ];
    const orders = (left: number[]): number[][] =>
      left.length === 0
        ? [[]]
        : left.flatMap((i) => orders(left.filter((j) => j !== i)).map((rest) => [i, ...rest]));
    const each = full
      ? orders([0, 1, 2, 3])
      : [
          [0, 2, 1],
          [1, 0, 2],
        ];
    for (const order of each) {
      await emptyStock();
      let newest: (typeof files)[number] | undefined;
      for (const i of order) {
        const next = files[i]!;
        const date = `2026-03-${next.day}T10:00:00Z`;
        const path = file("next.json", JSON.stringify(next.lines), date);
        const { status } = await importStockFile(database.db, shop, path, { force: true });
        const isNewest = !newest || next.day > newest.day;
        expect(status, order.join()).toBe(isNewest ? "succeeded" : "failed");
        if (isNewest) newest = next;
        const held = await database.rows(sql`SELECT scryfall_id AS "scryfallId",
          shop_price::text AS "shopPrice", (extract(epoch FROM updated_at) * 1000)::float8 AS at
          FROM stock_line`);
        const { scryfallId, shopPrice } = newest!.lines[0]!;
        const at = Date.parse(`2026-03-${newest!.day}T10:00:00Z`);
        expect(held, order.join()).toEqual([{ scryfallId, shopPrice, at }]);
      }
    }
  });
});

describe("the search's revision", () => {
  it("rises with every change a shop file makes, and with nothing else", TIMEOUT, async () => {
    // Each stored field changed by itself (two of them unless in full).
    const [first, ...rest] = testShops;
    const event = { day: "fri", startsAt: "18:00", format: "modern" };
    const hours = Object.fromEntries(weekdays.map((day) => [day, [["10:00", "18:00"]]]));
    const edits: Record<string, unknown>[] = [
      { name: "New name" },
      { street: "2 Test St" },
      { city: "Owasso" },
      { state: "TX" },
      { postalCode: "74104" },
      { phone: undefined },
      { website: "https://example.com/new" },
      { location: { lat: 36.2, lng: -95.9, source: "manual" } },
      { timeZone: "America/Denver" },
      { inventoryRoute: inventoryRoutes.find((route) => route !== first!.inventoryRoute) },
      { listed: false },
      { hours, scheduleCheckedOn: "2026-03-10" },
      { weeklyEvents: [event], scheduleCheckedOn: "2026-03-10" },
      { weeklyEvents: [event, event], scheduleCheckedOn: "2026-03-10" },
    ];
    const rises = async (contents: unknown) => {
      let status: string | undefined;
      const risen = await raisesTheRevision(async () => {
        const path = file("shops.json", JSON.stringify(contents));
        ({ status } = await importShopFile(database.db, path));
      });
      return [status, risen];
    };
    for (const edit of edits.filter((_, i) => full || i % 7 === 0)) {
      const edited = [{ ...first!, ...edit }, ...rest];
      const name = JSON.stringify(edit);
      expect(await rises(edited), name).toEqual(["succeeded", true]);
      expect(await rises(edited), name).toEqual(["succeeded", false]);
      expect(await rises(testShops), name).toEqual(["succeeded", true]);
    }
    expect(await rises([...testShops, { slug: "broken" }])).toEqual(["failed", false]);
    await resetShops(database);
    expect(await rises(testShops)).toEqual(["succeeded", true]);
  });
});

const checkAt = (now: Date, changes: Partial<Parameters<typeof checkStock>[1]> = {}) =>
  checkStock(database.db, {
    slug: shop,
    firstDay: "2100-01-01",
    directory,
    now,
    service: () => "unavailable",
    ...changes,
  });

describe("the day a delivery is due", () => {
  it("turns at 6 am Central time, on the days the clocks change too", TIMEOUT, async () => {
    // The 3 days around each clock change from 2026 to 2037, every minute. In a normal run,
    // those of 2026, every 6 hours.
    const clock = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Chicago",
      dateStyle: "short",
      timeStyle: "medium",
      hourCycle: "h23",
    });
    const HOUR = 3_600_000;
    const dueOn = (at: number) => {
      const [day, time] = clock.format(at).split(", ") as [string, string];
      if (time >= "06:00:00") return day;
      return new Date(Date.parse(day) - 24 * HOUR).toISOString().slice(0, 10);
    };
    let checked = 0;
    for (let year = 2026; year <= (full ? 2037 : 2026); year++) {
      // The second Sunday in March and the first in November.
      const sunday = (month: number, from: number) => {
        const start = Date.UTC(year, month, from);
        return start + ((7 - new Date(start).getUTCDay()) % 7) * 24 * HOUR;
      };
      for (const [changes, turnsAt] of [
        [sunday(2, 8), 11],
        [sunday(10, 1), 12],
      ] as const) {
        const turn = changes + turnsAt * HOUR;
        const step = full ? 60_000 : 6 * HOUR;
        const times = [turn - 24 * HOUR, turn, turn + 24 * HOUR].flatMap((at) => [at - 1, at]);
        for (let at = changes - 24 * HOUR; at < changes + 48 * HOUR; at += step) times.push(at);
        let last = "";
        for (const at of times.sort((a, b) => a - b)) {
          const { due } = await checkAt(new Date(at));
          expect(due, new Date(at).toISOString()).toBe(dueOn(at));
          expect(due >= last).toBe(true);
          last = due;
          checked++;
        }
        // Six on the wall that morning, found by hand rather than from the time zone.
        const morning = new Date(changes).toISOString().slice(0, 10);
        expect((await checkAt(new Date(turn))).due).toBe(morning);
        expect((await checkAt(new Date(turn - 1))).due < morning).toBe(true);
      }
    }
    expect(checked).toBe(full ? 103_824 : 36);
  });
});

describe("a shop's history of alerts", () => {
  const history = () => join(directory, `${shop}.jsonl`);
  const [early, noon, late] = ["12:01", "12:02", "12:03"].map(
    (time) => new Date(`2026-03-10T${time}:00Z`),
  ) as [Date, Date, Date];
  const accepted = () => file("stock.json", "[]", "2026-03-10T10:00:00Z");
  const load = async (path: string) => void (await importStockFile(database.db, shop, path));
  const publish = () =>
    database.rows(sql`UPDATE search_publication
      SET published_revision = revision, generation = repeat('a', 64)`);
  const deliver = async () => {
    await load(accepted());
    await publish();
  };
  const reject = (time: string) => load(file("stock.json", "broken", `2026-03-10T${time}:00Z`));
  const save = () => load(accepted());
  // What makes the check find each issue, and whether the day's delivery is missed then too.
  const issues = {
    none: { issue: "none", missed: false, arrange: deliver },
    publishing: { issue: "publishing", missed: false, arrange: save },
    missed: { issue: "missed", missed: true, arrange: () => Promise.resolve() },
    "missed and rejected": { issue: "failed-save", missed: true, arrange: () => reject("10:00") },
    rejected: {
      ...{ issue: "failed-save", missed: false },
      arrange: async () => {
        await deliver();
        await reject("10:30");
      },
    },
    "failed-refresh": { issue: "failed-refresh", missed: false, arrange: save },
    unconfirmed: { issue: "unconfirmed", missed: false, arrange: save },
  };
  const services = { publishing: "running", "failed-refresh": "failed" } as const;

  interface Saved {
    id: string;
    event: string;
    checkedAt: string;
    due: string;
    issue: string | null;
    closes?: string;
  }
  // The records that a check added after `before`, each on a line of its own and nothing else.
  const addedTo = (before: string, label?: string) => {
    const written = existsSync(history()) ? readFileSync(history(), "utf8") : "";
    expect(written.startsWith(before), label).toBe(true);
    const added = written.slice(before.length);
    const parse = (text: string) =>
      text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Saved);
    const rows = parse(added);
    expect(added, label).toBe(rows.map((row) => JSON.stringify(row) + "\n").join(""));
    return withoutCopies(rows, parse(before));
  };

  // An earlier version kept one incident open at a time and gave its records no ID. Its alert has
  // today's date, so a check that is still overdue has nothing to add.
  it("takes turns over the legacy same-day matrix and can always be sent", TIMEOUT, async () => {
    const line = (event: string, checkedAt: Date) =>
      JSON.stringify({
        event,
        source: stockImportSource(shop),
        checkedAt,
        due: "2026-03-10",
        issue: event === "alert" ? "missed" : null,
      }) + "\n";
    const alert = line("alert", early);
    const states = ["", alert, alert + line("recovery", noon)];
    // Just before, long before, at and after each state's last record. A normal run takes
    // three of them. Only a clock set back gives a check an earlier time.
    const earlier = [1, 3_600_000].map((ms) => new Date(early.getTime() - ms));
    const times = [...earlier, noon, ...(full ? [early, late] : [])];
    const uid = (id: string) => `${stockImportSource(shop)}:${id}`;
    const oldUid = uid(early.toISOString());
    vi.spyOn(console, "log").mockReturnValue(undefined);
    let steps = 0;
    for (const [name, { issue, arrange }] of Object.entries(issues)) {
      if (name === "rejected") continue;
      await emptyStock();
      await arrange();
      for (const before of states) {
        for (const now of times) {
          rmSync(history(), { force: true });
          if (before) writeFileSync(history(), before);
          const found = await checkAt(now, {
            firstDay: "2026-03-10",
            service: () => services[name as keyof typeof services] ?? "unavailable",
          });
          expect(found.issue ?? "none").toBe(issue);
          const last = [undefined, early, noon][states.indexOf(before)];
          const open = before === alert;
          const changes = (issue !== "none") !== open && issue !== "publishing";
          // A small step back waits for the next check.
          const waits =
            last !== undefined && last > now && last.getTime() - now.getTime() < 300_000;
          const label = JSON.stringify({ name, before, now });
          const added = addedTo(before, label);
          expect(added, label).toHaveLength(changes && !waits ? 1 : 0);
          steps++;
          const [row] = added;
          if (!row) continue;
          expect(row, label).toMatchObject({
            id: expect.stringMatching(/^[0-9a-f-]{36}$/),
            event: open ? "recovery" : "alert",
            checkedAt: now.toISOString(),
            due: "2026-03-10",
            issue: found.issue,
          });
          expect(row.closes, label).toBe(open ? early.toISOString() : undefined);

          // The sender reads every history the check can write.
          const events = readFileSync(history(), "utf8").trimEnd().split("\n");
          const sent: string[] = [];
          const send = (_: unknown, init?: RequestInit) => {
            const { state, alert_uid } = JSON.parse(init!.body as string) as Record<string, string>;
            sent.push(`${state} ${alert_uid}`);
            return Promise.resolve(new Response());
          };
          for (let minute = 1; minute <= events.length + 1; minute++) {
            const at = new Date(late.getTime() + minute * 60_000);
            const url = "http://127.0.0.1/";
            expect(await sendStockAlerts({ directory, url, now: at, send })).toBe(true);
          }
          rmSync(join(directory, `${shop}.sent.json`), { force: true });
          const told = [`alerting ${oldUid}`, `ok ${oldUid}`, `alerting ${uid(row.id)}`];
          expect(sent, label).toEqual(before ? told.slice(0, events.length) : told.slice(2));
        }
      }
    }
    expect(steps).toBe(full ? 90 : 54);
  });

  // Every kind of history a check can find, by what it holds. Each recovery says which of the rows
  // before it it closes, and `open` which alerts are still open, both worked out by hand.
  const today = "2026-03-10";
  type Past = { due: string; older?: true } | { closes: number; older?: true };
  const states: { rows: Past[]; open: number[]; onlyFull?: true }[] = [
    { rows: [], open: [] },
    { rows: [{ due: today }], open: [0] },
    { rows: [{ due: today }, { closes: 0 }], open: [] },
    { rows: [{ due: "2026-03-09" }], open: [0], onlyFull: true },
    // A day that no check saw lies between.
    { rows: [{ due: "2026-03-07" }, { due: "2026-03-09" }], open: [0, 1] },
    // A clock that ran ahead saw tomorrow first or last.
    { rows: [{ due: "2026-03-11" }], open: [0], onlyFull: true },
    { rows: [{ due: today }, { due: "2026-03-11" }], open: [0, 1] },
    {
      rows: [{ due: "2026-03-09" }, { due: today }, { closes: 0 }, { closes: 1 }],
      open: [],
      onlyFull: true,
    },
    // An earlier version's incident, open and closed, and one it closed only the last alert of.
    { rows: [{ due: "2026-03-09", older: true }], open: [0] },
    {
      rows: [
        { due: today, older: true },
        { closes: 0, older: true },
      ],
      open: [],
      onlyFull: true,
    },
    {
      rows: [{ due: "2026-03-09" }, { due: today }, { closes: 1, older: true }],
      open: [0],
      onlyFull: true,
    },
  ];

  it(
    "has one alert for each missed day a check saw, closes every one and can always be sent",
    TIMEOUT,
    async () => {
      const source = stockImportSource(shop);
      // Just before, long before, at and after each state's last record. A normal run takes
      // three of them. Only a clock set back gives a check an earlier time.
      const earlier = [1, 3_600_000].map((ms) => new Date(early.getTime() - ms));
      const times = [...earlier, noon, ...(full ? [early, late] : [])];
      const uid = (id: string) => `${source}:${id}`;
      vi.spyOn(console, "log").mockReturnValue(undefined);
      let steps = 0;
      for (const [name, { issue, missed, arrange }] of Object.entries(issues)) {
        await emptyStock();
        await arrange();
        for (const { rows, open, onlyFull } of states) {
          if (onlyFull && !full) continue;
          // The last record is at noon after a recovery and early after an alert.
          const at = rows.map(
            (row, n) => new Date("closes" in row ? noon : early.getTime() + n - rows.length + 1),
          );
          const ids = rows.map((row, n) => (row.older ? at[n]!.toISOString() : `id-${n}`));
          const before = rows
            .map((row, n) => {
              const closes = "closes" in row;
              const line = {
                ...(row.older ? {} : { id: ids[n] }),
                event: closes ? "recovery" : "alert",
                source,
                checkedAt: at[n],
                due: closes ? today : row.due,
                issue: closes ? null : "missed",
                ...(closes && !row.older ? { closes: ids[row.closes] } : {}),
              };
              return JSON.stringify(line) + "\n";
            })
            .join("");
          const told = rows.map((row, n) =>
            "closes" in row ? `ok ${uid(ids[row.closes]!)}` : `alerting ${uid(ids[n]!)}`,
          );
          for (const now of times) {
            rmSync(history(), { force: true });
            if (before) writeFileSync(history(), before);
            const found = await checkAt(now, {
              firstDay: today,
              service: () => services[name as keyof typeof services] ?? "unavailable",
            });
            expect([found.issue ?? "none", found.due]).toEqual([issue, today]);
            const last = at.at(-1);
            // A small step back waits for the next check.
            const waits =
              last !== undefined && last > now && last.getTime() - now.getTime() < 300_000;
            const covered = open.some((n) => (rows[n] as { due: string }).due === today);
            const alerts =
              issue !== "none" &&
              issue !== "publishing" &&
              (open.length === 0 || (missed && !covered));
            const closed = issue === "none" ? open.map((n) => ids[n]!) : [];
            const same = { checkedAt: now.toISOString(), due: today, issue: found.issue };
            const label = JSON.stringify({ name, rows, now });
            const added = addedTo(before, label);
            expect(added, label).toEqual(
              waits
                ? []
                : [
                    ...(alerts ? [expect.objectContaining({ event: "alert", ...same })] : []),
                    ...closed.map((closes) =>
                      expect.objectContaining({ event: "recovery", ...same, closes }),
                    ),
                  ],
            );
            for (const row of added) {
              expect(row.id).toMatch(/^[0-9a-f-]{36}$/);
              expect("closes" in row).toBe(row.event === "recovery");
            }
            expect(new Set([...ids, ...added.map(({ id }) => id)]).size).toBe(
              ids.length + added.length,
            );
            steps++;

            // The sender reads every history the check can write.
            if (added.length === 0) continue;
            const sent: string[] = [];
            const send = (_: unknown, init?: RequestInit) => {
              const { state, alert_uid } = JSON.parse(init!.body as string) as Record<
                string,
                string
              >;
              sent.push(`${state} ${alert_uid}`);
              return Promise.resolve(new Response());
            };
            for (let minute = 1; minute <= rows.length + added.length + 1; minute++) {
              const sendAt = new Date(late.getTime() + minute * 60_000);
              const url = "http://127.0.0.1/";
              expect(await sendStockAlerts({ directory, url, now: sendAt, send })).toBe(true);
            }
            rmSync(join(directory, `${shop}.sent.json`), { force: true });
            expect(sent, label).toEqual([
              ...told,
              ...added.map(({ id, closes }) =>
                closes === undefined ? `alerting ${uid(id)}` : `ok ${uid(closes)}`,
              ),
            ]);
          }
        }
      }
      expect(steps).toBe(full ? 385 : 126);
    },
  );

  // Every call that writes a file, in a run of checks and their notices, with the process killed
  // just before or just after it: one missed day or three, the recovery of them all and the next
  // alert. Each is tried with a receiver that takes every notice, and in full also with one that
  // refuses any one of them or loses its answer. A normal run tries `middle`'s without a kill. The
  // clock gives the recoveries the last alert's time and the next alert an earlier one.
  it.each([
    { name: "a single missed day", ago: [0], extra: 3, atLeast: 24, middle: [] },
    // Five saves of records and seven of notices, each in four calls. Node makes more inside them.
    { name: "daily alerts", ago: [2, 1, 0], extra: 6, atLeast: 48, middle: [5] },
  ])("$name reach the receiver in order, whichever write a kill falls on", TIMEOUT, async (of) => {
    const calls = ["writeFileSync", "renameSync", "openSync", "fsyncSync"] as const;
    const died = new Error("killed here");
    vi.spyOn(console, "log").mockReturnValue(undefined);
    vi.spyOn(console, "error").mockReturnValue(undefined);
    const daysAgo = (days: number) => new Date(noon.getTime() - days * 24 * 3_600_000);
    const checks = [
      ...of.ago.map((days) => ({ now: daysAgo(days), firstDay: "2026-03-01" })),
      { now: noon, firstDay: "2100-01-01" },
      { now: daysAgo(1), firstDay: "2026-03-01" },
    ];
    await emptyStock();

    type Fault = { notice: number; answer: "refused" | "lost" } | undefined;
    const run = async (killedAt: number, side: "before" | "after", fault: Fault) => {
      for (const name of [history(), join(directory, `${shop}.sent.json`)])
        for (const left of [name, name + ".next"]) rmSync(left, { force: true });
      let writes = 0;
      let kills = 0;
      // Runs one tool as a process of its own, which makes no call once it is dead.
      const live = async (tool: () => Promise<unknown>) => {
        let dead = false;
        const spies = calls.map((name) => {
          const real = fs[name] as (...args: unknown[]) => unknown;
          return vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
            const here = !dead && ++writes === killedAt;
            if (here) kills++;
            dead ||= here && side === "before";
            if (dead) throw died;
            const given = real(...args);
            dead = here;
            if (dead) throw died;
            return given;
          }) as never);
        });
        syncBuiltinESMExports();
        try {
          await tool();
        } catch (error) {
          if (error !== died) throw error;
        } finally {
          for (const spy of spies) spy.mockRestore();
          syncBuiltinESMExports();
        }
      };
      const heard: string[] = [];
      let asked = 0;
      let sendAt = late.getTime();
      const send = () =>
        live(() =>
          sendStockAlerts({
            directory,
            url: "http://127.0.0.1/",
            now: new Date((sendAt += 6 * 60_000)),
            send: async (_, init) => {
              const answer = ++asked === fault?.notice ? fault.answer : "accepted";
              if (answer === "refused") return new Response(null, { status: 500 });
              const { state, alert_uid } = JSON.parse(init!.body as string);
              heard.push(`${state} ${alert_uid}`);
              if (answer === "lost") throw new TypeError("fetch failed");
              return new Response();
            },
          }),
        );
      for (const { now, firstDay } of checks) {
        // The timers start each again, so one that was killed gets another turn.
        for (let turn = 0; turn < 2; turn++) await live(() => checkAt(now, { firstDay }));
        for (let turn = 0; turn < 2; turn++) await send();
      }
      for (let turn = 0; turn < of.extra; turn++) await send();

      const lines = readFileSync(history(), "utf8").trimEnd().split("\n");
      const records = withoutCopies(lines.map((line) => JSON.parse(line) as Saved));
      const days = records.slice(0, of.ago.length);
      expect(records.map(({ event, due, closes }) => [event, due, closes])).toEqual([
        ...of.ago.map((ago) => [
          "alert",
          `2026-03-${String(10 - ago).padStart(2, "0")}`,
          undefined,
        ]),
        ...days.map(({ id }) => ["recovery", "2026-03-10", id]),
        ["alert", "2026-03-09", undefined],
      ]);
      const uid = ({ id }: { id: string }) => `${stockImportSource(shop)}:${id}`;
      const name = JSON.stringify({ killedAt, side, fault });
      // A notice can only come again if the sender couldn't save that it had arrived.
      const once = heard.filter((notice, n) => notice !== heard[n - 1]);
      expect(once, name).toEqual([
        ...["alerting", "ok"].flatMap((state) => days.map((day) => `${state} ${uid(day)}`)),
        `alerting ${uid(records.at(-1)!)}`,
      ]);
      expect(heard.length - once.length, name).toBeLessThanOrEqual(
        kills + (fault?.answer === "lost" ? 1 : 0),
      );
      return { writes, kills };
    };

    const faults: Fault[] = [
      undefined,
      ...(full
        ? Array.from({ length: 2 * of.ago.length + 1 }, (_, n) => n + 1)
        : of.middle
      ).flatMap((notice) => (["refused", "lost"] as const).map((answer) => ({ notice, answer }))),
    ];
    for (const fault of faults) {
      const { writes } = await run(0, "before", fault);
      expect(writes).toBeGreaterThanOrEqual(of.atLeast);
      if (fault && !full) continue;
      for (let killedAt = 1; killedAt <= writes; killedAt++)
        for (const side of ["before", "after"] as const)
          expect((await run(killedAt, side, fault)).kills).toBe(1);
    }
  });
});
