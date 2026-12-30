import { sql } from "drizzle-orm";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkStock } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { connectForImport } from "@/db/import-client";
import { rows } from "@/db/query";
import { loadShops } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { importStockFile } from "@/lib/stock-import";
import { hasRealPostgres, resetShops } from "./db";
import { withTestDatabase } from "./import-helpers";
import { testShops } from "./search-fixtures";

const database = withTestDatabase(async (opened) => {
  await resetShops(opened);
  await opened.rows(sql`TRUNCATE import_run`);
  await loadShops(opened.db, testShops);
});

let directory: string;
const services = new Map<string, "running" | "failed" | "unavailable">();
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stock-check-"));
  services.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

const downtown = "test-downtown";
const midtown = "test-midtown";
const downtownImport = "lcb-import-test-downtown.service";
const morning = "2026-11-01T12:01:00Z";
const settings = (slug = downtown, now = morning) => ({
  slug,
  firstDay: "2026-11-01",
  directory,
  now: new Date(now),
  service: (unit: string) => services.get(unit) ?? "unavailable",
});
const check = (slug = downtown, now = morning) => checkStock(database.db, settings(slug, now));
const events = (slug = downtown) => {
  const path = join(directory, slug + ".jsonl");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
};
const file = (date: string, data = "[]", name = "stock.json") => {
  const path = join(directory, name);
  writeFileSync(path, data);
  utimesSync(path, new Date(date), new Date(date));
  return path;
};
const publish = (digit: string) =>
  database.rows(sql`UPDATE search_publication
  SET published_revision = revision, generation = repeat(${digit}, 64)`);

it.each([
  ["2026-03-08", "2026-03-08T11:00:00Z"],
  ["2026-11-01", "2026-11-01T12:00:00Z"],
])("checks the first 6 am Central time deadline on %s", async (firstDay, deadline) => {
  const at = (offset: number) =>
    checkStock(database.db, {
      ...settings(),
      firstDay,
      now: new Date(Date.parse(deadline) + offset),
    });
  expect((await at(-1)).issue).toBeNull();
  expect(events()).toEqual([]);
  expect(await at(0)).toMatchObject({
    issue: "missed",
    attemptedAt: null,
    savedAt: null,
    receivedAt: null,
    publishedAt: null,
  });
  expect((await at(300_000)).issue).toBe("missed");
  expect(events()).toHaveLength(1);
});

it("requires today's accepted file and its own publication even when an old file loads today", async () => {
  const old = file("2026-11-01T04:59:59Z");
  await importStockFile(database.db, downtown, old);
  await publish("a");
  const previous = await check();
  expect(previous.issue).toBe("missed");
  expect(previous.publishedAt).not.toBeNull();
  await importStockFile(database.db, downtown, old);
  expect(await check()).toMatchObject({ issue: "missed", savedAt: previous.savedAt });

  const empty = file("2026-11-01T12:00:30Z");
  await importStockFile(database.db, downtown, empty);
  expect(await check()).toMatchObject({
    issue: "unconfirmed",
    revision: "2",
    publishedAt: previous.publishedAt,
  });
  await importStockFile(database.db, downtown, empty);
  expect((await check()).issue).toBe("unconfirmed");
  expect(events()).toHaveLength(1);
  await publish("b");
  expect((await check()).issue).toBeNull();
  expect((await check(downtown, "2026-11-02T11:59:59Z")).issue).toBeNull();
  expect(events()).toMatchObject([
    { event: "alert", source: "stock:test-downtown", issue: "missed" },
    { event: "recovery", receivedAt: "2026-11-01T12:00:30.000Z", revision: "2", issue: null },
  ]);
  expect((await check(downtown, "2026-11-02T12:00:00Z")).issue).toBe("missed");
  expect(events()).toHaveLength(3);
});

it("keeps an accepted delivery across upgrade without guessing when search published it", async () => {
  const accepted = file("2026-11-01T10:00:00Z");
  await importStockFile(database.db, downtown, accepted);
  const { savedAt, receivedAt } = await check();
  expect(savedAt).toBeInstanceOf(Date);
  expect(receivedAt).toEqual(new Date("2026-11-01T10:00:00Z"));
  await database.rows(sql`UPDATE import_run SET search_revision = NULL`);
  await importStockFile(database.db, downtown, accepted, { force: true });
  await publish("a");
  services.set(downtownImport, "failed");
  expect(await check()).toMatchObject({
    issue: "unconfirmed",
    revision: null,
    receivedAt,
    savedAt,
    publishedAt: null,
  });
  await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z"));
  await publish("b");
  expect((await check()).issue).toBeNull();
  expect(events()).toMatchObject([{ event: "alert" }, { event: "recovery" }]);
});

it("does not infer a failed save from overlapping attempts before publication tracking", async () => {
  const delivery = "2026-11-01T10:00:00Z";
  await importStockFile(database.db, downtown, file(delivery));
  await database.rows(sql`UPDATE import_run SET search_revision = NULL,
    started_at = '2026-11-01T10:01:00Z', finished_at = '2026-11-01T10:01:02Z'`);
  await database.rows(sql`INSERT INTO import_run
    (source, status, started_at, finished_at, file_updated_at, counts)
    SELECT source, 'failed', '2026-11-01T10:01:01Z', '2026-11-01T10:01:03Z',
      '2026-11-01T09:59:00Z', '{}' FROM import_run`);

  expect(await check()).toMatchObject({ issue: "unconfirmed", receivedAt: new Date(delivery) });
  await importStockFile(database.db, downtown, file(delivery));
  expect((await check()).issue).toBe("unconfirmed");

  await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z", "broken"));
  expect((await check()).issue).toBe("failed-save");
  expect(events()).toMatchObject([{ event: "alert", issue: "unconfirmed" }]);
});

it("waits for a running import, then records a failed refresh and its recovery once", async () => {
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  await publish("a");
  expect((await check()).issue).toBeNull();

  services.set(downtownImport, "running");
  await importStockFile(database.db, downtown, file("2026-11-01T10:20:00Z"));
  expect(await check()).toMatchObject({ issue: "publishing", revision: "2" });
  await publish("b");
  services.delete(downtownImport);
  expect((await check()).issue).toBeNull();
  expect(events()).toEqual([]);

  services.set(downtownImport, "failed");
  await importStockFile(database.db, downtown, file("2026-11-01T10:40:00Z"));
  const failed = await check();
  expect(failed).toMatchObject({ issue: "failed-refresh", revision: "3" });
  services.set(downtownImport, "running");
  expect((await check()).issue).toBe("publishing");
  await publish("c");
  services.delete(downtownImport);
  expect((await check()).issue).toBeNull();
  expect((await check()).issue).toBeNull();
  const { receivedAt, savedAt } = failed;
  expect(events()).toEqual([
    expect.objectContaining({ event: "alert", issue: "failed-refresh", revision: "3" }),
    expect.objectContaining({
      event: "recovery",
      issue: null,
      revision: "3",
      receivedAt: receivedAt?.toISOString(),
      savedAt: savedAt?.toISOString(),
    }),
  ]);
});

it("a running import hides neither a missing nor a stale delivery", async () => {
  services.set(downtownImport, "running");
  expect((await check()).issue).toBe("missed");
  const old = file("2026-11-01T04:00:00Z");
  await importStockFile(database.db, downtown, old);
  expect(await check()).toMatchObject({ issue: "missed", revision: "1" });
  await importStockFile(database.db, downtown, old);
  expect((await check()).issue).toBe("missed");
  expect(events()).toMatchObject([{ event: "alert", issue: "missed" }]);

  await importStockFile(database.db, downtown, file("2026-11-01T12:00:30Z"));
  expect(await check()).toMatchObject({ issue: "publishing", revision: "2" });
  expect(events()).toHaveLength(1);
  await publish("a");
  services.delete(downtownImport);
  expect((await check()).issue).toBeNull();
  expect(events()).toMatchObject([
    { event: "alert", issue: "missed" },
    { event: "recovery", issue: null, revision: "2" },
  ]);
});

it("only the shop's own running import can hold an unconfirmed save open", async () => {
  services.set("lcb-import-test-midtown.service", "running");
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  expect((await check()).issue).toBe("unconfirmed");
  services.set(downtownImport, "running");
  expect((await check()).issue).toBe("publishing");
  services.delete(downtownImport);
  expect((await check()).issue).toBe("unconfirmed");
  expect(events()).toMatchObject([{ event: "alert", issue: "unconfirmed", revision: "1" }]);
  await publish("a");
  expect((await check()).issue).toBeNull();
  expect(events()).toHaveLength(2);
});

it("alerts once a running import has waited a whole check interval since its save", async () => {
  services.set(downtownImport, "running");
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  const { savedAt } = await check();
  const after = (wait: number) =>
    checkStock(database.db, {
      ...settings(),
      firstDay: "2100-01-01",
      now: new Date(savedAt!.getTime() + wait),
    });
  expect((await after(299_999)).issue).toBe("publishing");
  expect(events()).toEqual([]);
  expect((await after(300_000)).issue).toBe("unconfirmed");
  expect(events()).toMatchObject([{ event: "alert", issue: "unconfirmed", revision: "1" }]);
});

it.runIf(hasRealPostgres)(
  "a failed service observation cannot reject the next delivery while it publishes",
  async () => {
    await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
    let service: "failed" | "running" = "failed";
    const status = await connectForImport().withSession((db) =>
      checkStock(db, {
        ...settings(),
        service: async () => {
          const observed = service;
          if (observed === "failed") {
            service = "running";
            await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z"));
          }
          return observed;
        },
      }),
    );
    expect(status).toMatchObject({ issue: "publishing", revision: "2" });
    await publish("a");
    expect((await check()).issue).toBeNull();
    expect(events()).toEqual([]);
  },
);

it.runIf(hasRealPostgres)(
  "an import that finishes during the service check opens no incident",
  async () => {
    await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
    const status = await connectForImport().withSession((db) =>
      checkStock(db, {
        ...settings(),
        service: async () => {
          await publish("a");
          return "unavailable" as const;
        },
      }),
    );
    expect(status).toMatchObject({ issue: null, revision: "1", publishedAt: expect.any(Date) });
    expect(events()).toEqual([]);
  },
);

it.runIf(hasRealPostgres)(
  "a delivery saved while the check waits on the import service is not missed",
  async () => {
    await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
    const status = await connectForImport().withSession((db) =>
      checkStock(db, {
        ...settings(),
        service: async () => {
          await importStockFile(database.db, downtown, file("2026-11-01T12:01:00.250Z"));
          return "unavailable" as const;
        },
      }),
    );
    expect(status).toMatchObject({
      issue: "unconfirmed",
      receivedAt: new Date("2026-11-01T12:01:00.250Z"),
    });
    await publish("a");
    expect((await check(downtown, "2026-11-01T12:06:00Z")).issue).toBeNull();
    expect(events()).toMatchObject([
      { event: "alert", issue: "unconfirmed" },
      { event: "recovery" },
    ]);
  },
);

it.runIf(hasRealPostgres)(
  "leaves incident history alone if new saves keep replacing the one being checked",
  async () => {
    await check();
    await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
    let minute = 0;
    await expect(
      connectForImport().withSession((db) =>
        checkStock(db, {
          ...settings(),
          service: async () => {
            const next = file(`2026-11-01T10:0${++minute}:00Z`);
            await importStockFile(database.db, downtown, next);
            return "failed" as const;
          },
        }),
      ),
    ).rejects.toThrow("Stock changed during both service checks");
    expect(events()).toMatchObject([{ event: "alert", issue: "missed" }]);
    await publish("a");
    expect((await check()).issue).toBeNull();
    expect(events()).toMatchObject([{ event: "alert" }, { event: "recovery" }]);
  },
);

it("reads the same deadline and times with a different database date format", async () => {
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  await publish("a");
  const expected = await check();
  await database.db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL DateStyle TO 'SQL, DMY'`);
    expect(await checkStock(tx, settings())).toEqual(expected);
  });
});

it("distinguishes a missing file and a rejected save and never copies error text", async () => {
  await importStockFile(database.db, downtown, join(directory, "missing.json"));
  expect(await check()).toMatchObject({ issue: "missed", savedAt: null, receivedAt: null });
  const accepted = file("2026-11-01T10:00:00Z");
  await importStockFile(database.db, downtown, accepted);
  await publish("a");
  const saved = await check();
  expect(saved.issue).toBeNull();
  await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z", "private-text"));
  expect(await check()).toMatchObject({ issue: "failed-save", savedAt: saved.savedAt });
  await importStockFile(database.db, downtown, file("2100-01-01T00:00:00Z"));
  await importStockFile(database.db, downtown, file("2026-10-31T20:00:00Z"), { force: true });
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  expect(await check()).toMatchObject({ issue: "failed-save", receivedAt: saved.receivedAt });
  expect(events()).toHaveLength(3);
  expect(JSON.stringify(events())).not.toMatch(
    /private-text|stock\.json|missing\.json|2100|postgresql:|error/,
  );
});

// The run is logged failed with the file's date, and a healthy rerun is logged unchanged, which
// doesn't count as a save.
it.each([
  ["the loaded file", "2026-11-01T11:00:00Z"],
  ["an older file", "2026-11-01T10:00:00Z"],
])("reports no failed save when %s loses its connection on a rerun", async (_, rerun) => {
  await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z"));
  await publish("a");
  expect((await check()).issue).toBeNull();
  const lost = new Error("Connection terminated unexpectedly");
  const drops = (): ImportDb => {
    let sessions = 0;
    return {
      withSession: (work) =>
        database.db.withSession((db, stage) => {
          if (sessions++) return work(db, stage);
          const select = vi.fn().mockThrow(lost);
          return work(
            new Proxy(db, { get: (on, key) => (key === "select" ? select : Reflect.get(on, key)) }),
            stage,
          );
        }),
    };
  };
  const loseConnection = () => importStockFile(drops(), downtown, file(rerun));
  expect(await loseConnection()).toMatchObject({ status: "failed", error: lost.message });
  expect((await check(downtown, "2026-11-01T12:06:00Z")).issue).toBeNull();
  expect((await importStockFile(database.db, downtown, file(rerun))).status).toBe("unchanged");
  expect((await check(downtown, "2026-11-01T12:11:00Z")).issue).toBeNull();
  expect(events()).toEqual([]);

  // Nor does it hide a newer file's rejection.
  await importStockFile(database.db, downtown, file("2026-11-01T11:30:00Z", "broken"));
  await loseConnection();
  expect((await check(downtown, "2026-11-01T12:16:00Z")).issue).toBe("failed-save");
});

it("ignores another route and another shop, then one retry can cover both shops", async () => {
  const empty = file("2026-11-01T06:00:00Z");
  await importStockFile(database.db, midtown, empty);
  await database.rows(sql`INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
    SELECT id, 'made-up', '2026-11-01T06:00:00Z', repeat('0', 64) FROM shop WHERE slug = ${downtown}`);
  expect(await check()).toMatchObject({ issue: "missed", attemptedAt: null, receivedAt: null });
  await importStockFile(database.db, downtown, empty);
  expect((await check(midtown)).issue).toBe("unconfirmed");
  expect((await check()).issue).toBe("unconfirmed");
  await publish("a");
  const first = await check(midtown);
  expect(first.publishedAt).not.toBeNull();
  expect(await check()).toMatchObject({ issue: null, publishedAt: first.publishedAt });
  await database.rows(sql`DELETE FROM stock_arrival WHERE source = 'import-stock'`);
  expect((await check()).issue).toBe("missed");
});

describe("after the clock is set back", () => {
  const deliver = async (date: string) => {
    await importStockFile(database.db, downtown, file(date));
    await publish("a");
  };
  const importAt = async (now: string, path: string) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
    const { status } = await importStockFile(database.db, downtown, path);
    vi.useRealTimers();
    return status;
  };
  // What the receiver gets from the sender's next twenty runs.
  let sendingFrom = Date.parse("2027-01-01T00:00:00Z");
  const sent = async () => {
    vi.spyOn(console, "log").mockReturnValue(undefined);
    const notices: string[] = [];
    for (let minute = 0; minute < 20; minute++)
      await sendStockAlerts({
        directory,
        url: "http://127.0.0.1/",
        now: new Date((sendingFrom += 60_000)),
        send: async (_, init) => {
          const { state, alert_uid: uid } = JSON.parse(init!.body as string);
          notices.push(`${state} ${uid}`);
          return new Response();
        },
      });
    return notices;
  };
  // The alert_uid of the nth incident recorded.
  const uid = (nth: number) =>
    `stock:test-downtown:${events().filter(({ event }) => event === "alert")[nth - 1].id}`;

  it("onto a record's own time, still sends the change", async () => {
    const at = "2026-11-01T12:01:00.000Z";
    await check(downtown, at);
    await deliver("2026-11-01T10:00:00Z");
    await check(downtown, at);
    expect(events()).toMatchObject([
      { event: "alert", checkedAt: at },
      { event: "recovery", checkedAt: at },
    ]);
    expect(await sent()).toEqual([`alerting ${uid(1)}`, `ok ${uid(1)}`]);
  });

  it("by a month, records a recovery and the next missed delivery right away", async () => {
    // A check on a clock that ran a month ahead.
    const ahead = "2026-12-01T12:01:00.000Z";
    await check(downtown, ahead);
    await deliver("2026-11-01T10:00:00Z");
    expect((await check(downtown, "2026-11-01T12:01:00Z")).issue).toBeNull();
    const missed = "2026-11-02T12:01:00.000Z";
    expect((await check(downtown, missed)).issue).toBe("missed");
    expect(events()).toMatchObject([
      { event: "alert", checkedAt: ahead },
      { event: "recovery", checkedAt: "2026-11-01T12:01:00.000Z" },
      { event: "alert", checkedAt: missed, due: "2026-11-02" },
    ]);
    expect(await sent()).toEqual([`alerting ${uid(1)}`, `ok ${uid(1)}`, `alerting ${uid(2)}`]);
  });

  it("by a month, still finds the deliveries that a file dated ahead keeps out", async () => {
    expect(await importAt("2026-12-01T12:00:00Z", file("2026-12-01T10:00:00Z"))).toBe("succeeded");
    await publish("a");
    expect((await check(downtown, "2026-12-01T12:01:00Z")).issue).toBeNull();
    for (const day of ["02", "03", "04"]) {
      const delivery = file(`2026-11-${day}T10:00:00Z`);
      expect(await importAt(`2026-11-${day}T12:00:00Z`, delivery)).toBe("failed");
      for (const time of ["12:01", "12:06", "23:01"])
        expect((await check(downtown, `2026-11-${day}T${time}:00Z`)).issue).toBe("missed");
    }
    const alerts = ["02", "03", "04"].map((day) => ({
      event: "alert",
      issue: "missed",
      due: `2026-11-${day}`,
    }));
    expect(events()).toMatchObject(alerts);
    const ids = events().map(({ id }) => id);
    expect(new Set(ids).size).toBe(3);
    // The date comes, and the next file loads again.
    expect(await importAt("2026-12-02T12:00:00Z", file("2026-12-02T10:00:00Z"))).toBe("succeeded");
    await publish("b");
    expect((await check(downtown, "2026-12-02T12:01:00Z")).issue).toBeNull();
    // The days between, which no check saw, get no alert.
    expect(events()).toMatchObject([
      ...alerts,
      ...ids.map((closes) => ({
        event: "recovery",
        closes,
        checkedAt: "2026-12-02T12:01:00.000Z",
      })),
    ]);
    expect(await sent()).toEqual([
      ...[1, 2, 3].map((nth) => `alerting ${uid(nth)}`),
      ...[1, 2, 3].map((nth) => `ok ${uid(nth)}`),
    ]);
  });

  it("by a month, clears a rejected file dated ahead once another one loads", async () => {
    const broken = (date: string) => file(date, "broken", "broken.json");
    expect(await importAt("2026-12-01T12:00:00Z", broken("2026-12-01T10:00:00Z"))).toBe("failed");
    await database.rows(sql`UPDATE import_run SET started_at = now() + interval '1 month',
      finished_at = now() + interval '1 month'`);
    expect((await check(downtown, "2026-12-01T12:01:00Z")).issue).toBe("failed-save");
    expect(await importAt("2026-11-02T12:00:00Z", file("2026-11-02T10:00:00Z"))).toBe("succeeded");
    await publish("a");
    expect((await check(downtown, "2026-11-02T12:01:00Z")).issue).toBeNull();
    expect((await check(downtown, "2026-11-03T12:01:00Z")).issue).toBe("missed");
    expect(events()).toMatchObject([
      { event: "alert", issue: "failed-save" },
      { event: "recovery" },
      { event: "alert", issue: "missed", due: "2026-11-03" },
    ]);
    // Nor does it hide the next rejection.
    expect(await importAt("2026-11-03T12:05:00Z", broken("2026-11-03T12:04:00Z"))).toBe("failed");
    expect((await check(downtown, "2026-11-03T12:06:00Z")).issue).toBe("failed-save");
  });

  it("onto the time of an older record, gives the new alert its own ID", async () => {
    const first = "2026-11-02T12:01:00.000Z";
    await check(downtown, first);
    await deliver("2026-11-01T10:00:00Z");
    await check(downtown, "2026-11-01T12:01:00Z");
    await check(downtown, first);
    expect(uid(2)).not.toBe(uid(1));
    expect(await sent()).toEqual([`alerting ${uid(1)}`, `ok ${uid(1)}`, `alerting ${uid(2)}`]);
  });

  it("onto the time of an alert whose file was deleted, still sends the new one", async () => {
    await check();
    const [before] = await sent();
    rmSync(join(directory, downtown + ".jsonl"));
    await check();
    expect(await sent()).toEqual([`alerting ${uid(1)}`]);
    expect(before).not.toBe(`alerting ${uid(1)}`);
  });
});

describe("a shop that stays overdue", () => {
  const at = (time: string) => check(downtown, `2026-11-${time}:00Z`);
  const alerts = () => events().filter(({ event }) => event === "alert");
  const dues = () => alerts().map(({ due }) => due.slice(-2));
  let published = 0;
  const recover = async (delivery: string) => {
    await importStockFile(database.db, downtown, file(`2026-11-${delivery}:00Z`));
    await publish(String(published++ % 10));
  };
  const seed = (...rows: object[]) =>
    writeFileSync(
      join(directory, downtown + ".jsonl"),
      rows.map((row) => JSON.stringify(row) + "\n").join(""),
    );
  const row = (event: "alert" | "recovery", checkedAt: string, more: object = {}) => ({
    event,
    source: "stock:test-downtown",
    checkedAt,
    due: checkedAt.slice(0, 10),
    issue: event === "alert" ? "missed" : null,
    ...more,
  });

  it.each([
    ["on ordinary days", "2026-06-10T11:00:00Z", "2026-06-11T11:00:00Z", "2026-06-11"],
    [
      "as daylight saving time starts",
      "2026-03-07T12:00:00Z",
      "2026-03-08T11:00:00Z",
      "2026-03-08",
    ],
    ["as daylight saving time ends", "2026-10-31T11:00:00Z", "2026-11-01T12:00:00Z", "2026-11-01"],
  ])(
    "alerts again from 6 am Central time %s, not a second earlier",
    async (_, first, next, due) => {
      const run = (time: number) =>
        checkStock(database.db, { ...settings(), firstDay: "2026-01-01", now: new Date(time) });
      await run(Date.parse(first));
      const turn = Date.parse(next);
      await run(turn - 1000);
      expect(events()).toHaveLength(1);
      await run(turn);
      await run(turn + 1000);
      expect(events()).toMatchObject([{ due: first.slice(0, 10) }, { due, issue: "missed" }]);
      expect(events()).toHaveLength(2);
    },
  );

  it("alerts only for the days a check saw", async () => {
    for (const time of ["01T12:01", "03T12:01", "03T12:06"]) await at(time);
    expect(dues()).toEqual(["01", "03"]);
    // A clock set back onto a day that has its alert, and then onto one that has none.
    await at("01T20:00");
    expect(dues()).toEqual(["01", "03"]);
    await at("02T12:01");
    await at("03T12:11");
    expect(dues()).toEqual(["01", "03", "02"]);
    await recover("03T12:12");
    await at("03T12:16");
    expect(events().slice(3)).toMatchObject(alerts().map(({ id }) => ({ closes: id })));
    expect(events()).toHaveLength(6);
    // A new incident may be due on a day that an earlier one had.
    await database.rows(sql`DELETE FROM stock_arrival`);
    await at("03T12:30");
    expect(dues()).toEqual(["01", "03", "02", "03"]);
    expect(new Set(alerts().map(({ id }) => id)).size).toBe(4);
  });

  it("alerts each day even when a rejected file is the reported cause", async () => {
    await at("01T12:01");
    await importStockFile(database.db, downtown, file("2026-11-01T12:03:00Z", "broken"));
    for (const time of ["01T12:06", "02T12:01", "02T12:06", "03T12:01"])
      expect((await at(time)).issue).toBe("failed-save");
    expect(events()).toMatchObject([
      { due: "2026-11-01", issue: "missed" },
      { due: "2026-11-02", issue: "failed-save" },
      { due: "2026-11-03", issue: "failed-save" },
    ]);
    expect(events()).toHaveLength(3);
  });

  it.each(["failed-save", "failed-refresh", "unconfirmed"] as const)(
    "alerts once for a delivery that is not overdue but %s, whatever day it is",
    async (issue) => {
      if (issue === "failed-refresh") services.set(downtownImport, "failed");
      for (const day of ["01", "02", "03"]) {
        await importStockFile(database.db, downtown, file(`2026-11-${day}T10:00:00Z`));
        if (issue === "failed-save") {
          await publish("a");
          await importStockFile(database.db, downtown, file(`2026-11-${day}T10:30:00Z`, "broken"));
        }
        for (const time of ["12:01", "12:06"])
          expect((await at(`${day}T${time}`)).issue).toBe(issue);
        expect(events()).toMatchObject([{ event: "alert", issue, due: "2026-11-01" }]);
      }
      // Once the day is missed too, it gets its own.
      expect((await at("04T12:01")).issue).not.toBeNull();
      expect(dues()).toEqual(["01", "04"]);
    },
  );

  it("keeps every alert open while the delivery publishes", async () => {
    await at("01T12:01");
    await at("02T12:01");
    services.set(downtownImport, "running");
    await importStockFile(database.db, downtown, file("2026-11-02T12:03:00Z"));
    expect((await at("02T12:06")).issue).toBe("publishing");
    expect(events()).toHaveLength(2);
    await publish("a");
    await at("02T12:11");
    expect(events()).toHaveLength(4);
  });

  // Earlier versions kept one alert open for a whole incident. The oldest gave its records no ID.
  it.each<[string, object, string]>([
    ["an ID", { id: "old-3" }, "old-3"],
    ["only a time", {}, "2026-11-01T12:01:00.001Z"],
  ])("goes on from an incident an earlier version opened, with %s", async (_, id, closes) => {
    const time = "2026-11-01T12:01:00.000Z";
    // An earlier incident that began and ended, all but one record at the same time.
    const older = "id" in id;
    seed(
      row("alert", older ? time : "2026-10-31T12:01:00.000Z", older ? { id: "old-1" } : {}),
      row("recovery", time, older ? { id: "old-2" } : {}),
      row("alert", time, id),
    );
    const before = readFileSync(join(directory, downtown + ".jsonl"), "utf8");
    await at("01T12:06");
    expect(events()).toHaveLength(3);
    await at("02T12:01");
    await recover("02T12:03");
    await at("02T12:06");
    expect(events().slice(3)).toMatchObject([
      { event: "alert", due: "2026-11-02" },
      { event: "recovery", closes },
      { event: "recovery", closes: events()[3].id },
    ]);
    expect(readFileSync(join(directory, downtown + ".jsonl"), "utf8").startsWith(before)).toBe(
      true,
    );
    await at("02T12:11");
    expect(events()).toHaveLength(6);
  });

  it("closes what a recovery of an earlier version left open", async () => {
    await at("01T12:01");
    await at("02T12:01");
    // An earlier version closes only the last alert.
    seed(...events(), row("recovery", "2026-11-02T12:06:00.000Z", { id: "old" }));
    await recover("02T12:03");
    await at("02T12:11");
    expect(events().slice(3)).toMatchObject([{ event: "recovery", closes: events()[0].id }]);
    expect(events()).toHaveLength(4);
  });

  it("closes an alert whose recorded recovery names another", async () => {
    const time = "2026-11-01T12:01:00.000Z";
    seed(row("alert", time, { id: "a" }), row("recovery", time, { id: "r", closes: "gone" }));
    await recover("01T12:03");
    await at("01T12:06");
    expect(events().slice(2)).toMatchObject([{ event: "recovery", closes: "a" }]);
    await at("01T12:11");
    expect(events()).toHaveLength(3);
  });

  const alert = { id: "a", ...row("alert", "2026-11-01T12:01:00.000Z") };
  const shopFile = () => readFileSync(join(directory, downtown + ".jsonl"), "utf8");
  const readable = () =>
    shopFile()
      .split("\n")
      .filter((line) => line.startsWith('{"id'))
      .map((line) => JSON.parse(line));
  const damaged = (...lines: (object | string)[]) => {
    const texts = lines.map((line) => (typeof line === "string" ? line : JSON.stringify(line)));
    writeFileSync(join(directory, downtown + ".jsonl"), texts.join("\n") + "\n");
    return shopFile();
  };
  const bad: [string, object | string][] = [
    ["cut short", "{"],
    ["no record at all", { hello: 1 }],
    ["a recovery that names no alert", { ...alert, id: "x", event: "recovery", closes: "" }],
    ["an alert with an empty ID", { ...alert, id: "" }],
  ];

  // Such a line hid every later miss from this server's own file until someone repaired it.
  it.each(bad)("goes on recording after a line in the middle that is %s", async (_, line) => {
    const recovery = { id: "r", ...row("recovery", "2026-11-01T12:06:00.000Z"), closes: "a" };
    const before = damaged(alert, line, recovery);
    for (const time of ["02T12:01", "02T12:06", "03T12:01"])
      expect((await at(time)).issue).toBe("missed");
    expect(shopFile().startsWith(before)).toBe(true);
    const added = readable().slice(-2);
    expect(added).toMatchObject([
      { event: "alert", due: "2026-11-02" },
      { event: "alert", due: "2026-11-03" },
    ]);
    await recover("03T12:03");
    for (const time of ["03T12:06", "03T12:11"]) expect((await at(time)).issue).toBeNull();
    expect(readable().slice(-2)).toMatchObject(
      added.map(({ id }) => ({ event: "recovery", closes: id })),
    );
    expect(shopFile().trimEnd().split("\n")).toHaveLength(7);
  });

  // The check still fails, as it always did there, so someone looks at the file.
  it.each(bad)(
    "records what it finds after a last line that is %s, then fails",
    async (_, line) => {
      const before = damaged(alert, line);
      await expect(at("02T12:01")).rejects.toThrow();
      expect(shopFile().startsWith(before)).toBe(true);
      expect(readable().at(-1)).toMatchObject({
        event: "alert",
        due: "2026-11-02",
        issue: "missed",
      });
      const written = shopFile();
      expect((await at("02T12:06")).issue).toBe("missed");
      expect(shopFile()).toBe(written);
    },
  );

  it("never names an alert by an empty ID, which it could not read back", async () => {
    damaged({ ...alert, id: "" });
    await recover("01T12:03");
    await expect(at("01T12:06")).rejects.toThrow();
    expect(shopFile()).not.toContain("closes");
    await expect(at("02T12:01")).rejects.toThrow();
    expect((await at("02T12:06")).issue).toBe("missed");
    await recover("02T12:07");
    for (const time of ["02T12:11", "02T12:16"]) expect((await at(time)).issue).toBeNull();
    const [, missed, ...rest] = readable();
    expect(rest).toMatchObject([{ event: "recovery", closes: missed.id }]);
  });

  it("closes an ID that two alerts share once, and comes to rest", async () => {
    damaged(alert, { ...alert, due: "2026-10-31" });
    await recover("01T12:03");
    for (const time of ["01T12:06", "01T12:11", "01T12:16"]) await at(time);
    expect(events().slice(2)).toMatchObject([{ event: "recovery", closes: "a" }]);
    expect(events()).toHaveLength(3);
  });

  it("keeps an alert open that only another shop's recovery follows", async () => {
    const recovery = { ...row("recovery", alert.checkedAt), source: "stock:test-midtown" };
    damaged(alert, recovery);
    await recover("01T12:03");
    await at("01T12:06");
    expect(events().slice(2)).toMatchObject([{ event: "recovery", closes: "a" }]);
  });

  it.runIf(hasRealPostgres)(
    "records each day and each recovery once across concurrent checks",
    async () => {
      const overlap = (now: string) =>
        Promise.all(
          Array.from({ length: 4 }, () =>
            connectForImport().withSession((db) => checkStock(db, settings(downtown, now))),
          ),
        );
      for (const day of ["01", "02", "03"]) await overlap(`2026-11-${day}T12:01:00Z`);
      expect(dues()).toEqual(["01", "02", "03"]);
      expect(events()).toHaveLength(3);
      await recover("03T12:03");
      await overlap("2026-11-03T12:06:00Z");
      expect(events().slice(3)).toMatchObject(alerts().map(({ id }) => ({ closes: id })));
      expect(events()).toHaveLength(6);
    },
  );
});

// Some editors drop it.
it("adds its record on a line of its own when the file lost its last line break", async () => {
  await check();
  const path = join(directory, downtown + ".jsonl");
  const kept = readFileSync(path, "utf8").trimEnd();
  writeFileSync(path, kept);
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  await publish("a");
  await check(downtown, "2026-11-01T12:06:00Z");
  expect(readFileSync(path, "utf8").startsWith(kept + "\n")).toBe(true);
  expect(events()).toMatchObject([{ event: "alert" }, { event: "recovery" }]);
});

it("counts a rejection that reached the source lock after a save, though its process started first", async () => {
  const { promise: lockedOut, resolve: letIn } = Promise.withResolvers<void>();
  vi.setSystemTime(Date.now() - 60_000);
  const rejection = importStockFile(
    {
      async withSession(work) {
        await lockedOut;
        return database.db.withSession(work);
      },
    },
    downtown,
    file("2026-11-01T11:30:00Z", "broken", "broken.json"),
  );
  vi.useRealTimers();
  await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z"));
  await publish("a");
  expect((await check()).issue).toBeNull();
  letIn();
  expect((await rejection).status).toBe("failed");
  expect((await check()).issue).toBe("failed-save");
});

it.runIf(hasRealPostgres)(
  "an earlier rejection recorded late cannot undo a successful retry",
  async () => {
    const failed = await importStockFile(
      {
        async withSession(work) {
          try {
            return await connectForImport().withSession(work);
          } catch (error) {
            const retry = file("2026-11-01T11:00:00Z");
            await importStockFile(database.db, downtown, retry);
            await publish("a");
            throw error;
          }
        },
      },
      downtown,
      file("2026-11-01T10:00:00Z", "broken"),
    );
    expect(failed.status).toBe("failed");
    expect(await check()).toMatchObject({
      issue: null,
      receivedAt: new Date("2026-11-01T11:00:00Z"),
    });
    expect(events()).toEqual([]);
    await importStockFile(database.db, downtown, file("2026-11-01T11:30:00Z", "broken"));
    expect((await check()).issue).toBe("failed-save");
  },
);

it.runIf(hasRealPostgres)(
  "captures a single incident and recovery across concurrent checks and fresh sessions",
  async () => {
    const overlap = () =>
      Promise.all(
        Array.from({ length: 4 }, () =>
          connectForImport().withSession((db) => checkStock(db, settings())),
        ),
      );
    await overlap();
    services.set(downtownImport, "running");
    await importStockFile(database.db, downtown, file("2026-11-01T12:00:00Z"));
    await overlap();
    expect(events()).toMatchObject([{ event: "alert", issue: "missed" }]);
    await publish("a");
    services.delete(downtownImport);
    await overlap();
    expect(events()).toMatchObject([{ event: "alert" }, { event: "recovery" }]);
  },
);

it.runIf(hasRealPostgres)(
  "a check waiting behind another check sees a publication confirmed during the wait",
  async () => {
    await importStockFile(database.db, downtown, file("2026-11-01T11:00:00Z"));
    let waiting: ReturnType<typeof checkStock> | undefined;
    await database.db.transaction(async (tx) => {
      expect((await checkStock(tx, settings())).issue).toBe("unconfirmed");
      waiting = connectForImport().withSession(async (db) => {
        await db.execute(sql`SET default_transaction_isolation = 'repeatable read'`);
        return checkStock(db, settings());
      });
      const blocked = sql`SELECT pid FROM pg_locks
        WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
      await expect.poll(() => rows(tx, blocked), { timeout: 10_000 }).toHaveLength(1);
      await tx.execute(sql`UPDATE search_publication
        SET published_revision = revision, generation = repeat('a', 64)`);
    });
    expect(await waiting).toMatchObject({ issue: null, publishedAt: expect.any(Date) });
    expect(events()).toMatchObject([{ event: "alert" }, { event: "recovery" }]);
  },
);
