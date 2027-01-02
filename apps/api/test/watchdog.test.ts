import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { format, inspect } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { loadShops } from "@/db/shops";
import {
  postWebhook,
  validateAlertUrl,
  waitAfterFailure,
  type WebhookNotice,
} from "@/lib/alert-webhook";
import {
  acquireWatchdogLockHandleForTest,
  drainWatchdogAlerts,
  openWatchdogAlert,
  readWatchdogAlerts,
  readWatchdogKnownTimers,
  readWatchdogRetiredTimers,
  reconcileWatchdogState,
  STATE_CORRUPT_ALERT_UID,
} from "@/lib/watchdog-state";
import { notifyUnitFailure, parseFailedUnitShow } from "@/tools/notify-unit-failure";
import {
  BACKUP_STAMP_PATH,
  CATALOG_IMPORT_SOURCES,
  CORE_EXPECTED_SERVICES,
  parseSystemctlUnits,
  queryPostgresFreshness,
  resolveBackupStampPath,
  runWatchdog,
  runWatchdogCli,
  type PostgresFreshness,
  type SystemdUnitInfo,
} from "@/tools/watchdog";
import { openTestDatabase, resetShops, type TestDatabase } from "./db";
import { testShops } from "./search-fixtures";

const SECRET = "wd9876secret";
const ALERT_URL = `https://receiver.example/hooks/${SECRET}/`;
const BASE_TIME = Date.parse("2026-11-01T16:00:00.000Z"); // 10:00 America/Chicago (daytime)

function watchOutput() {
  const printed: string[] = [];
  const outputs = { console: [] as Buffer[], stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = (part: ArrayBuffer | ArrayBufferView) =>
    Buffer.from(
      ArrayBuffer.isView(part)
        ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
        : new Uint8Array(part),
    );
  const whole = { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity };
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      printed.push(format(...parts));
      const texts = [format(...parts), ...parts.map((part) => inspect(part, whole))];
      outputs.console.push(Buffer.from(texts.join("\n") + "\n"));
      for (const part of parts) {
        if (part instanceof ArrayBuffer || ArrayBuffer.isView(part)) {
          outputs.console.push(bytes(part));
        }
      }
    });
  }
  for (const name of ["stdout", "stderr"] as const) {
    vi.spyOn(process[name], "write").mockImplementation(((
      part: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      printed.push(typeof part === "string" ? part : "bytes");
      const encoding = rest.find((one) => typeof one === "string") as BufferEncoding | undefined;
      outputs[name].push(typeof part === "string" ? Buffer.from(part, encoding) : bytes(part));
      const done = rest.find((one) => typeof one === "function");
      if (done) setImmediate(done as () => void);
      return true;
    }) as never);
  }
  return { printed, outputs };
}

function makeUnit(overrides: Partial<SystemdUnitInfo> & { id: string }): SystemdUnitInfo {
  return {
    loadState: "loaded",
    activeState: "active",
    subState: overrides.id.endsWith(".timer") ? "waiting" : "running",
    result: "success",
    execMainCode: "",
    execMainStatus: "0",
    execMainExitTimestamp: null,
    invocationId: "",
    lastTriggerAt: null,
    nextElapseAt: null,
    activeEnterAt: new Date(BASE_TIME - 48 * 3_600_000),
    unitFileState: "enabled",
    ...overrides,
  };
}

function healthyCoreServices(): SystemdUnitInfo[] {
  return CORE_EXPECTED_SERVICES.map((id) =>
    makeUnit({
      id,
      loadState: "loaded",
      activeState: "active",
      subState: "running",
      result: "success",
      execMainCode: "0",
      execMainStatus: "0",
    }),
  );
}

function healthyCoreTimers(now: Date, extraShopSlugs: readonly string[] = []): SystemdUnitInfo[] {
  return [
    makeUnit({
      id: "lcb-stock-alerts.timer",
      lastTriggerAt: new Date(now.getTime() - 45_000),
      activeEnterAt: new Date(now.getTime() - 48 * 3_600_000),
    }),
    makeUnit({
      id: "lcb-search-publish.timer",
      lastTriggerAt: new Date(now.getTime() - 6 * 3_600_000),
      activeEnterAt: new Date(now.getTime() - 48 * 3_600_000),
    }),
    makeUnit({
      id: "lcb-nightly-imports.timer",
      lastTriggerAt: new Date(now.getTime() - 6 * 3_600_000),
      activeEnterAt: new Date(now.getTime() - 48 * 3_600_000),
    }),
    ...extraShopSlugs.map((slug) =>
      makeUnit({
        id: `lcb-stock-check@${slug}.timer`,
        lastTriggerAt: new Date(now.getTime() - 3 * 60_000),
        activeEnterAt: new Date(now.getTime() - 48 * 3_600_000),
      }),
    ),
  ];
}

function emptyPostgres(): PostgresFreshness {
  return {
    revision: null,
    fullRevision: null,
    publishedRevision: null,
    oldestPendingAt: null,
    imports: [],
    stockShopSlugs: [],
  };
}

function validBackupStamp(completedAt: Date) {
  return JSON.stringify({
    completedAt: completedAt.toISOString(),
    backup: "backup_20261101T051500Z",
    bytes: 1_048_576,
    durationMs: 2500,
  });
}

function stockRecord(
  slug: string,
  event: "alert" | "recovery",
  checkedAt: string,
  extra: Record<string, unknown> = {},
) {
  return JSON.stringify({
    event,
    source: `stock:${slug}`,
    checkedAt,
    due: "2026-11-01",
    issue: event === "alert" ? "missed" : null,
    ...extra,
  });
}

let watchdogDir: string;
let stockDir: string;
let backupDir: string;
let printed: string[];
let outputs: ReturnType<typeof watchOutput>["outputs"];
let received: WebhookNotice[];
let requests: RequestInit[];
let answer: () => Response | Promise<Response>;

function sendMock(): typeof fetch {
  return async (_input, init) => {
    requests.push(init!);
    const response = await answer();
    if (response.ok) received.push(JSON.parse(init!.body as string) as WebhookNotice);
    return response;
  };
}

function findSecretLeaks(extraNeedles: readonly string[] = []): string[] {
  const needles = [SECRET, "receiver.example", ...extraNeedles];
  const places: [string, Buffer][] = Object.entries(outputs).map(([name, parts]) => [
    name,
    Buffer.concat(parts),
  ]);
  for (const dir of [watchdogDir, stockDir]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const fullPath = join(dir, name);
      try {
        places.push([fullPath, Buffer.concat([Buffer.from(name), readFileSync(fullPath)])]);
      } catch {
        // Ignore directories or temporarily unreadable fixtures.
      }
    }
  }
  return places
    .filter(([, content]) => needles.some((needle) => content.includes(needle)))
    .map(([place]) => place);
}

beforeEach(() => {
  watchdogDir = mkdtempSync(join(tmpdir(), "lcb-watchdog-state-"));
  stockDir = mkdtempSync(join(tmpdir(), "lcb-watchdog-stock-"));
  backupDir = mkdtempSync(join(tmpdir(), "lcb-watchdog-backup-"));
  received = [];
  requests = [];
  answer = () => new Response("Ok.");
  ({ printed, outputs } = watchOutput());
});

afterEach(() => {
  vi.restoreAllMocks();
  const leaked = findSecretLeaks();
  rmSync(watchdogDir, { recursive: true, force: true });
  rmSync(stockDir, { recursive: true, force: true });
  rmSync(backupDir, { recursive: true, force: true });
  expect(leaked).toEqual([]);
});

describe("alert-webhook", () => {
  it("validates alert receiver URLs strictly without quoting them", () => {
    expect(validateAlertUrl(ALERT_URL)).toBeUndefined();
    expect(validateAlertUrl("http://127.0.0.1:4321/hook")).toBeUndefined();
    expect(validateAlertUrl(`http://receiver.example/${SECRET}`)).toBe("is not an https address");
    expect(validateAlertUrl(`ftp://receiver.example/${SECRET}`)).toBe("is not an https address");
    expect(validateAlertUrl(SECRET)).toBe("is not an https address");
    expect(validateAlertUrl(`https://${SECRET}@receiver.example/hook`)).toBe(
      "has a username or password",
    );
    expect(validateAlertUrl(`https://:${SECRET}@receiver.example/hook`)).toBe(
      "has a username or password",
    );
    expect(validateAlertUrl(`http://user:${SECRET}@127.0.0.1:9000/hook`)).toBe(
      "has a username or password",
    );
  });

  it("matches the 30s/30s/90s/210s/270s exponential retry schedule", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((n) => waitAfterFailure(n) / 1000)).toEqual([
      30, 30, 90, 210, 270, 270, 270,
    ]);
  });

  it("redacts raw network errors and refuses redirects", async () => {
    const notice: WebhookNotice = {
      alert_uid: "ops:test",
      title: "Test alert",
      state: "alerting",
      message: "Test body.",
    };
    const failsWith =
      (code: unknown): typeof fetch =>
      async () => {
        throw new TypeError(`fetch ${ALERT_URL} failed`, {
          cause: Object.assign(new Error(`connect ${ALERT_URL}`), { code }),
        });
      };

    expect(await postWebhook(ALERT_URL, notice, failsWith("ECONNREFUSED"))).toBe("ECONNREFUSED");
    expect(await postWebhook(ALERT_URL, notice, failsWith("ENOTFOUND"))).toBe("ENOTFOUND");
    expect(await postWebhook(ALERT_URL, notice, failsWith(ALERT_URL))).toBe("request failed");
    expect(await postWebhook(ALERT_URL, notice, failsWith(`E_${SECRET}`))).toBe("request failed");
    expect(
      await postWebhook(ALERT_URL, notice, async () => {
        throw new DOMException(`timeout at ${ALERT_URL}`, "TimeoutError");
      }),
    ).toBe("no answer in 10 seconds");
    expect(
      await postWebhook(
        ALERT_URL,
        notice,
        async () => new Response(null, { status: 302, headers: { location: ALERT_URL } }),
      ),
    ).toBe("HTTP 302");
  });
});

describe("watchdog-state", () => {
  it("enforces >= 30s post-delivery gap between alerting and ok, prevents orphan ok, and prunes settled entries including expired inFlight leases", async () => {
    const t = (seconds: number) => new Date(BASE_TIME + seconds * 1000);

    // 1. Open at t=0; webhook takes 9s to finish (deliveredAt = t=9s).
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:test:one", title: "Service broke", message: "Exit status 1." },
      t(0),
    );
    let clockMs = t(0).getTime();
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      clock: () => new Date(clockMs),
      send: async (_input, init) => {
        clockMs = t(9).getTime();
        received.push(JSON.parse(init!.body as string) as WebhookNotice);
        return new Response("Ok.");
      },
    });
    expect(received).toHaveLength(1);
    expect(readWatchdogAlerts(watchdogDir)["ops:test:one"]?.deliveredAt).toBe(t(9).toISOString());

    // 2. Resolve at t=15s -> 30s gap is measured from deliveredAt (t=9s), so NOT sent at t=35s.
    await reconcileWatchdogState(
      watchdogDir,
      [{ managedPrefixes: ["ops:test:"], active: [] }],
      t(15),
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(35),
      send: sendMock(),
    });
    expect(received).toHaveLength(1);

    // 3. At t=39s (30s after deliveredAt t=9s) -> ok IS sent once.
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(39),
      send: sendMock(),
    });
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(90),
      send: sendMock(),
    });
    expect(received).toHaveLength(2);
    expect(received[1]).toEqual({
      alert_uid: "ops:test:one",
      title: "Cleared: Service broke",
      state: "ok",
      message: `Open from ${t(0).toISOString()} to ${t(15).toISOString()}.`,
    });

    // 4. Orphan ok + settlement-time pruning: definitely undelivered alert (ECONNREFUSED)
    // tried 8d ago resolves today -> no orphan ok sent, entry kept 7d from resolution!
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:test:undelivered", title: "Long outage", message: "Never delivered." },
      t(100),
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(100),
      send: async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
        });
      },
    });
    expect(readWatchdogAlerts(watchdogDir)["ops:test:undelivered"]?.uncertainAlerting).toBe(false);

    const day8 = new Date(t(100).getTime() + 8 * 24 * 3_600_000);
    await reconcileWatchdogState(
      watchdogDir,
      [{ managedPrefixes: ["ops:test:"], active: [] }],
      day8,
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: day8,
      send: sendMock(),
    });
    expect(received.map((n) => [n.alert_uid, n.state])).toEqual([
      ["ops:test:one", "alerting"],
      ["ops:test:one", "ok"],
    ]);
    expect(Object.keys(readWatchdogAlerts(watchdogDir))).toEqual(["ops:test:undelivered"]);

    // 5. Expired inFlight lease on a settled entry MUST be cleared and pruned cleanly (Finding 9)!
    const statePath = join(watchdogDir, "alerts.json");
    const state = JSON.parse(readFileSync(statePath, "utf8")) as {
      version: 1;
      rev: number;
      knownTimers: string[];
      retiredTimers: string[];
      alerts: Record<string, unknown>;
    };
    const nineDaysAgo = new Date(day8.getTime() - 9 * 24 * 3_600_000).toISOString();
    state.alerts["ops:test:expired-lease"] = {
      active: false,
      title: "Interrupted send",
      message: "Lease expired 9 days ago.",
      openedAt: nineDaysAgo,
      resolvedAt: nineDaysAgo,
      deliveredState: "ok",
      deliveredAt: nineDaysAgo,
      triedAt: nineDaysAgo,
      failures: 0,
      updatedRev: 1,
      inFlight: {
        token: "abandoned-token",
        target: "ok",
        claimedAt: nineDaysAgo,
        expiresAt: new Date(Date.parse(nineDaysAgo) + 30_000).toISOString(),
      },
    };
    writeFileSync(statePath, JSON.stringify(state));

    const day15 = new Date(day8.getTime() + 7 * 24 * 3_600_000 + 60_000);
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: day15,
      send: sendMock(),
    });
    expect(readWatchdogAlerts(watchdogDir)).toEqual({});
  });

  it("samples live clock inside every claim/commit step and enforces post-lock drain budget", async () => {
    // Finding 1 regression: slow DB check (+8s) + batch 1 (+5s) -> batch 2 claims & deliveredAt
    // MUST reflect live time (+13s), NEVER backdated to watchdog start time!
    let fakeNowMs = BASE_TIME;
    const clock = () => new Date(fakeNowMs);

    // Seed 9 due alerts (exceeding 8-way concurrency so alert 08 runs in batch 2).
    for (let i = 0; i < 9; i++) {
      await openWatchdogAlert(
        watchdogDir,
        {
          alert_uid: `ops:live-clock:${String(i).padStart(2, "0")}`,
          title: `Alert ${i}`,
          message: "Live clock test.",
        },
        clock(),
      );
    }

    const claimedDuringSend = new Map<string, { claimedAt: string; expiresAt: string }>();
    let batch1Done = false;

    const res = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      clock,
      expectedServices: [],
      listUnits: () => healthyCoreTimers(clock()),
      queryPostgres: async () => {
        // Simulate 8s spent querying Postgres BEFORE drain starts.
        fakeNowMs += 8_000;
        return emptyPostgres();
      },
      send: async (_input, init) => {
        const body = JSON.parse(init!.body as string) as WebhookNotice;
        const stored = readWatchdogAlerts(watchdogDir)[body.alert_uid]!;
        if (stored.inFlight) {
          claimedDuringSend.set(body.alert_uid, {
            claimedAt: stored.inFlight.claimedAt,
            expiresAt: stored.inFlight.expiresAt,
          });
        }
        if (!batch1Done && body.alert_uid === "ops:live-clock:00") {
          // Simulate 5s elapsed while batch 1 completes (total +13s from watchdog start).
          fakeNowMs += 5_000;
          batch1Done = true;
        }
        received.push(body);
        return new Response("Ok.");
      },
    });

    expect(res.drained.delivered).toBe(9);
    // Batch 1 alert 00 was claimed at +8s (after DB check) and delivered at +13s!
    expect(claimedDuringSend.get("ops:live-clock:00")?.claimedAt).toBe(
      new Date(BASE_TIME + 8_000).toISOString(),
    );
    expect(claimedDuringSend.get("ops:live-clock:00")?.expiresAt).toBe(
      new Date(BASE_TIME + 38_000).toISOString(),
    );
    expect(readWatchdogAlerts(watchdogDir)["ops:live-clock:00"]?.deliveredAt).toBe(
      new Date(BASE_TIME + 13_000).toISOString(),
    );
    // Batch 2 alert 08 was claimed at +13s (fresh 30s lease ending at +43s, NOT backdated to +0s or +8s)!
    expect(claimedDuringSend.get("ops:live-clock:08")?.claimedAt).toBe(
      new Date(BASE_TIME + 13_000).toISOString(),
    );
    expect(claimedDuringSend.get("ops:live-clock:08")?.expiresAt).toBe(
      new Date(BASE_TIME + 43_000).toISOString(),
    );

    // Post-lock deadline check: if lock wait consumes the entire drain budget, ZERO webhooks start!
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:post-lock-budget", title: "After lock wait", message: "Should wait." },
      clock(),
    );
    const holder = await acquireWatchdogLockHandleForTest(watchdogDir, 2_000);
    const releaseTimer = setTimeout(() => {
      void holder.release();
    }, 80);
    try {
      const postLock = await drainWatchdogAlerts({
        directory: watchdogDir,
        url: ALERT_URL,
        clock,
        budgetMs: 30,
        send: sendMock(),
      });
      expect(postLock.attempted).toBe(0);
      expect(postLock.budgetExhausted).toBe(true);
      expect(readWatchdogAlerts(watchdogDir)["ops:post-lock-budget"]?.inFlight).toBeNull();
    } finally {
      clearTimeout(releaseTimer);
      await holder.release();
    }

    // Post-claim pre-dispatch deadline check: deadline passes AFTER Phase 1 claims and persists
    // the item (simulating slow fsync/unlock), right before postWebhook is dispatched ->
    // ZERO postWebhook calls, claim cleanly released by token, and budgetExhausted === true!
    const perfSpy = vi.spyOn(performance, "now");
    let perfCall = 0;
    perfSpy.mockImplementation(() => {
      perfCall++;
      if (perfCall === 1) return 1_000; // drainDeadline = 1_050
      if (perfCall === 2) return 1_010; // inside initial lock: < 1_050, so claim succeeds
      return 1_060; // pre-dispatch check after fsync/unlock: >= 1_050
    });
    const reqsBefore = requests.length;
    try {
      const preDispatch = await drainWatchdogAlerts({
        directory: watchdogDir,
        url: ALERT_URL,
        clock,
        budgetMs: 50,
        send: sendMock(),
      });
      expect(requests.length).toBe(reqsBefore);
      expect(preDispatch.attempted).toBe(0);
      expect(preDispatch.budgetExhausted).toBe(true);
      expect(readWatchdogAlerts(watchdogDir)["ops:post-lock-budget"]?.inFlight).toBeNull();
    } finally {
      perfSpy.mockRestore();
    }
  });

  it("backs off on receiver errors and delivers once the receiver recovers", async () => {
    const t = (minutes: number) => new Date(BASE_TIME + minutes * 60_000);
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:unit-failed:lcb-api.service", title: "Failed", message: "Exit 1." },
      t(0),
    );
    answer = () => new Response(null, { status: 500 });
    const tries: number[] = [];
    for (let minute = 0; minute <= 18; minute++) {
      const before = requests.length;
      const result = await drainWatchdogAlerts({
        directory: watchdogDir,
        url: ALERT_URL,
        now: t(minute),
        send: sendMock(),
      });
      expect(result.validUrl).toBe(true);
      if (requests.length > before) tries.push(minute);
    }
    expect(tries).toEqual([0, 1, 3, 7, 12, 17]);
    expect(received).toEqual([]);
    expect(printed.at(-1)).toContain("not delivered, HTTP 500. Failed tries: 6.");

    answer = () => new Response("Ok.");
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(22),
      send: sendMock(),
    });
    expect(received.map((n) => [n.alert_uid, n.state])).toEqual([
      ["ops:unit-failed:lcb-api.service", "alerting"],
    ]);
  });

  it("blocks duplicate concurrent sends even with older clock skew and rejects stale-token commits", async () => {
    const t0 = new Date(BASE_TIME);
    const t1 = new Date(BASE_TIME + 1_000);
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:unit-failed:lcb-foo.service", title: "Foo failed", message: "Exit 1." },
      t1,
    );

    let releaseFirst!: () => void;
    const firstInFlight = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstStarted!: () => void;
    const waitFirstStarted = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });

    const firstDrain = drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t1,
      send: async (_input, init) => {
        firstStarted();
        await firstInFlight;
        received.push(JSON.parse(init!.body as string) as WebhookNotice);
        return new Response("Ok.");
      },
    });
    await waitFirstStarted;

    const concurrentDrain = await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t0,
      send: sendMock(),
    });
    expect(concurrentDrain.attempted).toBe(0);

    releaseFirst();
    const firstResult = await firstDrain;
    expect(firstResult.delivered).toBe(1);
    expect(received).toHaveLength(1);

    // Stale-token commit rejection after 30s lease expiry.
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:unit-failed:lcb-bar.service", title: "Bar failed", message: "Exit 2." },
      new Date(BASE_TIME + 100_000),
    );
    let releaseStale!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStale = resolve;
    });
    let staleStarted!: () => void;
    const waitStaleStarted = new Promise<void>((resolve) => {
      staleStarted = resolve;
    });
    let staleClockMs = BASE_TIME + 100_000;

    const staleWorker = drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      clock: () => new Date(staleClockMs),
      send: async () => {
        staleStarted();
        await staleGate;
        staleClockMs = BASE_TIME + 136_000;
        return new Response(null, { status: 500 });
      },
    });
    await waitStaleStarted;

    const freshWorker = await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: new Date(BASE_TIME + 135_000),
      send: sendMock(),
    });
    expect(freshWorker.delivered).toBe(1);

    releaseStale();
    const staleResult = await staleWorker;
    expect(staleResult.attempted).toBe(0);
    expect(readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-bar.service"]).toMatchObject({
      deliveredState: "alerting",
      failures: 0,
      inFlight: null,
    });
  });

  it("commits deliveries incrementally and enforces the overall drain budget", async () => {
    const now = new Date(BASE_TIME);
    const total = 12;
    for (let i = 0; i < total; i++) {
      await openWatchdogAlert(
        watchdogDir,
        {
          alert_uid: `ops:unit-failed:lcb-worker-${String(i).padStart(2, "0")}.service`,
          title: `Worker ${i} failed`,
          message: "Exit status 1.",
        },
        now,
      );
    }

    const budgetMs = 40;
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    const ninthStarted = Promise.withResolvers<void>();
    const slow = Promise.withResolvers<void>();
    // Only the first send can finish. Its slot must be reused while the other seven wait.
    answer = async () => {
      if (requests.length === 9) ninthStarted.resolve();
      if (requests.length > 1) await slow.promise;
      return new Response("Ok.");
    };
    const drain = drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now,
      budgetMs,
      send: sendMock(),
    });

    let result;
    try {
      await Promise.race([ninthStarted.promise, drain]);
      expect(requests).toHaveLength(9);
      expect(received).toHaveLength(1);
      const first = readWatchdogAlerts(watchdogDir)[received[0]!.alert_uid];
      expect(first).toMatchObject({ deliveredState: "alerting", inFlight: null });
    } finally {
      // Expire the budget before the eight outstanding sends finish.
      clock.mockReturnValue(budgetMs);
      slow.resolve();
      result = await drain;
    }
    expect(requests).toHaveLength(9);
    expect(result).toMatchObject({ budgetExhausted: true, attempted: 9, delivered: 9 });
    const stored = readWatchdogAlerts(watchdogDir);
    expect(Object.values(stored).every((entry) => entry.inFlight === null)).toBe(true);
  });

  it("releases kernel flock immediately when the helper PID is SIGKILLed even while stdin stays open", async () => {
    // Finding 8 regression: exercises our real acquireKernelLock() helper with NO subshell.
    const holder = await acquireWatchdogLockHandleForTest(watchdogDir, 2_000);
    expect(holder.pid).toBeDefined();

    try {
      await expect(
        openWatchdogAlert(
          watchdogDir,
          { alert_uid: "ops:flock-contended", title: "Blocked", message: "Should time out." },
          new Date(BASE_TIME),
          { maxWaitMs: 120 },
        ),
      ).rejects.toThrow("Timed out waiting for watchdog state lock");

      // SIGKILL the lock-holder PID WITHOUT closing its stdin pipe -> MUST release lock immediately!
      await holder.killWithoutClosingStdin();

      const t0 = performance.now();
      await openWatchdogAlert(
        watchdogDir,
        {
          alert_uid: "ops:flock-recovered",
          title: "Recovered",
          message: "Acquired after SIGKILL.",
        },
        new Date(BASE_TIME),
        { maxWaitMs: 1_000 },
      );
      expect(performance.now() - t0).toBeLessThan(500);
      expect(Object.keys(readWatchdogAlerts(watchdogDir))).toEqual(["ops:flock-recovered"]);
    } finally {
      await holder.release();
    }

    // Parallel contention serializes with zero lost updates.
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        openWatchdogAlert(
          watchdogDir,
          { alert_uid: `ops:parallel:${i}`, title: `P${i}`, message: "Parallel write." },
          new Date(BASE_TIME),
        ),
      ),
    );
    expect(Object.keys(readWatchdogAlerts(watchdogDir))).toHaveLength(7);
  });

  it("keeps original corrupt alerts.json intact if repair replaceFile fails, then repairs cleanly once possible, while never clobbering on EACCES", async () => {
    const t0 = new Date(BASE_TIME);
    const alertsPath = join(watchdogDir, "alerts.json");
    const nextPath = join(watchdogDir, "alerts.json.next");

    // 1. Transient filesystem permission error (EACCES) must fail loudly without overwriting alerts.json!
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:keep-me", title: "Keep me", message: "Must survive EACCES." },
      t0,
    );
    const beforeContent = readFileSync(alertsPath, "utf8");
    if (process.getuid && process.getuid() !== 0) {
      chmodSync(alertsPath, 0o000);
      try {
        await expect(
          runWatchdog({
            watchdogDirectory: watchdogDir,
            stockDirectory: stockDir,
            backupStampPath: join(backupDir, "last-success.json"),
            url: ALERT_URL,
            now: t0,
            expectedServices: [],
            send: sendMock(),
            queryPostgres: async () => emptyPostgres(),
            listUnits: () => healthyCoreTimers(t0),
          }),
        ).rejects.toThrow();
      } finally {
        chmodSync(alertsPath, 0o600);
      }
      expect(readFileSync(alertsPath, "utf8")).toBe(beforeContent);
    }

    // 2. Finding 6 regression: if replaceFile fails (simulated by alerts.json.next being a directory,
    // just like ENOSPC/crash), original corrupt alerts.json MUST stay on disk so corruption is not lost!
    const corruptPayload = "{truncated CORRUPT_STATE_CANARY";
    writeFileSync(alertsPath, corruptPayload);
    mkdirSync(nextPath);
    try {
      await expect(
        runWatchdog({
          watchdogDirectory: watchdogDir,
          stockDirectory: stockDir,
          backupStampPath: join(backupDir, "last-success.json"),
          url: ALERT_URL,
          now: t0,
          expectedServices: [],
          send: sendMock(),
          queryPostgres: async () => emptyPostgres(),
          listUnits: () => healthyCoreTimers(t0),
        }),
      ).rejects.toThrow();
      expect(existsSync(alertsPath)).toBe(true);
      expect(readFileSync(alertsPath, "utf8")).toBe(corruptPayload);
    } finally {
      rmSync(nextPath, { recursive: true, force: true });
    }

    // 3. Once replaceFile can succeed, corrupt file is backed up, repaired atomically, and alerts!
    const first = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t0),
    });
    expect(first.validUrl).toBe(true);
    const backups = readdirSync(watchdogDir).filter((name) =>
      name.startsWith("alerts.json.corrupt."),
    );
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(readWatchdogAlerts(watchdogDir)[STATE_CORRUPT_ALERT_UID]).toMatchObject({
      active: true,
      deliveredState: "alerting",
    });
    expect(received.map((n) => [n.alert_uid, n.state])).toEqual([
      [STATE_CORRUPT_ALERT_UID, "alerting"],
    ]);
    expect(received[0]!.message).not.toContain("CORRUPT_STATE_CANARY");

    // Next clean pass >= 30s later auto-resolves ops:watchdog-state-corrupt.
    const t1 = new Date(BASE_TIME + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t1),
    });
    expect(received.map((n) => [n.alert_uid, n.state])).toEqual([
      [STATE_CORRUPT_ALERT_UID, "alerting"],
      [STATE_CORRUPT_ALERT_UID, "ok"],
    ]);
  });

  it("never leaks invalid LCB_ALERT_URL and stays silent after first unset warning", async () => {
    const now = new Date(BASE_TIME);
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:test:url", title: "Test", message: "Body." },
      now,
    );

    const unset1 = await drainWatchdogAlerts({
      directory: watchdogDir,
      url: "",
      now,
      send: sendMock(),
    });
    const unset2 = await drainWatchdogAlerts({
      directory: watchdogDir,
      url: undefined,
      now,
      send: sendMock(),
    });
    expect(unset1.validUrl).toBe(true);
    expect(unset2.validUrl).toBe(true);
    expect(printed).toEqual([
      "LCB_ALERT_URL is not set. Watchdog alerts are staying on this server.",
    ]);

    for (const bad of [
      `http://receiver.example/${SECRET}`,
      `https://${SECRET}@receiver.example/hook`,
      SECRET,
    ]) {
      const res = await drainWatchdogAlerts({
        directory: watchdogDir,
        url: bad,
        now,
        send: sendMock(),
      });
      expect(res.validUrl).toBe(false);
      expect(requests).toEqual([]);
    }
  });
});

describe("notify-unit-failure", () => {
  it("validates unit names strictly", async () => {
    for (const bad of [
      "",
      undefined,
      "sshd.service",
      "../lcb-api.service",
      "lcb-api.socket",
      "lcb-foo;id.service",
    ]) {
      const ok = await notifyUnitFailure({
        unit: bad,
        directory: watchdogDir,
        url: ALERT_URL,
        now: new Date(BASE_TIME),
        send: sendMock(),
        inspectUnit: () => undefined,
      });
      expect(ok).toBe(false);
    }
    expect(received).toEqual([]);
  });

  it("parses systemd Key=Value and positional --value output accurately", () => {
    const kv = [
      "LoadState=loaded",
      "ActiveState=failed",
      "SubState=failed",
      "InvocationID=03952abf79ec4f98afd15b9a4f2bad7b",
      "Result=exit-code",
      "ExecMainExitTimestamp=@1793548800",
      "ExecMainCode=1",
      "ExecMainStatus=1",
      "",
    ].join("\n");
    expect(parseFailedUnitShow(kv)).toEqual({
      loadState: "loaded",
      activeState: "failed",
      subState: "failed",
      result: "exit-code",
      execMainCode: "1",
      execMainStatus: "1",
      execMainExitTimestamp: new Date(1793548800 * 1000).toISOString(),
      invocationId: "03952abf79ec4f98afd15b9a4f2bad7b",
    });

    const positional = ["failed", "failed", "exit-code", "@1793548800", "2", ""].join("\n");
    expect(parseFailedUnitShow(positional)).toEqual({
      loadState: "",
      activeState: "failed",
      subState: "failed",
      result: "exit-code",
      execMainCode: "",
      execMainStatus: "2",
      execMainExitTimestamp: new Date(1793548800 * 1000).toISOString(),
      invocationId: "",
    });
  });

  it("is never resolved by an overlapping stale watchdog snapshot, preserves unconfirmed states, and lets lcb-watchdog.service clear itself cleanly", async () => {
    const t0 = new Date(BASE_TIME);
    const t1 = new Date(BASE_TIME + 1_000);

    // 1. Overlapping race: watchdog observes systemd healthy at t0 while Postgres is slow;
    // notifyUnitFailure fires at t1 -> watchdog MUST NOT resolve the new incident!
    let releaseSlowPg!: () => void;
    const slowPgGate = new Promise<void>((resolve) => {
      releaseSlowPg = resolve;
    });
    let systemdChecked!: () => void;
    const waitSystemdChecked = new Promise<void>((resolve) => {
      systemdChecked = resolve;
    });

    const overlappingWatchdog = runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      listUnits: () => {
        systemdChecked();
        return [
          ...healthyCoreTimers(t0),
          makeUnit({
            id: "lcb-stock-check@test-downtown.service",
            activeState: "inactive",
            subState: "dead",
            result: "success",
          }),
        ];
      },
      queryPostgres: async () => {
        await slowPgGate;
        return emptyPostgres();
      },
    });

    await waitSystemdChecked;
    await notifyUnitFailure({
      unit: "lcb-stock-check@test-downtown.service",
      directory: watchdogDir,
      url: ALERT_URL,
      now: t1,
      send: sendMock(),
      inspectUnit: () => ({
        activeState: "failed",
        subState: "failed",
        result: "exit-code",
        execMainStatus: "1",
        execMainExitTimestamp: t1.toISOString(),
      }),
    });

    releaseSlowPg();
    await overlappingWatchdog;

    expect(received.map((n) => [n.alert_uid, n.state])).toEqual([
      ["ops:unit-failed:lcb-stock-check@test-downtown.service", "alerting"],
    ]);
    expect(
      readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-stock-check@test-downtown.service"],
    ).toMatchObject({ active: true, resolvedAt: null, deliveredState: "alerting" });

    // 2. Finding 4 regression: omitted unit OR non-companion not-found/inactive/empty-result unit
    // MUST preserve its open ops:unit-failed:* incident!
    await openWatchdogAlert(
      watchdogDir,
      {
        alert_uid: "ops:unit-failed:lcb-custom.service",
        title: "Custom failed",
        message: "Exit 1.",
      },
      t1,
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t1,
      send: sendMock(),
    });

    const t2 = new Date(BASE_TIME + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t2),
        // test-downtown is activating (transitional) -> preserve!
        makeUnit({
          id: "lcb-stock-check@test-downtown.service",
          activeState: "activating",
          subState: "start",
          result: "success",
        }),
        // lcb-custom.service returned LoadState=not-found, inactive, empty result -> preserve!
        makeUnit({
          id: "lcb-custom.service",
          loadState: "not-found",
          activeState: "inactive",
          subState: "dead",
          result: "",
        }),
      ],
    });
    expect(
      readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-stock-check@test-downtown.service"]
        ?.active,
    ).toBe(true);
    expect(readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-custom.service"]?.active).toBe(
      true,
    );

    // Completely omitting lcb-custom.service from systemctl output ALSO preserves it!
    const t2b = new Date(BASE_TIME + 90_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2b,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t2b),
    });
    expect(readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-custom.service"]?.active).toBe(
      true,
    );

    // 2b. Loaded inactive oneshots MUST have affirmative post-failure recovery evidence:
    // empty Result="", null execMainExitTimestamp, or pre-failure execMainExitTimestamp (< openedAt)
    // MUST ALL preserve the open ops:unit-failed:* incident!
    const preFailureExit = new Date(t1.getTime() - 10_000);
    const t2c = new Date(BASE_TIME + 100_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2c,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t2c),
        makeUnit({
          id: "lcb-stock-check@test-downtown.service",
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "",
          execMainExitTimestamp: t2c,
        }),
        makeUnit({
          id: "lcb-custom.service",
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainExitTimestamp: null,
        }),
      ],
    });
    expect(
      readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-stock-check@test-downtown.service"]
        ?.active,
    ).toBe(true);
    expect(readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-custom.service"]?.active).toBe(
      true,
    );

    const t2d = new Date(BASE_TIME + 110_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2d,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t2d),
        makeUnit({
          id: "lcb-stock-check@test-downtown.service",
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainExitTimestamp: preFailureExit,
        }),
        makeUnit({
          id: "lcb-custom.service",
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainExitTimestamp: preFailureExit,
        }),
      ],
    });
    expect(
      readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-stock-check@test-downtown.service"]
        ?.active,
    ).toBe(true);
    expect(readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-custom.service"]?.active).toBe(
      true,
    );

    // 3. Finding 3 regression: lcb-watchdog.service itself is activating/start while watchdog.mjs runs;
    // a prior ops:unit-failed:lcb-watchdog.service MUST resolve on a healthy pass!
    await notifyUnitFailure({
      unit: "lcb-watchdog.service",
      directory: watchdogDir,
      url: ALERT_URL,
      now: t2d,
      send: sendMock(),
      inspectUnit: () => ({
        activeState: "failed",
        subState: "failed",
        result: "exit-code",
        execMainStatus: "1",
        execMainExitTimestamp: t2d.toISOString(),
      }),
    });
    expect(readWatchdogAlerts(watchdogDir)["ops:unit-failed:lcb-watchdog.service"]?.active).toBe(
      true,
    );

    const t3 = new Date(BASE_TIME + 160_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t3,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t3),
        makeUnit({
          id: "lcb-watchdog.service",
          loadState: "loaded",
          activeState: "activating",
          subState: "start",
          result: "success",
        }),
        // Post-failure execMainExitTimestamp >= openedAt with Result="success" -> resolves!
        makeUnit({
          id: "lcb-stock-check@test-downtown.service",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainExitTimestamp: t3,
        }),
        // Active running service -> resolves without requiring an exit timestamp!
        makeUnit({
          id: "lcb-custom.service",
          activeState: "active",
          subState: "running",
          result: "success",
          execMainExitTimestamp: null,
        }),
      ],
    });
    expect(
      received
        .filter((n) => n.alert_uid === "ops:unit-failed:lcb-watchdog.service")
        .map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
    expect(
      received
        .filter((n) => n.alert_uid === "ops:unit-failed:lcb-stock-check@test-downtown.service")
        .map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
    expect(
      received
        .filter((n) => n.alert_uid === "ops:unit-failed:lcb-custom.service")
        .map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });

  it("prevents a delayed stale watchdog pass from reopening an incident that a newer pass already resolved", async () => {
    // Reversed-completion-order regression: Pass A observes failure at rev 0 and stalls;
    // Pass B opens (rev 1) and Pass C resolves (rev 2); Pass A finishes late and MUST NOT reopen!
    const t0 = new Date(BASE_TIME);
    const t1 = new Date(BASE_TIME + 60_000);
    const unit = "lcb-search-publish.service";
    const uid = `ops:unit-failed:${unit}`;

    let releasePassA!: () => void;
    const passAGate = new Promise<void>((resolve) => {
      releasePassA = resolve;
    });
    let passAObserved!: () => void;
    const waitPassAObserved = new Promise<void>((resolve) => {
      passAObserved = resolve;
    });

    const passA = runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      listUnits: () => {
        passAObserved();
        return [
          ...healthyCoreTimers(t0),
          makeUnit({
            id: unit,
            activeState: "failed",
            subState: "failed",
            result: "exit-code",
            execMainStatus: "1",
          }),
        ];
      },
      queryPostgres: async () => {
        await passAGate;
        return emptyPostgres();
      },
    });
    await waitPassAObserved;

    // Pass B opens and delivers alerting at rev 1.
    await notifyUnitFailure({
      unit,
      directory: watchdogDir,
      url: ALERT_URL,
      now: t0,
      send: sendMock(),
      inspectUnit: () => ({
        activeState: "failed",
        subState: "failed",
        result: "exit-code",
        execMainStatus: "1",
        execMainExitTimestamp: t0.toISOString(),
      }),
    });

    // Pass C observes post-failure recovery and resolves at rev 2.
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t1),
        makeUnit({
          id: unit,
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainExitTimestamp: t1,
        }),
      ],
    });
    expect(readWatchdogAlerts(watchdogDir)[uid]).toMatchObject({
      active: false,
      deliveredState: "ok",
    });

    // Now delayed Pass A finishes with observedBeforeRev === 0 -> MUST NOT reopen!
    releasePassA();
    await passA;
    expect(readWatchdogAlerts(watchdogDir)[uid]).toMatchObject({
      active: false,
      deliveredState: "ok",
    });
    expect(received.filter((n) => n.alert_uid === uid).map((n) => n.state)).toEqual([
      "alerting",
      "ok",
    ]);
  });
});

describe("watchdog checks", () => {
  it("parses batched systemctl show output and deduplicates repeated units", () => {
    const raw = [
      "Id=lcb-stock-alerts.timer",
      "LoadState=loaded",
      "ActiveState=active",
      "SubState=waiting",
      "UnitFileState=enabled",
      "ActiveEnterTimestamp=@1793400000",
      "LastTriggerUSec=@1793548700",
      "Result=success",
      "",
      "Id=lcb-stock-alerts.timer",
      "LoadState=loaded",
      "ActiveState=active",
      "SubState=waiting",
      "",
      "Id=lcb-search-publish.service",
      "LoadState=loaded",
      "ActiveState=failed",
      "SubState=failed",
      "InvocationID=a0cd81dd64c54e00b81126279a300cad",
      "Result=exit-code",
      "ExecMainCode=1",
      "ExecMainStatus=1",
      "ExecMainExitTimestamp=@1793548750",
      "",
    ].join("\n");
    const parsed = parseSystemctlUnits(raw);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      id: "lcb-stock-alerts.timer",
      activeState: "active",
      lastTriggerAt: new Date(1793548700 * 1000),
    });
    expect(parsed[1]).toMatchObject({
      id: "lcb-search-publish.service",
      activeState: "failed",
      execMainCode: "1",
      execMainStatus: "1",
      invocationId: "a0cd81dd64c54e00b81126279a300cad",
    });
  });

  it("keeps disabled/unloaded shop timers alerting, persists --retire-timer across DB+stock re-discovery and overlapping passes, and resumes on --restore-timer", async () => {
    // Finding 1 + Finding 2 regression!
    const t0 = new Date(BASE_TIME);
    const slug = "downtown";
    const shopTimer = `lcb-stock-check@${slug}.timer`;

    // Seed BOTH a stock file AND Postgres stockShopSlugs for downtown!
    writeFileSync(join(stockDir, `${slug}.jsonl`), "");
    const pgWithDowntown = (): PostgresFreshness => ({
      ...emptyPostgres(),
      stockShopSlugs: [slug],
    });

    // Tick 1: shop timer active -> discovered and persisted in knownTimers.
    const first = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => pgWithDowntown(),
      listUnits: () => healthyCoreTimers(t0, [slug]),
    });
    expect(first.activeAlerts).toEqual([]);
    expect(readWatchdogKnownTimers(watchdogDir)).toContain(shopTimer);

    // Tick 2: timer disabled & unloaded -> opens ops:timer-stale:lcb-stock-check@downtown.timer!
    let requestedOnTick2: readonly string[] = [];
    const t1 = new Date(BASE_TIME + 60_000);
    const disabled = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => pgWithDowntown(),
      listUnits: (requested) => {
        requestedOnTick2 = requested;
        return healthyCoreTimers(t1);
      },
    });
    expect(requestedOnTick2).toContain(shopTimer);
    expect(disabled.activeAlerts.map((a) => a.alert_uid)).toEqual([`ops:timer-stale:${shopTimer}`]);

    // Tick 3 (overlapping race): start a slow watchdog pass, retire the timer mid-flight,
    // then let the stale watchdog finish -> MUST NOT resurrect the retired timer!
    let releaseStalePg!: () => void;
    const stalePgGate = new Promise<void>((resolve) => {
      releaseStalePg = resolve;
    });
    let staleSystemdDone!: () => void;
    const waitStaleSystemd = new Promise<void>((resolve) => {
      staleSystemdDone = resolve;
    });
    const t2 = new Date(BASE_TIME + 120_000);
    const overlapping = runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2,
      expectedServices: [],
      send: sendMock(),
      listUnits: () => {
        staleSystemdDone();
        return healthyCoreTimers(t2);
      },
      queryPostgres: async () => {
        await stalePgGate;
        return pgWithDowntown();
      },
    });
    await waitStaleSystemd;

    expect(
      await runWatchdogCli(["--retire-timer", "invalid-name"], { watchdogDirectory: watchdogDir }),
    ).toBe(false);
    expect(
      await runWatchdogCli(["--retire-timer", shopTimer], {
        watchdogDirectory: watchdogDir,
        clock: () => t2,
      }),
    ).toBe(true);
    releaseStalePg();
    await overlapping;

    expect(readWatchdogKnownTimers(watchdogDir)).not.toContain(shopTimer);
    expect(readWatchdogRetiredTimers(watchdogDir)).toEqual([shopTimer]);
    expect(readWatchdogAlerts(watchdogDir)[`ops:timer-stale:${shopTimer}`]?.active).toBe(false);

    // Tick 4: subsequent pass with the SAME Postgres shop + stock file MUST keep it retired (ZERO alerts)!
    const t3 = new Date(BASE_TIME + 180_000);
    const staysRetired = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t3,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => pgWithDowntown(),
      listUnits: () => healthyCoreTimers(t3),
    });
    expect(staysRetired.activeAlerts).toEqual([]);
    expect(readWatchdogRetiredTimers(watchdogDir)).toEqual([shopTimer]);
    expect(
      received.filter((n) => n.alert_uid === `ops:timer-stale:${shopTimer}`).map((n) => n.state),
    ).toEqual(["alerting", "ok"]);

    // Restore via --restore-timer -> monitoring immediately resumes and detects the missing timer!
    expect(
      await runWatchdogCli(["--restore-timer", "bad-timer"], { watchdogDirectory: watchdogDir }),
    ).toBe(false);
    expect(
      await runWatchdogCli(["--restore-timer", shopTimer], {
        watchdogDirectory: watchdogDir,
        clock: () => t3,
      }),
    ).toBe(true);
    expect(readWatchdogRetiredTimers(watchdogDir)).toEqual([]);

    const t4 = new Date(BASE_TIME + 240_000);
    const afterRestore = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t4,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => pgWithDowntown(),
      listUnits: () => healthyCoreTimers(t4),
    });
    expect(afterRestore.activeAlerts.map((a) => a.alert_uid)).toEqual([
      `ops:timer-stale:${shopTimer}`,
    ]);

    // Restore an absent timer with NO independent discovery source (not in Postgres, stockDir,
    // or systemd) -> restoreWatchdogTimer MUST re-add it to knownTimers so the very next pass
    // immediately alerts ops:timer-stale:<timer>!
    const absentImportTimer = "lcb-import@shop-absent.timer";
    expect(
      await runWatchdogCli(["--retire-timer", absentImportTimer], {
        watchdogDirectory: watchdogDir,
        clock: () => t4,
      }),
    ).toBe(true);
    expect(
      await runWatchdogCli(["--restore-timer", absentImportTimer], {
        watchdogDirectory: watchdogDir,
        clock: () => t4,
      }),
    ).toBe(true);
    expect(readWatchdogRetiredTimers(watchdogDir)).toEqual([]);
    expect(readWatchdogKnownTimers(watchdogDir)).toContain(absentImportTimer);

    const t5 = new Date(BASE_TIME + 300_000);
    const afterRestoreAbsent = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t5,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t5),
    });
    expect(afterRestoreAbsent.activeAlerts.map((a) => a.alert_uid).toSorted()).toEqual([
      `ops:timer-stale:${absentImportTimer}`,
      `ops:timer-stale:${shopTimer}`,
    ]);
  });

  it("alerts on masked or not-found expected services, and on stale timers without false-alerting fresh boots", async () => {
    const now = new Date(BASE_TIME);

    const freshBoot = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        makeUnit({
          id: "lcb-stock-alerts.timer",
          activeEnterAt: new Date(now.getTime() - 2 * 60_000),
          lastTriggerAt: null,
        }),
        makeUnit({
          id: "lcb-search-publish.timer",
          activeEnterAt: new Date(now.getTime() - 2 * 60_000),
          lastTriggerAt: null,
        }),
        makeUnit({
          id: "lcb-nightly-imports.timer",
          activeEnterAt: new Date(now.getTime() - 2 * 60_000),
          lastTriggerAt: null,
        }),
        makeUnit({
          id: "lcb-stock-check@downtown.timer",
          activeEnterAt: new Date(now.getTime() - 2 * 60_000),
          lastTriggerAt: null,
        }),
      ],
    });
    expect(freshBoot.activeAlerts).toEqual([]);
    expect(received).toEqual([]);

    const stale = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        makeUnit({
          id: "lcb-stock-alerts.timer",
          lastTriggerAt: new Date(now.getTime() - 8 * 60_000),
        }),
        makeUnit({
          id: "lcb-stock-alerts.service",
          loadState: "masked",
          activeState: "inactive",
          subState: "dead",
        }),
        makeUnit({
          id: "lcb-search-publish.timer",
          lastTriggerAt: new Date(now.getTime() - 28 * 3_600_000),
        }),
        makeUnit({
          id: "lcb-search-publish.service",
          loadState: "not-found",
          activeState: "inactive",
          subState: "dead",
        }),
        makeUnit({
          id: "lcb-nightly-imports.timer",
          activeState: "inactive",
          subState: "dead",
        }),
        makeUnit({
          id: "lcb-stock-check@downtown.timer",
          lastTriggerAt: new Date(now.getTime() - 20 * 60_000),
        }),
        makeUnit({
          id: "lcb-import@downtown.timer",
          activeState: "inactive",
          subState: "dead",
          unitFileState: "enabled",
        }),
      ],
    });
    expect(stale.activeAlerts.map((a) => a.alert_uid).toSorted()).toEqual([
      "ops:timer-stale:lcb-import@downtown.timer",
      "ops:timer-stale:lcb-nightly-imports.timer",
      "ops:timer-stale:lcb-search-publish.timer",
      "ops:timer-stale:lcb-stock-alerts.timer",
      "ops:timer-stale:lcb-stock-check@downtown.timer",
      "ops:unit-failed:lcb-search-publish.service",
      "ops:unit-failed:lcb-stock-alerts.service",
    ]);
    expect(received).toHaveLength(7);
  });

  it.each(["JSON", "UTF-8"])("reports damaged %s in a stock alert file", async (kind) => {
    const slug = "test-downtown";
    const jsonlPath = join(stockDir, `${slug}.jsonl`);
    const sentPath = join(stockDir, `${slug}.sent.json`);
    const canary = "CORRUPT_RAW_LINE_DO_NOT_QUOTE";

    const corruptContent = Buffer.from(
      [
        stockRecord(slug, "alert", "2026-11-01T12:01:00.000Z", { id: "a-1" }),
        kind === "JSON"
          ? `{broken ${canary}`
          : stockRecord(slug, "alert", "2026-11-01T12:03:00.000Z", { id: `x${canary}` }),
        stockRecord(slug, "recovery", "2026-11-01T12:06:00.000Z", { id: "r-1", closes: "a-1" }),
      ].join("\n") + "\n",
    );
    if (kind === "UTF-8") corruptContent[corruptContent.indexOf(canary) - 1] = 0xff;
    writeFileSync(jsonlPath, corruptContent);
    writeFileSync(
      sentPath,
      JSON.stringify({
        sent: ["a-1"],
        sentThrough: "2026-11-01T12:01:00.000Z",
        triedAt: null,
        failures: 0,
      }),
    );
    const beforeFiles = readdirSync(stockDir).toSorted();

    const t0 = new Date(BASE_TIME);
    const first = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t0, [slug]),
    });

    expect(readdirSync(stockDir).toSorted()).toEqual(beforeFiles);
    expect(readFileSync(jsonlPath)).toEqual(corruptContent);

    expect(first.activeAlerts.map((a) => a.alert_uid)).toContain(`ops:stock-file:${slug}`);
    const fileNotice = received.find((n) => n.alert_uid === `ops:stock-file:${slug}`);
    expect(fileNotice).toBeDefined();
    expect(fileNotice!.state).toBe("alerting");
    expect(fileNotice!.message).toContain("line 2 of the stock alerts is not a valid record");
    expect(fileNotice!.message).not.toContain(canary);
    expect(findSecretLeaks([canary])).toEqual([`${stockDir}/${slug}.jsonl`]);

    writeFileSync(
      jsonlPath,
      [
        stockRecord(slug, "alert", "2026-11-01T12:01:00.000Z", { id: "a-1" }),
        stockRecord(slug, "recovery", "2026-11-01T12:06:00.000Z", { id: "r-1", closes: "a-1" }),
      ].join("\n") + "\n",
    );
    writeFileSync(
      sentPath,
      JSON.stringify({
        sent: ["a-1", "r-1"],
        sentThrough: "2026-11-01T12:06:00.000Z",
        triedAt: "2026-11-01T12:07:00.000Z",
        failures: 0,
      }),
    );

    const t1 = new Date(BASE_TIME + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t1, [slug]),
    });

    expect(
      received.filter((n) => n.alert_uid === `ops:stock-file:${slug}`).map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });

  it("detects standalone corrupt .sent.json and preserves existing sender backlog alerts while .sent.json is unreadable", async () => {
    const slug = "test-midtown";
    const standalone = "orphan-shop";
    const jsonlPath = join(stockDir, `${slug}.jsonl`);
    const sentPath = join(stockDir, `${slug}.sent.json`);
    const standaloneSentPath = join(stockDir, `${standalone}.sent.json`);
    const t0 = new Date(BASE_TIME);

    writeFileSync(standaloneSentPath, "{CORRUPT_STANDALONE_SENT");
    writeFileSync(
      jsonlPath,
      stockRecord(slug, "alert", new Date(BASE_TIME - 20 * 60_000).toISOString(), { id: "old-1" }) +
        "\n",
    );

    const unsetRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: undefined,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t0, [slug, standalone]),
    });
    expect(unsetRes.activeAlerts.map((a) => a.alert_uid)).toEqual([`ops:stock-file:${standalone}`]);
    expect(unsetRes.activeAlerts[0]!.message).not.toContain("CORRUPT_STANDALONE_SENT");

    const backlogRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t0, [slug, standalone]),
    });
    expect(backlogRes.activeAlerts.map((a) => a.alert_uid).toSorted()).toEqual([
      `ops:stock-file:${standalone}`,
      `ops:stock-sender-backlog:${slug}`,
    ]);

    writeFileSync(sentPath, "{CORRUPT_PROGRESS_PAYLOAD");
    const t1 = new Date(BASE_TIME + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t1, [slug, standalone]),
    });
    const storedAfterCorrupt = readWatchdogAlerts(watchdogDir);
    expect(storedAfterCorrupt[`ops:stock-file:${slug}`]?.active).toBe(true);
    expect(storedAfterCorrupt[`ops:stock-sender-backlog:${slug}`]?.active).toBe(true);
    expect(received.filter((n) => n.alert_uid === `ops:stock-sender-backlog:${slug}`)).toHaveLength(
      1,
    );
    const msg = received.find((n) => n.alert_uid === `ops:stock-file:${slug}`)?.message ?? "";
    expect(msg).not.toContain("CORRUPT_PROGRESS_PAYLOAD");
    expect(msg).toContain("progress file is unreadable");

    writeFileSync(
      sentPath,
      JSON.stringify({
        sent: ["old-1"],
        sentThrough: new Date(BASE_TIME - 20 * 60_000).toISOString(),
        triedAt: t1.toISOString(),
        failures: 0,
      }),
    );
    rmSync(standaloneSentPath);
    const t2 = new Date(BASE_TIME + 120_000);
    const cleanRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => healthyCoreTimers(t2, [slug, standalone]),
    });
    expect(cleanRes.activeAlerts).toEqual([]);
    expect(
      received
        .filter((n) => n.alert_uid === `ops:stock-sender-backlog:${slug}`)
        .map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });

  it("enforces strict ISO-8601 + future-skew backup stamp validation, allows first in-progress backup, and preserves ops:backup-stale when systemd fails", async () => {
    const stampPath = join(backupDir, "last-success.json");
    const t0 = new Date(BASE_TIME);

    // 1. First backup currently running -> NO false alert.
    const firstInProgress = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: stampPath,
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t0),
        makeUnit({
          id: "lcb-backup.timer",
          activeEnterAt: new Date(t0.getTime() - 2 * 3_600_000),
          lastTriggerAt: new Date(t0.getTime() - 5 * 60_000),
        }),
        makeUnit({
          id: "lcb-backup.service",
          activeState: "activating",
          subState: "start",
        }),
      ],
    });
    expect(firstInProgress.activeAlerts).toEqual([]);

    // 2. Active backup timer > 26h with no stamp -> alerts ops:backup-stale.
    const missingWithActiveTimer = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: stampPath,
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t0),
        makeUnit({
          id: "lcb-backup.timer",
          activeEnterAt: new Date(t0.getTime() - 30 * 3_600_000),
          lastTriggerAt: new Date(t0.getTime() - 6 * 3_600_000),
        }),
      ],
    });
    expect(missingWithActiveTimer.activeAlerts.map((a) => a.alert_uid)).toEqual([
      "ops:backup-stale",
    ]);

    // 3. Systemd failure while stamp missing -> preserves ops:backup-stale.
    const t1 = new Date(BASE_TIME + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: stampPath,
      url: ALERT_URL,
      now: t1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => {
        throw new Error("dbus unavailable");
      },
    });
    expect(readWatchdogAlerts(watchdogDir)["ops:backup-stale"]?.active).toBe(true);
    expect(received.filter((n) => n.alert_uid === "ops:backup-stale")).toHaveLength(1);

    // 4. Finding 7 regression: rejects non-ISO dates ("March 1, 2099"), impossible dates,
    // far-future timestamps ("2099-03-01T00:00:00Z"), empty backup names, and 0-byte stamps!
    const t2 = new Date(BASE_TIME + 120_000);
    for (const invalidStamp of [
      JSON.stringify({ completedAt: "March 1, 2099", backup: "backup_ok", bytes: 1024 }),
      JSON.stringify({ completedAt: "2099-03-01T00:00:00Z", backup: "backup_ok", bytes: 1024 }),
      JSON.stringify({ completedAt: "2026-02-30T05:15:00Z", backup: "backup_ok", bytes: 1024 }),
      JSON.stringify({ completedAt: t2.toISOString(), backup: "", bytes: 1024 }),
      JSON.stringify({ completedAt: t2.toISOString(), backup: "backup_ok", bytes: 0 }),
      "{BAD_BACKUP_STAMP",
    ]) {
      writeFileSync(stampPath, invalidStamp);
      const res = await runWatchdog({
        watchdogDirectory: watchdogDir,
        stockDirectory: stockDir,
        backupStampPath: stampPath,
        url: ALERT_URL,
        now: t2,
        expectedServices: [],
        send: sendMock(),
        queryPostgres: async () => emptyPostgres(),
        listUnits: () => [
          ...healthyCoreTimers(t2),
          makeUnit({
            id: "lcb-backup.timer",
            activeEnterAt: new Date(t2.getTime() - 30 * 3_600_000),
            lastTriggerAt: new Date(t2.getTime() - 6 * 3_600_000),
          }),
        ],
      });
      expect(
        res.activeAlerts.map((a) => a.alert_uid),
        invalidStamp,
      ).toEqual(["ops:backup-stale"]);
      expect(res.activeAlerts[0]!.message).not.toContain("BAD_BACKUP_STAMP");
    }

    // 5. Valid timestamp slightly in the future (2m clock skew <= 5m) -> accepted & auto-resolves!
    const t3 = new Date(BASE_TIME + 180_000);
    writeFileSync(stampPath, validBackupStamp(new Date(t3.getTime() + 2 * 60_000)));
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: stampPath,
      url: ALERT_URL,
      now: t3,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t3),
        makeUnit({
          id: "lcb-backup.timer",
          activeEnterAt: new Date(t3.getTime() - 30 * 3_600_000),
          lastTriggerAt: new Date(t3.getTime() - 3_600_000),
        }),
      ],
    });
    expect(received.filter((n) => n.alert_uid === "ops:backup-stale").map((n) => n.state)).toEqual([
      "alerting",
      "ok",
    ]);
  });

  it("forcibly destroys the TCP socket of a hanging Postgres server on timeout and sanitizes DB error codes", async () => {
    // Finding 5 regression: real loopback hanging TCP server that never answers handshake!
    let clientClosedAtServer!: () => void;
    const serverSawClose = new Promise<boolean>((resolve) => {
      clientClosedAtServer = () => resolve(true);
    });
    const hangingServer = net.createServer((socket) => {
      socket.resume();
      socket.on("close", () => clientClosedAtServer());
    });
    await new Promise<void>((resolve) => hangingServer.listen(0, "127.0.0.1", resolve));
    const port = (hangingServer.address() as net.AddressInfo).port;

    try {
      const t0 = new Date(BASE_TIME);
      const started = performance.now();
      const res = await runWatchdog({
        watchdogDirectory: watchdogDir,
        stockDirectory: stockDir,
        backupStampPath: join(backupDir, "last-success.json"),
        url: ALERT_URL,
        now: t0,
        expectedServices: [],
        databaseUrl: `postgresql://lcb_monitor@127.0.0.1:${port}/localcardboard`,
        postgresTimeoutMs: 120,
        send: sendMock(),
        listUnits: () => healthyCoreTimers(t0),
      });
      expect(performance.now() - started).toBeLessThan(1_500);
      expect(res.activeAlerts.map((a) => a.alert_uid)).toEqual(["ops:watchdog-check:postgres"]);
      expect(res.activeAlerts[0]!.message).toBe("Database query failed (ETIMEDOUT).");

      // Server MUST observe the client socket closing promptly (no dangling TCP handle!).
      const closedPromptly = await Promise.race([
        serverSawClose,
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ]);
      expect(closedPromptly).toBe(true);
    } finally {
      await new Promise<void>((resolve) => hangingServer.close(() => resolve()));
    }

    // Arbitrary/canary error codes stripped; valid SQLSTATE codes allowed.
    const canaryCode = "CANARY_SECRET_DB_CODE";
    const t2 = new Date(BASE_TIME + 120_000);
    const canaryRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2,
      expectedServices: [],
      send: sendMock(),
      listUnits: () => healthyCoreTimers(t2),
      queryPostgres: async () => {
        throw Object.assign(new Error("boom"), { code: canaryCode });
      },
    });
    expect(
      canaryRes.activeAlerts.find((a) => a.alert_uid === "ops:watchdog-check:postgres")?.message,
    ).toBe("Database query failed.");
    expect(findSecretLeaks([canaryCode])).toEqual([]);

    const sqlstateRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2,
      expectedServices: [],
      send: sendMock(),
      listUnits: () => healthyCoreTimers(t2),
      queryPostgres: async () => {
        throw Object.assign(new Error("admin shutdown"), { code: "57P01" });
      },
    });
    expect(
      sqlstateRes.activeAlerts.find((a) => a.alert_uid === "ops:watchdog-check:postgres")?.message,
    ).toBe("Database query failed (57P01).");
  });
});

describe("watchdog Postgres freshness (real database)", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });

  afterAll(async () => {
    await database.close();
  });

  beforeEach(async () => {
    await resetShops(database);
    await database.rows(sql`DELETE FROM import_run`);
    await database.rows(sql`DELETE FROM search_publication`);
  });

  it("does not false-alert on an empty database", async () => {
    const now = new Date(BASE_TIME);
    const res = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(now),
    });
    expect(res.activeAlerts).toEqual([]);
  });

  it("executes queryPostgresFreshness strictly within lcb_monitor least-privilege grants", async () => {
    const [account] = await database.rows<{ rolsuper: boolean }>(
      sql`SELECT rolsuper FROM pg_roles WHERE rolname = current_user`,
    );
    if (!account?.rolsuper) return;

    const role = sql.identifier(`lcb_wd_monitor_${Date.now()}`);
    await database.rows(sql`CREATE ROLE ${role}`);
    try {
      await database.rows(sql`GRANT USAGE ON SCHEMA public TO ${role}`);
      await database.rows(
        sql`GRANT SELECT ON public.shop, public.stock_arrival, public.search_publication TO ${role}`,
      );
      await database.rows(
        sql`GRANT SELECT (id, source, status, started_at, finished_at, file_updated_at, search_revision, published_at) ON public.import_run TO ${role}`,
      );

      const result = await database.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE ${role}`);
        return queryPostgresFreshness(tx);
      });
      expect(result.imports).toEqual([]);
      expect(result.stockShopSlugs).toEqual([]);
    } finally {
      await database.rows(sql`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${role}`);
      await database.rows(sql`REVOKE ALL PRIVILEGES ON SCHEMA public FROM ${role}`);
      await database.rows(sql`DROP ROLE ${role}`);
    }
  });

  it("discovers required shop timers authoritatively from listed Postgres shops with stock routes or arrivals", async () => {
    const customShops = testShops.map((shop, index) => ({
      ...shop,
      listed: index !== 2,
      inventoryRoute: index === 0 ? ("scheduled_export" as const) : ("none" as const),
    }));
    await loadShops(database.db, customShops);
    const routedSlug = customShops[0]!.slug;
    const arrivedSlug = customShops[1]!.slug;
    const now = new Date(BASE_TIME);
    const arrivedIso = new Date(BASE_TIME - 3_600_000).toISOString();

    await database.rows(sql`
      INSERT INTO stock_arrival (shop_id, source, arrived_at, lines_digest)
      SELECT id, 'stock-file', ${arrivedIso}::timestamptz, 'digest-1'
      FROM shop WHERE slug = ${arrivedSlug}
    `);

    const res = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(now),
    });
    const expectedTimers = [
      `lcb-stock-check@${routedSlug}.timer`,
      `lcb-stock-check@${arrivedSlug}.timer`,
    ].toSorted();
    expect(res.activeAlerts.map((a) => a.alert_uid).toSorted()).toEqual(
      expectedTimers.map((timer) => `ops:timer-stale:${timer}`),
    );
    expect(readWatchdogKnownTimers(watchdogDir)).toEqual(expectedTimers);
  });

  it("alerts on stale search publication outside the quiet window or > 2h in the quiet window, and auto-resolves", async () => {
    const daytime = new Date("2026-11-01T16:00:00.000Z"); // 10:00 America/Chicago
    const quietTime = new Date("2026-11-01T10:00:00.000Z"); // 04:00 America/Chicago

    await database.rows(
      sql`INSERT INTO search_publication (id, revision, full_revision, published_revision)
          VALUES (1, 5, 5, 4)`,
    );

    const startedIso = new Date(quietTime.getTime() - 50 * 60_000).toISOString();
    const finishedIso = new Date(quietTime.getTime() - 45 * 60_000).toISOString();
    await database.rows(
      sql`INSERT INTO import_run (source, status, started_at, finished_at, search_revision, counts) VALUES
            ('scryfall', 'succeeded', ${startedIso}::timestamptz, ${finishedIso}::timestamptz, 5, '{}'::jsonb),
            ('mtgjson', 'succeeded', ${startedIso}::timestamptz, ${finishedIso}::timestamptz, NULL, '{}'::jsonb),
            ('scryfall-function-tags', 'succeeded', ${startedIso}::timestamptz, ${finishedIso}::timestamptz, NULL, '{}'::jsonb),
            ('scryfall-art-tags', 'succeeded', ${startedIso}::timestamptz, ${finishedIso}::timestamptz, NULL, '{}'::jsonb),
            ('scryfall-rulings', 'succeeded', ${startedIso}::timestamptz, ${finishedIso}::timestamptz, NULL, '{}'::jsonb),
            ('scryfall-set-symbols', 'succeeded', ${startedIso}::timestamptz, ${finishedIso}::timestamptz, NULL, '{}'::jsonb)`,
    );
    const quietOk = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: quietTime,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(quietTime),
    });
    expect(quietOk.activeAlerts).toEqual([]);

    const quietTooLong = new Date("2026-11-01T11:30:00.000Z"); // 05:30 America/Chicago (> 2h pending)
    const quietStale = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: quietTooLong,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(quietTooLong),
    });
    expect(quietStale.activeAlerts.map((a) => a.alert_uid)).toEqual(["ops:search-publish-stale"]);

    const dayStale = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: daytime,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(daytime),
    });
    expect(dayStale.activeAlerts.map((a) => a.alert_uid)).toEqual(["ops:search-publish-stale"]);

    await database.rows(sql`UPDATE search_publication SET published_revision = 5 WHERE id = 1`);
    const resolvedAt = new Date(daytime.getTime() + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: resolvedAt,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(resolvedAt),
    });
    expect(
      received.filter((n) => n.alert_uid === "ops:search-publish-stale").map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });

  it("alerts on failed or > 36h stale catalog imports and auto-resolves on recovery", async () => {
    const now = new Date(BASE_TIME);
    const fresh = new Date(now.getTime() - 12 * 3_600_000).toISOString();
    const stale = new Date(now.getTime() - 40 * 3_600_000).toISOString();
    const recentFail = new Date(now.getTime() - 10 * 60_000).toISOString();

    await database.rows(sql`
      INSERT INTO import_run (source, status, started_at, finished_at, counts) VALUES
        ('scryfall', 'succeeded', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('mtgjson', 'succeeded', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('mtgjson', 'failed', ${recentFail}::timestamptz, ${recentFail}::timestamptz, '{}'::jsonb),
        ('scryfall-function-tags', 'succeeded', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('scryfall-rulings', 'succeeded', ${stale}::timestamptz, ${stale}::timestamptz, '{}'::jsonb),
        ('scryfall-art-tags', 'unchanged', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('scryfall-set-symbols', 'unchanged', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb)
    `);
    expect(CATALOG_IMPORT_SOURCES).toHaveLength(6);

    const first = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(now),
    });
    expect(first.activeAlerts.map((a) => a.alert_uid).toSorted()).toEqual([
      "ops:import-stale:mtgjson",
      "ops:import-stale:scryfall-rulings",
    ]);

    const recoveredAt = new Date(now.getTime() + 60_000);
    const recIso = recoveredAt.toISOString();
    await database.rows(sql`
      INSERT INTO import_run (source, status, started_at, finished_at, counts) VALUES
        ('mtgjson', 'succeeded', ${recIso}::timestamptz, ${recIso}::timestamptz, '{}'::jsonb),
        ('scryfall-rulings', 'unchanged', ${recIso}::timestamptz, ${recIso}::timestamptz, '{}'::jsonb)
    `);

    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: recoveredAt,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(recoveredAt),
    });
    expect(
      received.filter((n) => n.alert_uid === "ops:import-stale:mtgjson").map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
    expect(
      received
        .filter((n) => n.alert_uid === "ops:import-stale:scryfall-rulings")
        .map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });

  it("alerts on individual missing catalog import lanes once initialized while keeping empty imports quiet (Thread 18)", async () => {
    const now = new Date(BASE_TIME);
    const fresh = new Date(now.getTime() - 6 * 3_600_000).toISOString();

    // Empty import_run stays quiet (empty-DB grace before initial catalog seed).
    const emptyRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(now),
    });
    expect(emptyRes.activeAlerts).toEqual([]);

    // Seed 5 of 6 catalog sources (omitting mtgjson) -> raises ops:import-stale:mtgjson!
    await database.rows(sql`
      INSERT INTO import_run (source, status, started_at, finished_at, counts) VALUES
        ('scryfall', 'succeeded', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('scryfall-function-tags', 'succeeded', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('scryfall-art-tags', 'unchanged', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('scryfall-rulings', 'succeeded', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb),
        ('scryfall-set-symbols', 'unchanged', ${fresh}::timestamptz, ${fresh}::timestamptz, '{}'::jsonb)
    `);

    const missingMtgjson = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(now),
    });
    expect(missingMtgjson.activeAlerts).toEqual([
      {
        alert_uid: "ops:import-stale:mtgjson",
        title: "Catalog import missing: mtgjson",
        message: "No mtgjson import run is recorded.",
      },
    ]);

    // Once mtgjson completes cleanly, the missing-lane alert resolves cleanly.
    const recoveredAt = new Date(now.getTime() + 60_000);
    const recIso = recoveredAt.toISOString();
    await database.rows(sql`
      INSERT INTO import_run (source, status, started_at, finished_at, counts)
      VALUES ('mtgjson', 'succeeded', ${recIso}::timestamptz, ${recIso}::timestamptz, '{}'::jsonb)
    `);
    const resolved = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: recoveredAt,
      expectedServices: [],
      send: sendMock(),
      db: database.db,
      listUnits: () => healthyCoreTimers(recoveredAt),
    });
    expect(resolved.activeAlerts).toEqual([]);
    expect(
      received.filter((n) => n.alert_uid === "ops:import-stale:mtgjson").map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });
});

describe("watchdog Round 1 reliability regressions", () => {
  it("resolves failed oneshot cleanly using failedAt when operator restarts during slow Postgres (Thread 2)", async () => {
    let fakeNowMs = BASE_TIME;
    const clock = () => new Date(fakeNowMs);
    const unitWithExit = "lcb-search-publish.service";
    const unitWithoutExit = "lcb-nightly-imports.service";

    // Pass 1: systemd observed at t=0; Postgres stalls 15s (reconciles at t=+15s).
    // Meanwhile operator restarts both oneshots cleanly at t=+3s (AFTER failedAt, BEFORE openedAt!).
    const failedExitAt = new Date(BASE_TIME - 5_000);
    const cleanRestartAt = new Date(BASE_TIME + 3_000);

    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      clock,
      expectedServices: [],
      send: sendMock(),
      listUnits: () => [
        ...healthyCoreTimers(clock()),
        makeUnit({
          id: unitWithExit,
          loadState: "loaded",
          activeState: "failed",
          subState: "failed",
          result: "exit-code",
          execMainCode: "1",
          execMainStatus: "1",
          execMainExitTimestamp: failedExitAt,
          invocationId: "inv-fail-1",
        }),
        makeUnit({
          id: unitWithoutExit,
          loadState: "loaded",
          activeState: "failed",
          subState: "failed",
          result: "start-limit-hit",
          execMainCode: "0",
          execMainStatus: "0",
          execMainExitTimestamp: null,
          invocationId: "inv-fail-2",
        }),
      ],
      queryPostgres: async () => {
        fakeNowMs += 15_000;
        return emptyPostgres();
      },
    });

    const opened = readWatchdogAlerts(watchdogDir);
    expect(opened[`ops:unit-failed:${unitWithExit}`]).toMatchObject({
      active: true,
      openedAt: new Date(BASE_TIME + 15_000).toISOString(),
      failedAt: failedExitAt.toISOString(),
      failedInvocationId: "inv-fail-1",
    });
    expect(opened[`ops:unit-failed:${unitWithoutExit}`]).toMatchObject({
      active: true,
      openedAt: new Date(BASE_TIME + 15_000).toISOString(),
      failedAt: new Date(BASE_TIME).toISOString(),
      failedInvocationId: "inv-fail-2",
    });

    // Pass 2 at t=+60s: both oneshots exited cleanly at t=+3s (< openedAt t=+15s, > failedAt!).
    fakeNowMs = BASE_TIME + 60_000;
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      clock,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(clock()),
        makeUnit({
          id: unitWithExit,
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainCode: "1",
          execMainStatus: "0",
          execMainExitTimestamp: cleanRestartAt,
          invocationId: "inv-ok-1",
        }),
        makeUnit({
          id: unitWithoutExit,
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainCode: "1",
          execMainStatus: "0",
          execMainExitTimestamp: cleanRestartAt,
          invocationId: "inv-ok-2",
        }),
      ],
    });

    expect(
      received.filter((n) => n.alert_uid === `ops:unit-failed:${unitWithExit}`).map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
    expect(
      received
        .filter((n) => n.alert_uid === `ops:unit-failed:${unitWithoutExit}`)
        .map((n) => n.state),
    ).toEqual(["alerting", "ok"]);

    // Same-second clean retry (exitMs === baselineMs): requires a DIFFERENT InvocationID!
    const sameSecUnit = "lcb-stock-check@same-sec.service";
    const tSame = new Date(BASE_TIME + 120_000);
    await openWatchdogAlert(
      watchdogDir,
      {
        alert_uid: `ops:unit-failed:${sameSecUnit}`,
        title: `Systemd unit failed: ${sameSecUnit}`,
        message: "Exit status 1.",
        failedAt: tSame.toISOString(),
        failedInvocationId: "inv-same-sec-fail",
      },
      tSame,
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: tSame,
      send: sendMock(),
    });

    // Same timestamp AND same invocationId -> MUST NOT clear!
    const tCheck1 = new Date(BASE_TIME + 160_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: tCheck1,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(tCheck1),
        makeUnit({
          id: sameSecUnit,
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainCode: "1",
          execMainStatus: "0",
          execMainExitTimestamp: tSame,
          invocationId: "inv-same-sec-fail",
        }),
      ],
    });
    expect(readWatchdogAlerts(watchdogDir)[`ops:unit-failed:${sameSecUnit}`]?.active).toBe(true);

    // Same timestamp WITH a NEW invocationId -> clears cleanly!
    const tCheck2 = new Date(BASE_TIME + 190_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: tCheck2,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(tCheck2),
        makeUnit({
          id: sameSecUnit,
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainCode: "1",
          execMainStatus: "0",
          execMainExitTimestamp: tSame,
          invocationId: "inv-same-sec-ok",
        }),
      ],
    });
    expect(readWatchdogAlerts(watchdogDir)[`ops:unit-failed:${sameSecUnit}`]?.active).toBe(false);
    expect(
      received.filter((n) => n.alert_uid === `ops:unit-failed:${sameSecUnit}`).map((n) => n.state),
    ).toEqual(["alerting", "ok"]);
  });

  it("refuses to clear inactive oneshot after systemctl reset-failed or killed/dumped exit codes (Thread 9)", async () => {
    const unit = "lcb-nightly-imports.service";
    const uid = `ops:unit-failed:${unit}`;
    const t0 = new Date(BASE_TIME);

    // Initial failure at t=0.
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t0),
        makeUnit({
          id: unit,
          loadState: "loaded",
          activeState: "failed",
          subState: "failed",
          result: "exit-code",
          execMainCode: "1",
          execMainStatus: "1",
          execMainExitTimestamp: t0,
          invocationId: "inv-1",
        }),
      ],
    });
    expect(readWatchdogAlerts(watchdogDir)[uid]?.active).toBe(true);

    // Operator retries (fails again at t+30s with status 2) and runs `systemctl reset-failed`:
    // systemd resets ActiveState=inactive, Result=success, while retaining nonzero ExecMainStatus
    // and newer ExecMainExitTimestamp. Also verify killed ("2"/"killed"), dumped ("3"/"dumped"),
    // and unexited ("0") ExecMainCode values MUST NOT clear even if ExecMainStatus="0"!
    const uncleanCases: Array<{ execMainCode: string; execMainStatus: string }> = [
      { execMainCode: "1", execMainStatus: "2" },
      { execMainCode: "exited", execMainStatus: "1" },
      { execMainCode: "2", execMainStatus: "15" },
      { execMainCode: "2", execMainStatus: "0" },
      { execMainCode: "killed", execMainStatus: "0" },
      { execMainCode: "3", execMainStatus: "0" },
      { execMainCode: "dumped", execMainStatus: "0" },
      { execMainCode: "0", execMainStatus: "0" },
    ];

    let step = 1;
    for (const bad of uncleanCases) {
      const checkTime = new Date(BASE_TIME + step * 60_000);
      const exitTime = new Date(checkTime.getTime() - 5_000);
      await runWatchdog({
        watchdogDirectory: watchdogDir,
        stockDirectory: stockDir,
        backupStampPath: join(backupDir, "last-success.json"),
        url: ALERT_URL,
        now: checkTime,
        expectedServices: [],
        send: sendMock(),
        queryPostgres: async () => emptyPostgres(),
        listUnits: () => [
          ...healthyCoreTimers(checkTime),
          makeUnit({
            id: unit,
            loadState: "loaded",
            activeState: "inactive",
            subState: "dead",
            result: "success",
            execMainCode: bad.execMainCode,
            execMainStatus: bad.execMainStatus,
            execMainExitTimestamp: exitTime,
            invocationId: `inv-bad-${step}`,
          }),
        ],
      });
      expect(readWatchdogAlerts(watchdogDir)[uid]?.active, JSON.stringify(bad)).toBe(true);
      step++;
    }
    expect(received.filter((n) => n.alert_uid === uid).map((n) => n.state)).toEqual(["alerting"]);

    // Genuine clean post-failure exit (ExecMainCode="1", ExecMainStatus="0", Result="success") clears!
    const cleanTime = new Date(BASE_TIME + (step + 1) * 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: cleanTime,
      expectedServices: [],
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(cleanTime),
        makeUnit({
          id: unit,
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainCode: "1",
          execMainStatus: "0",
          execMainExitTimestamp: new Date(cleanTime.getTime() - 1_000),
          invocationId: "inv-clean",
        }),
      ],
    });
    expect(readWatchdogAlerts(watchdogDir)[uid]?.active).toBe(false);
    expect(received.filter((n) => n.alert_uid === uid).map((n) => n.state)).toEqual([
      "alerting",
      "ok",
    ]);
  });

  it("suppresses late notifyUnitFailure once a retry already succeeded, while recording genuine failures with failedAt and failedInvocationId (Thread 14)", async () => {
    const unit = "lcb-stock-check@retry-shop.service";
    const t0 = new Date(BASE_TIME);

    // 1. Late queued notifyUnitFailure arrives AFTER a retry already exited cleanly -> suppressed!
    const okInactive = await notifyUnitFailure({
      unit,
      directory: watchdogDir,
      url: ALERT_URL,
      now: t0,
      send: sendMock(),
      inspectUnit: () => ({
        loadState: "loaded",
        activeState: "inactive",
        subState: "dead",
        result: "success",
        execMainCode: "1",
        execMainStatus: "0",
        execMainExitTimestamp: t0.toISOString(),
        invocationId: "inv-retry-ok",
      }),
    });
    expect(okInactive).toBe(true);
    expect(readWatchdogAlerts(watchdogDir)).toEqual({});
    expect(received).toEqual([]);

    // 2. Late queued notifyUnitFailure for a service that is already back active -> suppressed!
    const okActive = await notifyUnitFailure({
      unit: "lcb-player-api.service",
      directory: watchdogDir,
      url: ALERT_URL,
      now: t0,
      send: sendMock(),
      inspectUnit: () => ({
        loadState: "loaded",
        activeState: "active",
        subState: "running",
        result: "success",
        execMainCode: "0",
        execMainStatus: "0",
        execMainExitTimestamp: "",
        invocationId: "inv-active-ok",
      }),
    });
    expect(okActive).toBe(true);
    expect(readWatchdogAlerts(watchdogDir)).toEqual({});
    expect(received).toEqual([]);

    // 3. After systemctl reset-failed (Result=success but ExecMainStatus="1") -> NOT superseded; opens alert!
    const t1 = new Date(BASE_TIME + 10_000);
    const notSuperseded = await notifyUnitFailure({
      unit,
      directory: watchdogDir,
      url: ALERT_URL,
      now: t1,
      send: sendMock(),
      inspectUnit: () => ({
        loadState: "loaded",
        activeState: "inactive",
        subState: "dead",
        result: "success",
        execMainCode: "1",
        execMainStatus: "1",
        execMainExitTimestamp: new Date(BASE_TIME + 5_000).toISOString(),
        invocationId: "inv-reset-failed",
      }),
    });
    expect(notSuperseded).toBe(true);
    expect(readWatchdogAlerts(watchdogDir)[`ops:unit-failed:${unit}`]).toMatchObject({
      active: true,
      failedAt: new Date(BASE_TIME + 5_000).toISOString(),
      failedInvocationId: "inv-reset-failed",
      deliveredState: "alerting",
    });
    expect(received.map((n) => [n.alert_uid, n.state])).toEqual([
      [`ops:unit-failed:${unit}`, "alerting"],
    ]);
  });

  it("reconciles uncertain alerting sends (timeout, HTTP 5xx, expired inFlight) with ok while avoiding orphan ok on definite non-acceptance (Thread 3)", async () => {
    const t = (seconds: number) => new Date(BASE_TIME + seconds * 1000);

    // 1. Timeout during alerting send -> uncertainAlerting stays true, never pruned, sends ok after 30s!
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:uncertain:timeout", title: "Timeout alert", message: "Timed out." },
      t(0),
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(0),
      send: async () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    });
    expect(readWatchdogAlerts(watchdogDir)["ops:uncertain:timeout"]).toMatchObject({
      deliveredState: null,
      uncertainAlerting: true,
    });

    // Clear incident at t=5s -> NOT sent at t=25s (< 30s from triedAt t=0s), NOT pruned even after 8d!
    await reconcileWatchdogState(
      watchdogDir,
      [{ managedPrefixes: ["ops:uncertain:timeout"], active: [] }],
      t(5),
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(25),
      send: sendMock(),
    });
    expect(received).toEqual([]);

    // Even 8 days later if receiver is still unreachable (wait: reconcile at day 8 with no drain),
    // pruneSettled MUST NOT prune an entry with uncertainAlerting === true!
    const day8 = new Date(BASE_TIME + 8 * 24 * 3_600_000);
    await reconcileWatchdogState(watchdogDir, [], day8);
    expect(readWatchdogAlerts(watchdogDir)["ops:uncertain:timeout"]?.uncertainAlerting).toBe(true);

    // Drain at t=35s (>= 30s from triedAt t=0s) -> sends reconciling "ok" and clears uncertainAlerting!
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(35),
      send: sendMock(),
    });
    expect(received).toEqual([
      {
        alert_uid: "ops:uncertain:timeout",
        title: "Cleared: Timeout alert",
        state: "ok",
        message: `Open from ${t(0).toISOString()} to ${t(5).toISOString()}.`,
      },
    ]);
    expect(readWatchdogAlerts(watchdogDir)["ops:uncertain:timeout"]).toMatchObject({
      deliveredState: "ok",
      uncertainAlerting: false,
    });

    // 2. Crashed worker leaving an expired alerting inFlight lease -> issue clears -> sends ok!
    await openWatchdogAlert(
      watchdogDir,
      { alert_uid: "ops:uncertain:crashed", title: "Crashed send", message: "Worker died." },
      t(100),
    );
    const statePath = join(watchdogDir, "alerts.json");
    const rawState = JSON.parse(readFileSync(statePath, "utf8")) as {
      alerts: Record<string, Record<string, unknown>>;
    };
    rawState.alerts["ops:uncertain:crashed"] = {
      ...rawState.alerts["ops:uncertain:crashed"],
      uncertainAlerting: true,
      inFlight: {
        token: "dead-worker-token",
        target: "alerting",
        claimedAt: t(100).toISOString(),
        expiresAt: t(130).toISOString(),
      },
    };
    writeFileSync(statePath, JSON.stringify(rawState));

    await reconcileWatchdogState(
      watchdogDir,
      [{ managedPrefixes: ["ops:uncertain:crashed"], active: [] }],
      t(110),
    );
    // Still inside 30s lease at t=120s -> does not send yet.
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(120),
      send: sendMock(),
    });
    expect(received.filter((n) => n.alert_uid === "ops:uncertain:crashed")).toEqual([]);

    // After lease expires at t=135s -> reaps lease, preserves uncertainAlerting, sends reconciling ok!
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(135),
      send: sendMock(),
    });
    expect(
      received.filter((n) => n.alert_uid === "ops:uncertain:crashed").map((n) => n.state),
    ).toEqual(["ok"]);
    expect(readWatchdogAlerts(watchdogDir)["ops:uncertain:crashed"]).toMatchObject({
      deliveredState: "ok",
      uncertainAlerting: false,
      inFlight: null,
    });

    // 3. Definite non-acceptance (ECONNREFUSED, HTTP 400, CERT_HAS_EXPIRED) -> NO orphan ok!
    const definiteErrors: Array<{ uid: string; send: typeof fetch }> = [
      {
        uid: "ops:definite:refused",
        send: async () => {
          throw new TypeError("fetch failed", {
            cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
          });
        },
      },
      {
        uid: "ops:definite:http400",
        send: async () => new Response(null, { status: 400 }),
      },
      {
        uid: "ops:definite:tls",
        send: async () => {
          throw new TypeError("fetch failed", {
            cause: Object.assign(new Error("expired"), { code: "CERT_HAS_EXPIRED" }),
          });
        },
      },
    ];

    for (const item of definiteErrors) {
      await openWatchdogAlert(
        watchdogDir,
        { alert_uid: item.uid, title: "Definite miss", message: "Never accepted." },
        t(200),
      );
      await drainWatchdogAlerts({
        directory: watchdogDir,
        url: ALERT_URL,
        now: t(200),
        send: item.send,
      });
      expect(readWatchdogAlerts(watchdogDir)[item.uid]?.uncertainAlerting, item.uid).toBe(false);
    }

    await reconcileWatchdogState(
      watchdogDir,
      [{ managedPrefixes: ["ops:definite:"], active: [] }],
      t(210),
    );
    const receivedBeforeDefinite = received.length;
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(300),
      send: sendMock(),
    });
    expect(received.length).toBe(receivedBeforeDefinite);

    // 4. Prior uncertain attempt (HTTP 500) followed by ECONNREFUSED MUST KEEP uncertainAlerting=true!
    await openWatchdogAlert(
      watchdogDir,
      {
        alert_uid: "ops:uncertain:sticky",
        title: "Sticky uncertain",
        message: "500 then refused.",
      },
      t(400),
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(400),
      send: async () => new Response(null, { status: 500 }),
    });
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(460),
      send: async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
        });
      },
    });
    expect(readWatchdogAlerts(watchdogDir)["ops:uncertain:sticky"]?.uncertainAlerting).toBe(true);
    await reconcileWatchdogState(
      watchdogDir,
      [{ managedPrefixes: ["ops:uncertain:sticky"], active: [] }],
      t(465),
    );
    await drainWatchdogAlerts({
      directory: watchdogDir,
      url: ALERT_URL,
      now: t(500),
      send: sendMock(),
    });
    expect(
      received.filter((n) => n.alert_uid === "ops:uncertain:sticky").map((n) => n.state),
    ).toEqual(["ok"]);
  });

  it("resolves backup stamp path from LCB_BACKUP_DIR with default fallback (Thread 11)", () => {
    expect(resolveBackupStampPath(undefined)).toBe(BACKUP_STAMP_PATH);
    expect(resolveBackupStampPath("")).toBe(BACKUP_STAMP_PATH);
    expect(resolveBackupStampPath("   ")).toBe(BACKUP_STAMP_PATH);
    expect(resolveBackupStampPath("/mnt/backups/lcb")).toBe("/mnt/backups/lcb/last-success.json");
  });

  it("monitors required long-running services by default and resolves them only when loaded+active (Thread 12)", async () => {
    const t0 = new Date(BASE_TIME);
    let requestedOnDefault: readonly string[] = [];

    // 1. Default expectedServices (no option passed!) alerts when the 3 core daemons are
    // stopped/inactive, unloaded/not-found, or missing from systemctl output.
    const downRes = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t0,
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: (requested) => {
        requestedOnDefault = requested;
        return [
          ...healthyCoreTimers(t0),
          // Cleanly stopped daemon: inactive/dead with Result=success & ExecMainStatus=0 MUST alert!
          makeUnit({
            id: "lcb-player-api.service",
            loadState: "loaded",
            activeState: "inactive",
            subState: "dead",
            result: "success",
            execMainCode: "1",
            execMainStatus: "0",
            execMainExitTimestamp: t0,
          }),
          // Unloaded / not-found daemon MUST alert!
          makeUnit({
            id: "lcb-searchd.service",
            loadState: "not-found",
            activeState: "inactive",
            subState: "dead",
            result: "",
          }),
          // lcb-photon.service completely omitted from systemctl output MUST alert!
        ];
      },
    });

    for (const service of CORE_EXPECTED_SERVICES) {
      expect(requestedOnDefault).toContain(service);
    }
    expect(downRes.activeAlerts.map((a) => a.alert_uid).toSorted()).toEqual([
      "ops:unit-failed:lcb-photon.service",
      "ops:unit-failed:lcb-player-api.service",
      "ops:unit-failed:lcb-searchd.service",
    ]);

    // 2. Transitional activating/reloading OR inactive-with-newer-clean-exit MUST NOT resolve daemons!
    const t1 = new Date(BASE_TIME + 60_000);
    await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t1,
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [
        ...healthyCoreTimers(t1),
        makeUnit({
          id: "lcb-player-api.service",
          loadState: "loaded",
          activeState: "inactive",
          subState: "dead",
          result: "success",
          execMainCode: "1",
          execMainStatus: "0",
          execMainExitTimestamp: t1,
          invocationId: "inv-clean-stop",
        }),
        makeUnit({
          id: "lcb-searchd.service",
          loadState: "loaded",
          activeState: "activating",
          subState: "auto-restart",
          result: "exit-code",
        }),
        makeUnit({
          id: "lcb-photon.service",
          loadState: "loaded",
          activeState: "reloading",
          subState: "reload",
          result: "success",
        }),
      ],
    });
    const duringTransition = readWatchdogAlerts(watchdogDir);
    for (const service of CORE_EXPECTED_SERVICES) {
      expect(duringTransition[`ops:unit-failed:${service}`]?.active, service).toBe(true);
    }

    // 3. Once all 3 core services are loaded + active, all 3 alerts resolve cleanly!
    const t2 = new Date(BASE_TIME + 120_000);
    const recovered = await runWatchdog({
      watchdogDirectory: watchdogDir,
      stockDirectory: stockDir,
      backupStampPath: join(backupDir, "last-success.json"),
      url: ALERT_URL,
      now: t2,
      send: sendMock(),
      queryPostgres: async () => emptyPostgres(),
      listUnits: () => [...healthyCoreTimers(t2), ...healthyCoreServices()],
    });
    expect(recovered.activeAlerts).toEqual([]);
    for (const service of CORE_EXPECTED_SERVICES) {
      expect(
        received.filter((n) => n.alert_uid === `ops:unit-failed:${service}`).map((n) => n.state),
        service,
      ).toEqual(["alerting", "ok"]);
    }
  });
});

describe("deploy/live watchdog systemd units", () => {
  it("follow live unit security, directory, monitor role, and pre-bundled node conventions", () => {
    const notify = readFileSync("../../deploy/live/lcb-notify-failure@.service", "utf8");
    const watchdog = readFileSync("../../deploy/live/lcb-watchdog.service", "utf8");
    const timer = readFileSync("../../deploy/live/lcb-watchdog.timer", "utf8");

    for (const [name, text] of [
      ["lcb-notify-failure@.service", notify],
      ["lcb-watchdog.service", watchdog],
    ] as const) {
      expect(text, name).toContain("User=lcb");
      expect(text, name).toContain("WorkingDirectory=/opt/localcardboard/current/apps/api");
      expect(text, name).toContain("PrivateTmp=yes");
      expect(text, name).toContain("UMask=0077");
      expect(text, name).toContain("StateDirectory=lcb-watchdog");
      expect(text, name).toContain("StateDirectoryMode=0700");
      expect(text, name).not.toContain("StateDirectory=lcb-stock");
    }

    expect(notify).toContain("ExecStart=/usr/local/bin/node dist/tools/notify-unit-failure.mjs %i");
    expect(notify).toContain("EnvironmentFile=-/etc/lcb/alerts.env");
    expect(notify).toContain("TimeoutStartSec=30s");

    expect(watchdog).toContain("ExecStart=/usr/local/bin/node dist/tools/watchdog.mjs");
    expect(watchdog).toContain("After=postgresql.service");
    expect(watchdog).toContain(
      "EnvironmentFile=/etc/lcb/database.env\nEnvironmentFile=-/etc/lcb/database-monitor.env",
    );
    expect(watchdog).toContain("EnvironmentFile=-/etc/lcb/alerts.env");
    expect(watchdog).toContain("EnvironmentFile=-/etc/lcb/backup.env");
    expect(watchdog).toContain("TimeoutStartSec=45s");

    expect(timer).toContain("OnCalendar=*-*-* *:*:15");
    expect(timer).toContain("AccuracySec=1s");
    expect(timer).toContain("WantedBy=timers.target");
  });
});
