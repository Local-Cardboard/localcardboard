import { sql } from "drizzle-orm";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkStock, systemdImportService } from "@/tools/check-stock";
import { readLastLine } from "@/lib/stock-alert-file";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { connectForImport } from "@/db/client";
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

it("reads a missing import unit as unavailable", () => {
  expect(systemdImportService("lcb-import-test-missing.service")).toBe("unavailable");
});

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

it("ignores a check that started before an already recorded missed delivery", async () => {
  await check(downtown, "2026-11-01T12:00:00Z");
  await check(downtown, "2026-11-01T11:59:59.999Z");
  await check();
  expect(events()).toMatchObject([{ event: "alert", issue: "missed" }]);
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
  const uid = (nth: number) => `stock:test-downtown:${events()[2 * nth - 2].id}`;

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
    for (const day of ["02", "03"]) {
      const delivery = file(`2026-11-${day}T10:00:00Z`);
      expect(await importAt(`2026-11-${day}T12:00:00Z`, delivery)).toBe("failed");
      expect((await check(downtown, `2026-11-${day}T12:01:00Z`)).issue).toBe("missed");
    }
    const alert = { event: "alert", issue: "missed", due: "2026-11-02" };
    expect(events()).toMatchObject([alert]);
    // The date comes, and the next file loads again.
    expect(await importAt("2026-12-02T12:00:00Z", file("2026-12-02T10:00:00Z"))).toBe("succeeded");
    await publish("b");
    expect((await check(downtown, "2026-12-02T12:01:00Z")).issue).toBeNull();
    expect(events()).toMatchObject([alert, { event: "recovery" }]);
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
  let letIn!: () => void;
  const lockedOut = new Promise<void>((resolve) => {
    letIn = resolve;
  });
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

describe("readLastLine", () => {
  it("matches full-file trimEnd().split().at(-1) across chunk boundaries and UTF-8", () => {
    const missing = join(directory, "missing.jsonl");
    expect(readLastLine(missing)).toBeUndefined();

    const cases = [
      "",
      "   \n\t\r\n",
      '{"id":"1"}',
      '{"id":"1"}\n',
      '{"id":"1"}\n{"id":"2"}\n\n   \n',
      // Last line spans > 4 KiB chunk boundary with multi-byte UTF-8 characters.
      `${'{"id":"old"}\n'.repeat(500)}{"id":"long","note":"${"é—🐉".repeat(1500)}"}\n`,
      // Multi-byte UTF-8 characters right at the 4 KiB boundary from EOF.
      `${"a".repeat(2000)}\n${"é".repeat(2049)}\n`,
      // Trailing Unicode whitespace line after a real line.
      '{"id":"kept"}\n\u00a0\n',
    ];
    for (const [index, content] of cases.entries()) {
      const path = join(directory, `tail-${index}.jsonl`);
      writeFileSync(path, content, "utf8");
      const expected = content.trimEnd().split("\n").at(-1) || undefined;
      expect(readLastLine(path), `case ${index}`).toBe(expected);
    }
  });
});
