import { sql } from "drizzle-orm";
import childProcess from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkStock, systemdImportService } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { connectForImport } from "@/db/import-client";
import { rows } from "@/db/query";
import { loadShops } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { importStockFile } from "@/lib/stock-import";
import { hasRealPostgres, resetShops } from "./db";
import { sendAsEarlier } from "./earlier-stock-sender";
import { withTestDatabase } from "./import-helpers";
import { testShops } from "./search-fixtures";
import { withoutCopies } from "./stock-alert-copies";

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
const downtownImport = "lcb-import@test-downtown.service";
const morning = "2026-11-01T12:01:00Z";
const settings = (slug = downtown, now = morning) => ({
  slug,
  firstDay: "2026-11-01",
  directory,
  now: new Date(now),
  service: (...units: string[]) => {
    for (const unit of units) {
      const state = services.get(unit);
      if (state && state !== "unavailable") return state;
    }
    return "unavailable";
  },
});
const check = (slug = downtown, now = morning) => checkStock(database.db, settings(slug, now));
const events = (slug = downtown) => {
  const path = join(directory, slug + ".jsonl");
  return existsSync(path)
    ? withoutCopies(
        readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      )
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
  services.set("lcb-import@test-midtown.service", "running");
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

it("checks the templated import unit first with fallback to the legacy unit name", async () => {
  await importStockFile(database.db, downtown, file("2026-11-01T10:00:00Z"));
  const queried: string[][] = [];
  const checkWith = () =>
    checkStock(database.db, {
      ...settings(),
      service: (...units) => {
        queried.push(units);
        return settings().service(...units);
      },
    });
  services.set("lcb-import-test-downtown.service", "running");
  expect((await checkWith()).issue).toBe("publishing");
  expect(queried).toEqual([
    ["lcb-import@test-downtown.service", "lcb-import-test-downtown.service"],
  ]);

  services.set("lcb-import-test-downtown.service", "failed");
  expect((await checkWith()).issue).toBe("failed-refresh");

  services.set(downtownImport, "running");
  expect((await checkWith()).issue).toBe("publishing");

  services.set(downtownImport, "failed");
  services.set("lcb-import-test-downtown.service", "running");
  expect((await checkWith()).issue).toBe("failed-refresh");
});

it("queries multiple import units in a single systemctl show call", () => {
  const calls: unknown[][] = [];
  const before = childProcess.spawnSync;
  const mockSpawn = (stdout: string, status: number | null = 0) => {
    childProcess.spawnSync = ((...args: unknown[]) => {
      calls.push(args);
      return { status, stdout } as never;
    }) as never;
    syncBuiltinESMExports();
  };
  try {
    mockSpawn("inactive\n\nactivating\n");
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "running",
    );
    expect(calls).toEqual([
      [
        "/usr/bin/systemctl",
        [
          "show",
          "--property=ActiveState",
          "--value",
          "lcb-import@shop.service",
          "lcb-import-shop.service",
        ],
        { encoding: "utf8", timeout: 2_000 },
      ],
    ]);

    mockSpawn("activating\n\nfailed\n");
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "running",
    );

    mockSpawn("failed\n\nactivating\n");
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "failed",
    );

    mockSpawn("inactive\n\nfailed\n");
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "failed",
    );

    mockSpawn("failed\n\ninactive\n");
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "failed",
    );

    mockSpawn("inactive\n\ninactive\n");
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "unavailable",
    );

    mockSpawn("activating\n\ninactive\n", 1);
    expect(systemdImportService("lcb-import@shop.service", "lcb-import-shop.service")).toBe(
      "unavailable",
    );
  } finally {
    childProcess.spawnSync = before;
    syncBuiltinESMExports();
  }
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

  // The sender of the release before this one, which a server can go back to.
  const earlierSender = (heard: string[]) =>
    sendAsEarlier(directory, downtown, (state, id) =>
      heard.push(`${state === "ok" ? "recovery" : "alert"} ${id}`),
    );
  // Three missed days, the first opened by an older version or not, or one of two left open.
  it.each<[string, () => Promise<unknown>]>([
    ["this version opened them all", () => at("01T12:01")],
    [
      "an older one gave the first no ID",
      async () => seed(row("alert", "2026-11-01T12:01:00.000Z")),
    ],
  ])("closes each alert once whichever version sends when: %s", async (_, first) => {
    vi.spyOn(console, "log").mockReturnValue(undefined);
    await first();
    await at("02T12:01");
    await at("03T12:01");
    await recover("03T12:03");
    await at("03T12:06");
    const ids = ["01", "02", "03"].map(
      (day) =>
        events().find(({ due, event }) => event === "alert" && due.endsWith(day)).id ??
        "2026-11-01T12:01:00.000Z",
    );
    const all = ["alert", "recovery"].flatMap((event) => ids.map((id) => `${event} ${id}`));
    const path = join(directory, downtown + ".sent.json");
    let minute = Date.parse("2027-01-01T00:00:00Z");
    // This version sends up to `back`, the earlier one up to `again`, and this one the rest.
    for (let back = 0; back <= 6; back++)
      for (let again = back; again <= 6; again++) {
        rmSync(path, { force: true });
        const heard: string[] = [];
        for (let run = 0; run < 8; run++) {
          if (run >= back && run < again) earlierSender(heard);
          else
            await sendStockAlerts({
              directory,
              url: "http://127.0.0.1/",
              now: new Date((minute += 360_000)),
              send: async (_, init) => {
                const { state, alert_uid } = JSON.parse(init!.body as string);
                const id = alert_uid.slice("stock:test-downtown:".length);
                heard.push(`${state === "ok" ? "recovery" : "alert"} ${id}`);
                return new Response();
              },
            });
        }
        expect(heard, `back after ${back}, again after ${again}`).toEqual(all);
      }
  });

  // A person can cut the end off the file, also between the records of one check.
  it("closes every alert left after any cut, whichever version sends when", async () => {
    vi.spyOn(console, "log").mockReturnValue(undefined);
    for (const day of ["01", "02", "03"]) await at(`${day}T12:01`);
    await recover("03T12:03");
    await at("03T12:06");
    const whole = shopFile().split(/(?<=\n)/);
    // Three alerts, and each one's copy and recovery.
    expect(whole).toHaveLength(9);
    const path = join(directory, downtown + ".sent.json");
    let minute = Date.parse("2027-01-01T00:00:00Z");
    const heard: string[] = [];
    const now = async () =>
      void (await sendStockAlerts({
        directory,
        url: "http://127.0.0.1/",
        now: new Date((minute += 360_000)),
        send: async (_, init) => {
          const { state, alert_uid } = JSON.parse(init!.body as string);
          const id = alert_uid.slice("stock:test-downtown:".length);
          heard.push(`${state === "ok" ? "recovery" : "alert"} ${id}`);
          return new Response();
        },
      }));
    const before = () => Promise.resolve(earlierSender(heard));
    for (let left = 1; left <= 9; left++) {
      const cut = whole.slice(0, left).join("");
      const ids = whole.slice(0, Math.min(left, 3)).map((line) => JSON.parse(line).id);
      for (const olderCheck of [false, true]) {
        writeFileSync(join(directory, downtown + ".jsonl"), cut);
        // An earlier version records a recovery if the last record is an alert, and names none.
        if (olderCheck) {
          if (JSON.parse(whole[left - 1]!).event !== "alert") continue;
          const recovery = row("recovery", "2026-11-03T12:10:00.000Z", { id: "old" });
          writeFileSync(
            join(directory, downtown + ".jsonl"),
            cut + JSON.stringify(recovery) + "\n",
          );
          rmSync(path, { force: true });
          for (let run = 0; run < 9; run++) await before();
        }
        const sent = olderCheck ? readFileSync(path, "utf8") : undefined;
        const told = heard.splice(0);
        await at("03T12:11");
        const file = shopFile();
        for (let back = 0; back <= 6; back++)
          for (let again = back; again <= 6; again++) {
            writeFileSync(join(directory, downtown + ".jsonl"), file);
            if (sent) writeFileSync(path, sent);
            else rmSync(path, { force: true });
            heard.splice(0, heard.length, ...told);
            for (let run = 0; run < 9; run++) await (run >= back && run < again ? before() : now());
            const label = JSON.stringify({ left, olderCheck, back, again });
            expect(heard.toSorted(), label).toEqual(
              ids.flatMap((id) => [`alert ${id}`, `recovery ${id}`]).toSorted(),
            );
          }
        heard.length = 0;
      }
    }
  }, 15_000);

  it("copies an alert only when it isn't the last one that an earlier version reads", async () => {
    const copies = () => shopFile().split('"copy":true').length - 1;
    await at("01T12:01");
    await recover("01T12:03");
    await at("01T12:06");
    expect([events().length, copies()]).toEqual([2, 0]);
    // An earlier version closes only the last of two, so the first is left for this one.
    const [a, b] = ["a", "b"].map((id, n) =>
      row("alert", `2026-11-0${n + 1}T12:01:00.000Z`, { id }),
    );
    seed(a!, b!, row("recovery", "2026-11-02T12:06:00.000Z", { id: "old" }));
    await recover("02T12:07");
    await at("02T12:11");
    expect([events().at(-1).closes, copies()]).toEqual(["a", 1]);
    const heard: string[] = [];
    for (let run = 0; run < 6; run++) earlierSender(heard);
    expect(heard).toEqual(["alert a", "alert b", "recovery b", "recovery a"]);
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
    withoutCopies(
      shopFile()
        .split("\n")
        .filter((line) => line.startsWith('{"id'))
        .map((line) => JSON.parse(line)),
    );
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
    // With a copy of each alert, for an earlier version.
    expect(shopFile().trimEnd().split("\n")).toHaveLength(9);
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
    // The later one's day has its alert.
    damaged(alert, { ...alert, due: "2026-11-02" });
    await at("02T13:01");
    expect(events()).toHaveLength(2);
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
// The oldest version gave its records no ID. Each goes by its time, or by the first millisecond after
// it that no earlier record has. A `legacyBasis` keeps those, for when someone deletes a record.
describe("records without an ID", () => {
  const history = () => join(directory, downtown + ".jsonl");
  const progress = () => join(directory, downtown + ".sent.json");
  const T = "2026-11-01T12:01:00.000Z";
  const plus = (ms: number, from = T) => new Date(Date.parse(from) + ms).toISOString();
  const row = (event: "alert" | "recovery", checkedAt = T, more: object = {}) => ({
    ...{ event, source: "stock:test-downtown", checkedAt, due: "2026-11-01" },
    ...{ issue: event === "alert" ? "missed" : null, ...more },
  });
  const alert = (checkedAt = T, more: object = {}) => row("alert", checkedAt, more);
  const recovery = (checkedAt = T, more: object = {}) => row("recovery", checkedAt, more);
  const pairs = (count: number) =>
    Array.from({ length: count }, () => [alert(), recovery()]).flat();
  type Row = ReturnType<typeof row> & { id?: string; closes?: string };
  // Worked out apart from the check: each row's slot is given as milliseconds after T.
  const basis = (rows: Row[], slots = rows.map((_, n) => n), opening?: number) =>
    JSON.parse(
      JSON.stringify({
        version: 1,
        rows: rows.map(({ event, source, checkedAt, due, issue, id, closes }, n) => ({
          ...{ event, source, checkedAt, due, issue, id, closes },
          slot: Date.parse(T) + slots[n]!,
          name: id ?? plus(slots[n]!),
        })),
        opening,
      }),
    ) as object;
  const text = (...rows: (object | string)[]) =>
    rows.map((one) => (typeof one === "string" ? one : JSON.stringify(one)) + "\n").join("");
  const write = (...rows: (object | string)[]) => {
    writeFileSync(history(), text(...rows));
    return text(...rows);
  };
  const save = (given: object) =>
    writeFileSync(
      progress(),
      JSON.stringify({ sentThrough: null, triedAt: null, failures: 0, ...given }),
    );
  // A check that finds each due day missed, or nothing wrong.
  const misses = (now: string) => check(downtown, now);
  const heals = (now: string) =>
    checkStock(database.db, { ...settings(downtown, now), firstDay: "2100-01-01" });
  // What a check adds, which are whole lines after the bytes that were there.
  const adds = async (work: () => Promise<unknown>) => {
    const read = () => (existsSync(history()) ? readFileSync(history(), "utf8") : "");
    const before = read();
    const file = existsSync(history()) ? statSync(history()).ino : 0;
    await work();
    const after = read();
    expect(after.startsWith(before)).toBe(true);
    const rest = after.slice(before.length);
    if (!rest) {
      expect(existsSync(history()) ? statSync(history()).ino : 0).toBe(file);
      return [];
    }
    const lines = before && !before.endsWith("\n") ? rest.replace(/^\n/, "") : rest;
    expect(rest).toBe((before && !before.endsWith("\n") ? "\n" : "") + lines);
    const saved = lines
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line) as Row & { legacyBasis?: object });
    expect(lines).toBe(text(...saved));
    const earlier = before.split("\n").filter((line) => /^\{.*"due".*\}$/.test(line));
    const rows = withoutCopies(
      saved,
      earlier.map((line) => JSON.parse(line) as Row),
    );
    for (const { id } of rows) expect(id).toMatch(/^[0-9a-f-]{36}$/);
    return rows;
  };
  // What the receiver gets from the sender's next runs, + for an alert and - for its ok, by the ID
  // in the alert_uid, and what each run said.
  let sending = Date.parse("2027-01-01T00:00:00Z");
  const send = async (runs: number) => {
    vi.spyOn(console, "log").mockReturnValue(undefined);
    vi.spyOn(console, "error").mockReturnValue(undefined);
    const heard: string[] = [];
    const said: boolean[] = [];
    for (let n = 0; n < runs; n++)
      said.push(
        await sendStockAlerts({
          directory,
          url: "http://127.0.0.1/",
          now: new Date((sending += 360_000)),
          send: async (_, init) => {
            const { state, alert_uid } = JSON.parse(init!.body as string);
            heard.push(
              (state === "ok" ? "-" : "+") + alert_uid.slice("stock:test-downtown:".length),
            );
            return new Response();
          },
        }),
      );
    return { heard, good: said.every(Boolean) };
  };

  it("preserves invalid UTF-8 bytes when recording the next missed delivery", async () => {
    const damaged = Buffer.from([0xff, 0x0a]);
    writeFileSync(history(), damaged);
    await expect(misses(T)).rejects.toThrow(/^line 1 of the stock alerts is not a valid record$/);
    const after = readFileSync(history());
    expect(after.subarray(0, damaged.length)).toEqual(damaged);
    expect(JSON.parse(after.toString("utf8", damaged.length))).toMatchObject({
      event: "alert",
      issue: "missed",
      due: "2026-11-01",
    });
  });

  it("refuses invalid UTF-8 inside an ID without sending or closing a renamed alert", async () => {
    const damaged = Buffer.from(text(alert(T, { id: "bad-id" })));
    damaged[damaged.indexOf("bad-id")] = 0xff;
    writeFileSync(history(), damaged);
    expect(await send(1)).toEqual({ good: false, heard: [] });
    expect(existsSync(progress())).toBe(false);
    await expect(heals("2026-11-01T12:06:00Z")).rejects.toThrow(
      /^line 1 of the stock alerts is not a valid record$/,
    );
    expect(readFileSync(history())).toEqual(damaged);
  });

  it.each([
    ["no file", undefined],
    ["nothing", ""],
    ["blank lines", " \n\n\t\n"],
    ["a record and blank lines", `\n${JSON.stringify(alert(T, { id: "a" }))}\n \n\n`],
    ["a record and no last line end", JSON.stringify(alert(T, { id: "a" }))],
    ["a record and a space", JSON.stringify(alert(T, { id: "a" })) + "\n "],
  ])("keeps empty and separator bytes: %s", async (_, given) => {
    if (given !== undefined) writeFileSync(history(), given);
    const open = given?.includes("alert") ?? false;
    if (!open) expect(await adds(() => heals("2026-11-01T12:06:00Z"))).toEqual([]);
    if (open) expect(await adds(() => misses("2026-11-01T12:06:00Z"))).toEqual([]);
    expect(await adds(() => misses("2026-11-02T12:01:00Z"))).toMatchObject([
      { event: "alert", due: "2026-11-02" },
    ]);
    expect(await adds(() => misses("2026-11-02T12:06:00Z"))).toEqual([]);
    expect(await adds(() => heals("2026-11-02T12:11:00Z"))).toHaveLength(open ? 2 : 1);
    expect(await adds(() => heals("2026-11-02T12:16:00Z"))).toEqual([]);
  });

  // x has T + 1 here, so the alert of that time gets T + 2.
  it("counts mixed slot reservations, and keeps them with the first record it adds", async () => {
    const rows = [alert(), recovery(T, { id: "x" }), alert(plus(1))];
    write(...rows);
    // An alert of today, which covers it.
    expect(await adds(() => misses("2026-11-01T12:06:00Z"))).toEqual([]);
    const [first] = await adds(() => misses("2026-11-02T12:01:00Z"));
    expect(first).toMatchObject({ due: "2026-11-02", legacyBasis: basis(rows) });
    expect(first!.legacyBasis).toEqual(basis(rows));
    const [second] = await adds(() => misses("2026-11-03T12:01:00Z"));
    expect(second).not.toHaveProperty("legacyBasis");
    const closed = await adds(() => heals("2026-11-03T12:06:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual([plus(2), first!.id, second!.id]);
    expect(closed.map(({ legacyBasis }) => legacyBasis)).toEqual([
      ...[basis(rows, undefined, 2), undefined, undefined],
    ]);
    expect((await send(9)).heard).toEqual([
      ...["+" + T, "-" + T, "+" + plus(2), "+" + first!.id, "+" + second!.id],
      ...["-" + plus(2), "-" + first!.id, "-" + second!.id],
    ]);
  });

  it.each([
    ...[1, -1, 2, 999, 1000, 86_400_000].map((ms) => plus(ms)),
    ...["2026-11-01T12:01:00Z", "2026-11-01T06:01:00.000-06:00", "gone", "b"],
  ])("takes an exact target or orphan for a recovery of %s", async (closes) => {
    write(
      ...[alert(), alert(T, { id: "b", source: "stock:test-midtown" })],
      recovery(T, { id: "r", closes }),
    );
    const added = await adds(() => heals("2026-11-01T12:06:00Z"));
    expect(added).toMatchObject([{ event: "recovery", closes: T }]);
    expect(await adds(() => heals("2026-11-01T12:11:00Z"))).toEqual([]);
  });

  it("keeps an alert open beside conflicting progress identities, and closes it once", async () => {
    const x = { id: "x" };
    write(
      ...[alert(T, x), recovery(T, { ...x, closes: "x" })],
      alert(T, { ...x, source: "stock:test-midtown" }),
    );
    const added = await adds(() => heals("2026-11-01T12:06:00Z"));
    expect(added).toMatchObject([{ event: "recovery", closes: "x" }]);
    // An alert of the same ID after that is none that the receiver would hear of.
    write(alert(T, x), added[0]!, alert("2026-11-02T12:01:00.000Z", { ...x, due: "2026-11-02" }));
    const [fresh] = await adds(() => misses("2026-11-02T12:06:00Z"));
    expect(fresh).toMatchObject({ event: "alert", due: "2026-11-02" });
    expect(await send(5)).toEqual({ heard: ["+x", "-x", "+" + fresh!.id], good: true });
  });

  const cuts = [1, 2, 5, 500].flatMap((count) =>
    [0, 1, 2, 2 * count, 2 * count + 1].flatMap((sent) =>
      (["the check", "the sender"] as const).map((first) => ({ count, sent, first })),
    ),
  );
  it.each(cuts)(
    "closes the right alert through bound pair cuts: $count pairs, $sent sent, first seen by $first",
    async ({ count, sent, first }) => {
      const rows = [...pairs(count), alert()];
      const open = plus(2 * count);
      write(...rows);
      const ids = rows.map((_, n) => plus(n));
      save({ sent: ids.slice(0, sent) });
      const drop = () => {
        const lines = readFileSync(history(), "utf8").split(/(?<=\n)/);
        writeFileSync(history(), lines.slice(2 * count).join(""));
      };
      let heard: string[] = [];
      if (first === "the check") {
        const [next] = await adds(() => misses("2026-11-02T12:01:00Z"));
        expect(next!.legacyBasis).toEqual(basis(rows));
        drop();
        heard = (await send(3)).heard;
      } else {
        // One more notice, or none if all were sent. A refused one is enough.
        await sendStockAlerts({
          directory,
          url: "http://127.0.0.1/",
          now: new Date((sending += 360_000)),
          send: async () => new Response(null, { status: 500 }),
        });
        if (sent > 2 * count) save({ sent: ids, legacyBasis: basis(rows) });
        drop();
        const [next] = await adds(() => misses("2026-11-02T12:01:00Z"));
        expect(next!.legacyBasis).toEqual(basis(rows));
        rmSync(progress());
        save({ sent: ids.slice(0, sent) });
      }
      const next = events().at(-1).id;
      const closed = await adds(() => heals("2026-11-02T12:06:00Z"));
      expect(closed.map(({ closes }) => closes)).toEqual([open, next]);
      expect(closed[0]!.legacyBasis).toEqual(basis(rows, undefined, 2 * count));
      expect(await adds(() => heals("2026-11-02T12:11:00Z"))).toEqual([]);
      const rest = await send(7);
      expect(rest.good).toBe(true);
      expect([...heard, ...rest.heard]).toEqual([
        ...["+" + open].slice(sent > 2 * count ? 1 : 0),
        ...["+" + next, "-" + open, "-" + next],
        // An earlier version now calls the open one T, and may have sent it so.
        ...(sent > 0 ? ["-" + T] : []),
      ]);
    },
    30_000,
  );

  it("closes nothing by a bare versus bound target alone", async () => {
    // The first names an alert that nothing says was ever here. The second says so itself.
    const rows = [...pairs(1), alert()];
    const closing = { id: "r", closes: plus(2) };
    write(alert(), recovery(T, closing));
    expect(await adds(() => heals("2026-11-01T12:06:00Z"))).toMatchObject([{ closes: T }]);
    write(alert(), recovery(T, { ...closing, legacyBasis: basis(rows, undefined, 2) }));
    expect(await adds(() => heals("2026-11-01T12:06:00Z"))).toEqual([]);
  });

  const max = 8_640_000_000_000_000;
  it("records past a damaged record boundary where a time leaves no ID", async () => {
    const [before, last] = [new Date(max - 1).toISOString(), new Date(max).toISOString()];
    const closed = [alert(T, { id: "x" }), recovery(T, { id: "y", closes: "x" })];
    // The first has the last ID there is. The records after them are good, and so is the check.
    write(alert(last), recovery(last), ...closed);
    const [added] = await adds(async () =>
      expect((await misses("2026-11-03T12:01:00Z")).issue).toBe("missed"),
    );
    expect(added).toMatchObject({ event: "alert", due: "2026-11-03" });
    const heal = () => heals("2026-11-03T12:06:00Z");
    expect((await adds(heal)).map(({ closes }) => closes)).toEqual([last, added!.id]);
    // As the last record it fails the check, and also when there is nothing to add.
    write(...closed, alert(before), recovery(before), alert(before));
    const fails = async (work: () => Promise<unknown>) =>
      expect(work()).rejects.toThrow("line 5 of the stock alerts has a time that leaves no ID");
    expect(await adds(() => fails(heal))).toEqual([]);
    expect(await adds(() => fails(() => misses("2026-11-03T12:06:00Z")))).toMatchObject([
      { event: "alert", due: "2026-11-03" },
    ]);
  });

  it.each([
    ["cut JSON", '{"event":"alert","sou'],
    ...["", null, 7, false, [], {}].map((id) => [`the ID ${JSON.stringify(id)}`, alert(T, { id })]),
    ...["", null, 7, false, [], {}].map((closes) => [
      `the target ${JSON.stringify(closes)}`,
      recovery(T, { id: "x", closes }),
    ]),
    ["a bad day", alert(T, { due: "2026-02-30" })],
    ["a bad basis", alert(T, { id: "x", legacyBasis: { version: 1, rows: [] } })],
  ] as [string, object | string][])(
    "records past a damaged record boundary: %s",
    async (_, broken) => {
      const a = alert(T, { id: "a" });
      // As the last line, it fails the check that has nothing to add as well as one that has.
      write(a, broken);
      const fails = (work: Promise<unknown>) =>
        expect(work).rejects.toThrow(/^line 2 of the stock alerts is not a valid record$/);
      expect(await adds(() => fails(misses("2026-11-01T12:06:00Z")))).toEqual([]);
      const [next] = await adds(() => fails(misses("2026-11-02T12:01:00Z")));
      expect(next).toMatchObject({ event: "alert", due: "2026-11-02" });
      expect(await adds(() => misses("2026-11-02T12:06:00Z"))).toEqual([]);
      const closed = await adds(() => heals("2026-11-02T12:11:00Z"));
      expect(closed.map(({ closes }) => closes)).toEqual(["a", next!.id]);
      // Nor does it hold back a delivery.
      write(a, broken);
      expect(await adds(() => fails(heals("2026-11-01T12:06:00Z")))).toMatchObject([
        { closes: "a" },
      ]);
    },
  );

  it.each([0, 2])(
    "keeps the last alert and its recovery together after removing a closed pair and damage at offset %i",
    async (offset) => {
      const rows: (object | string)[] = [...pairs(1), alert()];
      rows.splice(offset, 0, "{");
      write(...rows);
      await heals("2026-11-01T12:06:00Z");
      // The first three lines are the damage and the closed pair, in either order.
      const remaining = readFileSync(history(), "utf8").split("\n").slice(3);
      writeFileSync(history(), remaining.join("\n"));
      expect(await send(4)).toEqual({ good: true, heard: ["+" + plus(2), "-" + plus(2)] });
    },
  );

  it("does not resend a delivered pair when an identical pair and damage are removed", async () => {
    write(...pairs(2), "{", alert());
    expect((await send(2)).heard).toEqual(["+" + T, "-" + T]);
    await heals("2026-11-01T12:06:00Z");
    const lines = readFileSync(history(), "utf8").split("\n");
    lines.splice(2, 3);
    writeFileSync(history(), lines.join("\n"));
    expect(await send(5)).toEqual({ good: true, heard: ["+" + plus(4), "-" + plus(4)] });
  });

  it("distinguishes closed pairs by the recovery as well as the alert", async () => {
    write(...pairs(1), alert(), recovery(plus(3)), "{", alert());
    expect((await send(2)).heard).toEqual(["+" + T, "-" + T]);
    await heals("2026-11-01T12:06:00Z");
    const lines = readFileSync(history(), "utf8").split("\n");
    lines.splice(4, 1);
    writeFileSync(history(), lines.slice(2).join("\n"));
    expect(await send(5)).toEqual({
      good: true,
      heard: ["+" + plus(2), "-" + plus(2), "+" + plus(4), "-" + plus(4)],
    });
  });

  it("ignores rollback copies when matching the alert left after a repair", async () => {
    const copy = alert(T, { id: "copy", copy: true });
    const closed = recovery(T, { id: "closed", closes: "copy", copy: true });
    write("{", ...pairs(1), copy, closed, alert());
    await heals("2026-11-01T12:06:00Z");
    const lines = readFileSync(history(), "utf8").split("\n");
    writeFileSync(history(), lines.slice(3).join("\n"));
    expect(await send(4)).toEqual({ good: true, heard: ["+" + plus(2), "-" + plus(2)] });
  });

  // Leave the last opening and the checker's recovery, then roll back to a writer
  // that gives new records no IDs. All times before the rollback are distinct.
  const repaired = async () => {
    write("{", alert(), recovery(plus(1)), alert(plus(2)));
    await heals("2026-11-01T12:06:00Z");
    const left = readFileSync(history(), "utf8").split("\n").slice(3).join("\n");
    writeFileSync(history(), left);
    return left;
  };

  describe("deliveries after repairing legacy pairs", () => {
    it("matches survivors and sends distinct rows appended after another cut", async () => {
      const left = await repaired();
      const open = alert(plus(600_002));
      writeFileSync(history(), left + text(alert(plus(600_000)), recovery(plus(600_001)), open));
      expect((await send(5)).heard).toHaveLength(5);
      const next = plus(600_004);
      writeFileSync(history(), left + text(open, recovery(plus(600_003)), alert(next)));
      expect(await send(3)).toEqual({ good: true, heard: ["-" + plus(600_002), "+" + next] });
    });

    it("keeps a known recovery when an unrelated earlier line breaks", async () => {
      const left = await repaired();
      const first = text(alert(plus(600_000), { id: "first" }));
      const later = plus(600_001);
      writeFileSync(history(), left + first + text(alert(later)));
      expect((await send(4)).heard).toEqual(["+" + plus(2), "-" + plus(2), "+first", "+" + later]);
      await heals(plus(900_000));
      writeFileSync(history(), readFileSync(history(), "utf8").replace(first, "{\n"));
      expect(await send(2)).toEqual({ good: false, heard: ["-" + later] });
    });

    it("closes the first accepted alert after deleting a later same-time pair", async () => {
      const left = await repaired();
      await send(2);
      const time = plus(600_000);
      const first = text(alert(time));
      const pair = text(alert(time, { due: "2026-11-02" }), recovery(plus(700_000)));
      writeFileSync(history(), left + first + pair);
      await heals(plus(900_000));
      const heard: string[] = [];
      for (let n = 0; n < 3; n++)
        sendAsEarlier(directory, downtown, (state, id) =>
          heard.push((state === "ok" ? "-" : "+") + id),
        );
      expect(heard).toEqual(["+" + time, "+" + plus(1, time), "-" + plus(1, time)]);
      writeFileSync(history(), readFileSync(history(), "utf8").replace(pair, ""));
      expect(await send(3)).toEqual({ good: true, heard: ["-" + time] });
    });

    it.each([600_000, 1_200_000])(
      "recognizes a new alert after the retained recovery when the clock reads T+%i",
      async (offset) => {
        const left = await repaired();
        const time = plus(600_000);
        const first = text(alert(time));
        writeFileSync(history(), left + first);
        await heals(plus(900_000));
        expect((await send(4)).heard).toEqual([
          "+" + plus(2),
          "-" + plus(2),
          "+" + time,
          "-" + time,
        ]);
        const saved = readFileSync(history(), "utf8");
        const next = text(alert(plus(offset)));
        if (offset !== 600_000) {
          // The same new time before the recovery could be an edit of the opening.
          writeFileSync(history(), saved.replace(first, next));
          expect(await send(2)).toEqual({ good: false, heard: [] });
        }
        writeFileSync(history(), saved.replace(first, "") + next);
        const id = offset === 600_000 ? plus(1, time) : plus(offset);
        expect(await send(2)).toEqual({ good: true, heard: ["+" + id] });
        await heals(plus(1_500_000));
        // The earlier sender still calls the new alert by its original time.
        // Close that name too when it differs from the current sender's.
        const heard = id === plus(offset) ? ["-" + id] : ["-" + id, "-" + time];
        expect(await send(3)).toEqual({ good: true, heard });
      },
    );

    it("refuses to resend the last delivered alert when it is changed in place", async () => {
      const left = await repaired();
      const time = plus(600_000);
      const original = left + text(alert(time));
      writeFileSync(history(), original);
      expect((await send(3)).heard).toEqual(["+" + plus(2), "-" + plus(2), "+" + time]);
      const before = readFileSync(progress(), "utf8");
      const edited = left + text(alert(time, { issue: "failed-save" }));
      writeFileSync(history(), edited);
      await expect(misses(plus(900_000))).rejects.toThrow("can't be told");
      expect(readFileSync(history(), "utf8")).toBe(edited);
      expect(await send(2)).toEqual({ good: false, heard: [] });
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("can't be told"));
      expect(readFileSync(progress(), "utf8")).toBe(before);

      writeFileSync(history(), original + text(recovery(plus(900_000))));
      expect(await send(2)).toEqual({ good: true, heard: ["-" + time] });
    });

    it("still records a different missed day while an edited alert is withheld", async () => {
      const left = await repaired();
      const time = plus(600_000);
      writeFileSync(history(), left + text(alert(time)));
      await send(3);
      writeFileSync(history(), left + text(alert(time, { issue: "failed-save" })));
      const checkNextDay = () =>
        expect(misses("2026-11-02T12:06:00Z")).rejects.toThrow("can't be told");
      expect(await adds(checkNextDay)).toMatchObject([{ event: "alert", due: "2026-11-02" }]);
      expect(await adds(checkNextDay)).toEqual([]);
    });

    it("keeps an accepted alert when a damaged earlier line is replaced", async () => {
      const left = await repaired();
      const old = text(alert(plus(600_000), { id: "first" }));
      const later = plus(600_001);
      writeFileSync(history(), left + old + text(alert(later)));
      expect((await send(4)).heard.at(-1)).toBe("+" + later);
      const replacement = text(alert(later, { id: "first" }));
      writeFileSync(history(), left + replacement + text(alert(later)));
      expect((await send(2)).heard).toEqual([]);
    });

    it("distinguishes the current sender's receipt for a deleted pair", async () => {
      write(alert(), recovery(plus(1)), "{", alert(plus(2)));
      expect((await send(2)).heard).toEqual(["+" + T, "-" + T]);
      await heals(plus(300_000));
      const left = readFileSync(history(), "utf8").split("\n").slice(3).join("\n");
      writeFileSync(history(), left);
      expect((await send(2)).heard).toEqual(["+" + plus(2), "-" + plus(2)]);
      writeFileSync(history(), left + text(alert()));
      expect(await send(2)).toEqual({ good: true, heard: ["+" + plus(3)] });
    });

    it("keeps disputed receipts disputed after sending an unrelated recovery", async () => {
      const left = await repaired();
      await send(2);
      writeFileSync(history(), left + text(alert(plus(600_000), { id: "first" }), alert()));
      await heals(plus(900_000));
      const heard: string[] = [];
      for (let i = 0; i < 2; i++) sendAsEarlier(directory, downtown, (_, id) => heard.push(id));
      expect(heard).toEqual(["first", T]);
      expect(await send(1)).toEqual({ good: true, heard: ["-first"] });
      // The rollback copy can close the actual receipt at T. The next run
      // must still report the conflict and never send a new alert at T+3.
      expect(await send(1)).toEqual({ good: true, heard: ["-" + T] });
      expect(await send(2)).toEqual({ good: false, heard: [] });
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("can't be told"));
    });

    it("sends a new alert after a checkpoint reached by both senders", async () => {
      const left = await repaired();
      save({ sentThrough: plus(300_000) });
      writeFileSync(history(), left + text(alert()));
      expect(await send(2)).toEqual({ good: true, heard: ["+" + plus(3)] });
    });

    it("does not repeat a surviving alert accepted under its rollback name", async () => {
      write("{", ...pairs(1), alert(), "{");
      await expect(heals(plus(300_000))).rejects.toThrow("line 5");
      writeFileSync(history(), readFileSync(history(), "utf8").split("\n").slice(3).join("\n"));
      const heard: string[] = [];
      sendAsEarlier(directory, downtown, (_, id) => heard.push(id));
      expect(heard).toEqual([T]);
      expect(await send(2)).toEqual({ good: false, heard: [] });
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("can't be told"));
    });
  });

  it("keeps a new alert's ID through a second cleanup after repair", async () => {
    const left = await repaired();
    const later = alert(T, { due: "2026-11-02" });
    writeFileSync(history(), left + text(...pairs(1), later));
    expect(await send(4)).toEqual({
      good: true,
      heard: ["+" + plus(2), "-" + plus(2), "+" + plus(3), "-" + plus(3)],
    });
    writeFileSync(history(), left + text(later));
    expect(await send(2)).toEqual({ good: true, heard: ["+" + plus(5)] });
  });

  it("does not bind a recovery across new damage after repair", async () => {
    const left = await repaired();
    const later = plus(600_000);
    const damaged = left + text("{", alert(later));
    writeFileSync(history(), damaged);
    await expect(heals(plus(900_000))).rejects.toThrow("can't be told");
    expect(readFileSync(history(), "utf8")).toBe(damaged);

    const restored = alert(later, { due: "2026-11-02" });
    writeFileSync(history(), left + text(restored, alert(later)));
    const closed = await adds(() => heals(plus(900_000)));
    expect(closed.map(({ closes }) => closes)).toEqual([later, plus(1, later)]);
  });

  it("reports an accepted rollback ID that overlaps a deleted pair after repair", async () => {
    const left = await repaired();
    await send(2);
    writeFileSync(history(), left + text(alert()));
    const heard: string[] = [];
    sendAsEarlier(directory, downtown, (_, id) => heard.push(id));
    expect(heard).toEqual([T]);
    expect(await send(2)).toEqual({ good: false, heard: [] });
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("can't be told"));
  });

  it("sends a named recovery past damage after the surviving alert", async () => {
    write("{", ...pairs(1), alert(), "{");
    await expect(heals(plus(300_000))).rejects.toThrow("line 5");
    writeFileSync(history(), readFileSync(history(), "utf8").split("\n").slice(3).join("\n"));
    save({ sent: [plus(2)] });
    expect(await send(2)).toEqual({ good: false, heard: ["-" + plus(2)] });
  });

  it.each([false, true])(
    "reports shifted rollback IDs when a copy used a time slot after repair (saved recovery: %s)",
    async (closed) => {
      const left = await repaired();
      await send(2);
      const later = plus(600_000);
      const copy = alert(later, { id: "copy", copy: true });
      const next = alert(later, { due: "2026-11-02" });
      writeFileSync(history(), left + text(copy, alert(later), recovery(plus(700_000)), next));
      if (closed) await heals(plus(900_000));
      const heard: string[] = [];
      for (let i = 0; i < 3; i++) sendAsEarlier(directory, downtown, (_, id) => heard.push(id));
      expect(heard).toEqual(["copy", plus(1, later), plus(1, later)]);
      // The copy's own recovery is safe. The other receipt belongs to the
      // first alert and must never authorize a recovery for the second.
      expect(await send(3)).toEqual({ good: false, heard: closed ? ["-copy"] : [] });
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("can't be told"));
      if (closed) {
        const pair = text(alert(later), recovery(plus(700_000)));
        writeFileSync(history(), readFileSync(history(), "utf8").replace(pair, ""));
        expect(await send(2)).toEqual({ good: false, heard: [] });
      }
    },
  );

  it("delivers an older version's new alert after a repaired recovery", async () => {
    const left = await repaired();
    const later = plus(600_000);
    writeFileSync(history(), left + text(alert(later)));
    expect(await send(5)).toEqual({
      good: true,
      heard: ["+" + plus(2), "-" + plus(2), "+" + later],
    });
  });

  it("recounts the old alerts when a damaged line is restored instead of removed", async () => {
    write(...pairs(1), "{", alert());
    await heals("2026-11-01T12:06:00Z");
    const repaired = readFileSync(history(), "utf8").replace(
      "{\n",
      text(alert(T, { id: "restored" })),
    );
    writeFileSync(history(), repaired);
    await heals("2026-11-01T12:11:00Z");
    const { heard, good } = await send(9);
    expect(good).toBe(true);
    expect(heard).toEqual([
      "+" + T,
      "-" + T,
      "+restored",
      "+" + plus(3),
      "-restored",
      "-" + plus(3),
    ]);
  });

  it("keeps no basis past a damaged line, which may hide a time, and closes right once repaired", async () => {
    write(alert(), "{", alert());
    const [added] = await adds(() => misses("2026-11-02T12:01:00Z"));
    expect(added!.legacyBasis).toEqual(basis([alert()]));
    await adds(() => heals("2026-11-02T12:06:00Z"));
    writeFileSync(history(), readFileSync(history(), "utf8").replace("{\n", text(recovery())));
    const closed = await adds(() => heals("2026-11-02T12:11:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual([plus(2)]);
    expect((await send(9)).heard).toEqual([
      ...["+" + T, "-" + T, "+" + plus(2), "+" + added!.id, "-" + added!.id, "-" + plus(2)],
      // Its name for an earlier version while the damaged line was there.
      "-" + plus(1),
    ]);
  });

  // The sender says what is wrong with its own file. A check records what it finds all the same.
  it.each([
    ["cut short", "{"],
    ["of another shape", "[]"],
    ["with a bad basis at capture and replay", { sent: [], legacyBasis: { version: 2, rows: [] } }],
  ])("records by itself beside progress %s", async (_, given) => {
    if (typeof given === "string") writeFileSync(progress(), given);
    else save(given);
    const before = readFileSync(progress(), "utf8");
    write(alert());
    const [added] = await adds(() => misses("2026-11-02T12:01:00Z"));
    expect(added).toMatchObject({ due: "2026-11-02" });
    // Without it, a check can't tell whether records are gone.
    expect(added).not.toHaveProperty("legacyBasis");
    const closed = await adds(() => heals("2026-11-02T12:06:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual([T, added!.id]);
    expect(readFileSync(progress(), "utf8")).toBe(before);
    expect((await send(1)).good).toBe(false);
  });

  // One of three records of one time is left, and this version never saw the others.
  it.each([
    [0, true],
    [1, true],
    [2, false],
    [3, false],
  ])("closes no guess after an ambiguous unbound cut with %i sent", async (sent, good) => {
    write(alert());
    save({ sent: [T, plus(1), plus(2)].slice(0, sent) });
    const checks = async (work: Promise<unknown>) =>
      good
        ? void (await work)
        : expect(work).rejects.toThrow(
            "line 1 of the stock alerts can't be told from other records",
          );
    const [next] = await adds(() => checks(misses("2026-11-02T12:01:00Z")));
    expect(next).toMatchObject({ event: "alert", due: "2026-11-02" });
    expect("legacyBasis" in next!).toBe(good);
    expect(await adds(() => checks(misses("2026-11-02T12:06:00Z")))).toEqual([]);
    const closed = await adds(() => checks(heals("2026-11-02T12:11:00Z")));
    expect(closed.map(({ closes }) => closes)).toEqual([...(good ? [T] : []), next!.id]);
    expect(await adds(() => checks(heals("2026-11-02T12:16:00Z")))).toEqual([]);
    if (good) return;
    // Only the ok for the name that an earlier version gives it.
    expect(await send(2)).toEqual({ heard: ["-" + T], good: false });
    // The deleted lines, put back. The check then closes the one that is still open.
    writeFileSync(history(), text(...pairs(1)) + readFileSync(history(), "utf8"));
    const late = await adds(() => heals("2026-11-02T12:21:00Z"));
    expect(late).toMatchObject([{ closes: plus(2) }]);
    expect(late[0]!.legacyBasis).toEqual(basis([...pairs(1), alert()], undefined, 2));
    const all = ["+" + plus(2), "+" + next!.id, "-" + next!.id, "-" + plus(2)];
    expect(await send(6)).toEqual({ heard: all.slice(sent - 2), good: true });
  });

  // What an older version had in the file, the milliseconds after T of what it sent, how many records
  // at the start someone deleted, and what is still open once those are back.
  const again = [alert(), recovery(plus(300_000)), alert()];
  const orphans = (count: number) => Array.from({ length: count }, (_, n) => recovery(plus(n + 1)));
  const incident = [alert(plus(-600_000)), recovery(plus(-300_000)), alert()];
  it.each<[string, Row[], number[], number, number | undefined]>([
    ["records 5 minutes apart", incident, [-600_000, -300_000, 0], 2, 0],
    [
      "records 5 minutes apart, with a recovery waiting",
      [...incident, recovery(plus(300_000))],
      [-600_000, -300_000, 0],
      2,
      undefined,
    ],
    [
      "the one that was sent and its recovery",
      [...incident, recovery(plus(300_000)), alert()],
      [-600_000, -300_000, 0],
      4,
      1,
    ],
    ["a pair that ended 2 ms later", [alert(), recovery(plus(2)), alert()], [0, 2], 2, 1],
    ["a pair that ended 3 ms later", [alert(), recovery(plus(3)), alert()], [0, 3], 2, 1],
    ["a pair that ended 5 minutes later", again, [0, 300_000], 2, 1],
    ["a pair before a sent alert", [...again, recovery(plus(1))], [0, 300_000, 1], 2, undefined],
    ["3 recoveries of nothing", [...orphans(3), ...again], [0, 300_000, 4], 5, 4],
    ["499 recoveries of nothing", [...orphans(499), ...again], [0, 300_000, 500], 501, 500],
    ["records 1 ms apart", [alert(), recovery(plus(1)), alert(plus(2))], [0, 1, 2], 2, 2],
    ["records some ms apart", [alert(), recovery(plus(1)), alert(plus(5))], [0, 1, 5], 2, 5],
  ])(
    "closes and covers nothing by an old record that was sent when another sent one is gone: %s",
    async (_, whole, at, gone, open) => {
      const fails = (work: Promise<unknown>) =>
        expect(work).rejects.toThrow("line 1 of the stock alerts can't be told from other records");
      for (const day of ["2026-11-01", "2026-11-02"]) {
        write(...whole.slice(gone));
        save({ sent: at.map((ms) => plus(ms)) });
        const before = readFileSync(progress(), "utf8");
        expect(await adds(() => fails(heals(`${day}T12:16:00Z`)))).toEqual([]);
        const [fresh, ...others] = await adds(() => fails(misses(`${day}T12:21:00Z`)));
        expect(fresh).toMatchObject({ event: "alert", due: day });
        expect(fresh).not.toHaveProperty("legacyBasis");
        expect(others).toEqual([]);
        expect(await adds(() => fails(misses(`${day}T12:26:00Z`)))).toEqual([]);
        const closed = await adds(() => fails(heals(`${day}T12:31:00Z`)));
        expect(closed.map(({ closes }) => closes)).toEqual([fresh!.id]);
        expect(closed[0]).not.toHaveProperty("legacyBasis");
        expect(await adds(() => fails(heals(`${day}T12:36:00Z`)))).toEqual([]);
        // At most the ok for the names that an earlier version gives them, after the delivery.
        const { heard, good } = await send(4);
        expect(good).toBe(false);
        expect(heard.filter((notice) => !notice.startsWith("-"))).toEqual([]);
        if (heard.length === 0) expect(readFileSync(progress(), "utf8")).toBe(before);
        // The deleted lines, put back.
        writeFileSync(history(), text(...whole.slice(0, gone)) + readFileSync(history(), "utf8"));
        const late = await adds(() => heals(`${day}T12:41:00Z`));
        expect(late.map(({ closes }) => closes)).toEqual(open === undefined ? [] : [plus(open)]);
        expect((await send(6)).good).toBe(true);
      }
    },
    30_000,
  );

  it("closes and covers nothing by an unsent old record either when a sent one is gone", async () => {
    write(alert(), recovery(plus(60_000)), alert(plus(120_000)));
    save({ sent: [T, plus(3)] });
    const fails = (work: Promise<unknown>) =>
      expect(work).rejects.toThrow("line 1 of the stock alerts can't be told from other records");
    expect(await adds(() => fails(heals("2026-11-01T12:06:00Z")))).toEqual([]);
    const [fresh] = await adds(() => fails(misses("2026-11-01T12:11:00Z")));
    expect(fresh).toMatchObject({ event: "alert", due: "2026-11-01" });
    const closed = await adds(() => fails(heals("2026-11-01T12:16:00Z")));
    expect(closed.map(({ closes }) => closes)).toEqual([fresh!.id]);
  });

  it.each<[string, object]>([
    ["only the one that is left was sent", { sent: [T] }],
    ["only the one that is gone was sent", { sent: [plus(3)] }],
    ["the other is no ID of an older version", { sent: [T, "x"] }],
    ["the other is another spelling", { sent: [T, "2026-11-01T12:01:00Z"] }],
    ["only a time was saved", { sentThrough: plus(3) }],
  ])("closes an old record when %s", async (_, given) => {
    write(alert());
    save(given);
    const closed = await adds(() => heals("2026-11-01T12:06:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual([T]);
  });

  it("closes what it can tell when a sent record is gone, by an ID or by a basis", async () => {
    const sent = [T, plus(3)];
    save({ sent });
    write(alert(T, { id: "x" }));
    const closed = async () =>
      (await adds(() => heals("2026-11-01T12:06:00Z"))).map(({ closes }) => closes);
    expect(await closed()).toEqual(["x"]);
    save({ sent, legacyBasis: basis([alert(), recovery(plus(3)), alert()], [0, 3, 1]) });
    write(alert());
    expect(await closed()).toEqual([plus(1)]);
  });

  it("lets a record that could be any of several close nothing, and still goes by its time", async () => {
    const heal = (now: string) =>
      adds(() => expect(heals(now)).rejects.toThrow("line 2 of the stock alerts can't be told"));
    const a = alert(T, { id: "a" });
    // The recovery can be of the second alert.
    write(a, alert(), recovery(plus(60_000), { id: "r" }));
    save({ sent: [plus(1), plus(2)] });
    expect(await heal("2026-11-01T12:06:00Z")).toMatchObject([{ closes: "a" }]);
    write(a, alert(plus(600_000)));
    save({ sent: [plus(600_000), plus(600_001)] });
    expect(await heal("2026-11-01T12:10:00Z")).toEqual([]);
    expect(await heal("2026-11-01T12:11:00Z")).toMatchObject([{ closes: "a" }]);
  });

  it("binds a recovery beside two alerts that share an ID", async () => {
    const x = alert(T, { id: "x" });
    const rows = [x, x, alert()];
    write(...rows);
    const closed = await adds(() => heals("2026-11-01T12:06:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual(["x", plus(2)]);
    expect(closed.map(({ legacyBasis }) => legacyBasis)).toEqual([
      basis(rows),
      basis(rows, undefined, 2),
    ]);
    // With the two deleted, the alert is still the one that was closed.
    write(alert(), ...closed);
    expect(await adds(() => heals("2026-11-01T12:11:00Z"))).toEqual([]);
    // The second ok is for an earlier version, which can have closed another with the first.
    const ok = "-" + plus(2);
    expect(await send(4)).toEqual({ heard: ["+" + plus(2), ok, ok], good: true });
  });

  // The old record is gone, and an alert has its name for an ID.
  it.each<[string, Row, boolean]>([
    ["an alert's, no others left", alert(plus(60_000), { id: T, issue: "failed-save" }), false],
    ["an alert's", alert(plus(60_000), { id: T, issue: "failed-save" }), true],
    ["an alert's that says the same", alert(T, { id: T }), true],
    ["a recovery's", alert(plus(60_000), { id: plus(30_000) }), true],
    ["another shop's", alert(plus(60_000), { id: plus(40_000) }), true],
  ])("closes an alert once that took the name of a deleted record: %s", async (_, taker, more) => {
    const old = [
      ...[alert(), recovery(plus(30_000))],
      alert(plus(40_000), { source: "stock:test-midtown" }),
      alert(plus(300_000), { due: "2026-11-02" }),
    ];
    const at = [0, 30_000, 40_000, 300_000];
    save({ sent: [], legacyBasis: basis(old, at) });
    const bound = recovery(plus(360_000), {
      ...{ id: "r", closes: T },
      legacyBasis: basis(old, at, 0),
    });
    write(...(more ? [old[3]!] : []), taker, bound);
    const closed = await adds(() => heals("2026-11-01T12:12:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual([
      ...(more ? [plus(300_000)] : []),
      taker.id,
    ]);
    expect(closed.map(({ legacyBasis }) => legacyBasis)).toEqual([
      ...(more ? [basis(old, at, 3)] : []),
      undefined,
    ]);
    expect(await adds(() => heals("2026-11-01T12:17:00Z"))).toEqual([]);
    const { heard, good } = await send(6);
    expect(good).toBe(true);
    expect(heard.toSorted()).toEqual(
      [taker.id!, ...(more ? [plus(300_000)] : [])]
        .flatMap((id) => ["+" + id, "-" + id])
        .toSorted(),
    );
  });

  // The first record it adds can't take the basis along, so the next one does.
  it("keeps the basis with the next record when the first can't take it", async () => {
    const old = [alert(plus(30_000), { source: "stock:test-midtown" }), alert(plus(40_000))];
    const at = [30_000, 40_000];
    save({ sent: [], legacyBasis: basis(old, at) });
    write(
      old[0]!,
      ...[alert(plus(60_000), { id: plus(40_000) }), alert(plus(90_000), { id: "b" })],
    );
    const closed = await adds(() => heals("2026-11-01T12:12:00Z"));
    expect(closed.map(({ closes, legacyBasis }) => [closes, legacyBasis])).toEqual([
      [plus(40_000), undefined],
      ["b", basis(old, at)],
    ]);
    expect(await adds(() => heals("2026-11-01T12:17:00Z"))).toEqual([]);
  });

  it("closes the certain alerts before two bases differ, and covers their days", async () => {
    const late = [alert(), alert(plus(60_000), { due: "2026-11-02" }), alert(plus(120_000))];
    const at = [0, 60_000, 120_000];
    const other = [...late.slice(0, 2), alert(plus(120_000), { issue: "failed-save" })];
    const fails = (work: Promise<unknown>, line: number) =>
      expect(work).rejects.toThrow(`line ${line} of the stock alerts can't be told from other`);
    for (const [left, line, closes, binding] of [
      [late, 3, [T, plus(60_000)], 0],
      [late.slice(1), 2, [plus(60_000)], 1],
      // Every one that is left is certain.
      [late.slice(0, 2), 3, [T, plus(60_000)], 0],
    ] as const) {
      save({ sent: [], legacyBasis: basis(other, at) });
      const x = alert(plus(180_000), { id: "x", due: "2026-11-03", legacyBasis: basis(late, at) });
      write(...left, x);
      expect(await adds(() => fails(misses("2026-11-02T12:06:00Z"), line))).toEqual([]);
      const closed = await adds(() => fails(heals("2026-11-02T12:11:00Z"), line));
      expect(closed.map(({ closes }) => closes)).toEqual([...closes, "x"]);
      expect(closed[0]!.legacyBasis).toEqual(basis(late.slice(0, 2), at, binding));
      expect(closed.at(-1)).not.toHaveProperty("legacyBasis");
      expect(await adds(() => fails(heals("2026-11-02T12:16:00Z"), line))).toEqual([]);
      const { heard, good } = await send(8);
      expect(good).toBe(false);
      expect(heard).toEqual(["+", "-"].flatMap((sign) => closes.map((id) => sign + id)));
    }
  });

  it("binds a recovery by no more than two bases share, up to a record without an ID", async () => {
    const all = [alert(), alert(T, { id: "x" }), alert(plus(60_000), { due: "2026-11-02" })];
    const other = [...all.slice(0, 2), alert(plus(60_000), { due: "2026-11-03" })];
    const at = [0, 1, 60_000];
    save({ sent: [], legacyBasis: basis(other, at) });
    write(...all, alert(plus(120_000), { id: "y", legacyBasis: basis(all, at) }));
    const closed = await adds(() =>
      expect(heals("2026-11-02T12:06:00Z")).rejects.toThrow("line 3 of the stock alerts"),
    );
    expect(closed.map(({ closes, legacyBasis }) => [closes, legacyBasis])).toEqual([
      [T, basis([alert()], [0], 0)],
      ...[["x"], ["y"]].map(([id]) => [id, undefined]),
    ]);
    // It can be read back, and closes that alert.
    expect(
      await adds(() =>
        expect(heals("2026-11-02T12:11:00Z")).rejects.toThrow("line 3 of the stock alerts"),
      ),
    ).toEqual([]);
  });

  it("keeps the basis once when the first record it adds is one of several", async () => {
    write(alert(), alert(T, { id: "b" }), alert(T, { id: "c" }));
    const closed = await adds(() => heals("2026-11-01T12:06:00Z"));
    expect(closed.map(({ closes }) => closes)).toEqual([T, "b", "c"]);
    expect(closed.map(({ legacyBasis }) => legacyBasis)).toEqual([
      ...[basis([alert()], undefined, 0), undefined, undefined],
    ]);
  });

  it("closes no guess for a record that a basis contradicts, and still covers the day", async () => {
    write(alert(T, { issue: "failed-save" }));
    save({ sent: [], legacyBasis: basis([...pairs(1), alert()]) });
    const fails = (work: Promise<unknown>) => expect(work).rejects.toThrow("can't be told from");
    const [next] = await adds(() => fails(misses("2026-11-01T12:06:00Z")));
    expect(next).toMatchObject({ event: "alert", due: "2026-11-01" });
    expect(next).not.toHaveProperty("legacyBasis");
    expect(await adds(() => fails(misses("2026-11-01T12:11:00Z")))).toEqual([]);
    const closed = await adds(() => fails(heals("2026-11-01T12:16:00Z")));
    expect(closed.map(({ closes }) => closes)).toEqual([next!.id]);
    // With a file that is new altogether, the old progress says nothing.
    write(alert(T, { id: "n" }));
    expect(await adds(() => heals("2026-11-01T12:21:00Z"))).toMatchObject([{ closes: "n" }]);
  });
});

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
