// Laws the dev updater, the stock alerts and the drift check should keep and don't yet. Each
// test states the right behaviour, so it turns red when the code is fixed. Then drop its `.fails`.
import { execFile, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CARD_NAME_INDEX_VERSION, cardName, rebuildCardNameIndex } from "@/db/card-names";
import { cardNameIndex, importRun, searchPublication } from "@/db/schema";
import { loadShops } from "@/db/shops";
import type { ImportDb } from "@/db/staging";
import { importStockFile } from "@/lib/stock-import";
import { checkStock } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { hasRealPostgres, resetScryfall, resetShops } from "../db";
import { gitFixtureEnv } from "../git-fixture";
import { withTestDatabase } from "../import-helpers";
import { onLinux } from "../linux-only";
import { loadPrintings, searchLine, testShops } from "../search-fixtures";

const linux = onLinux("counterexamples/updater-alerts.test.ts", "the dev machine's updater");

describe.runIf(linux)("the dev updater", () => {
  const cases = new Map<string, { kept: string; left: string }>();
  // Runs the real script in test-sync.sh's sandbox. It fails here, and not in a test below, if a
  // case can't reach the state it is about.
  beforeAll(async () => {
    const names = ["moved-history", "another-build", "migrate-after-wait", "folder-as-record"];
    const script = "test/counterexamples/updater-alerts.sh";
    const runs = await Promise.all(names.map((name) => promisify(execFile)(script, [name])));
    for (const line of runs.flatMap(({ stdout }) => stdout.trim().split("\n"))) {
      const [name, kept, left] = line.split("\t");
      cases.set(name!, { kept: kept!, left: left! });
    }
    expect(cases.size).toBe(4);
  });
  const law = (name: string) => () => {
    const { kept, left } = cases.get(name)!;
    expect(kept, left).toBe("kept");
  };

  it.fails(
    "goes live only on the migrations its drift check read, though db:migrate takes no lock",
    law("moved-history"),
  );
  // The record names two drizzle folders and no build.
  it.fails(
    "releases a database change only from the build that was tried on it",
    law("another-build"),
  );
  it.fails(
    "never undoes a release that passed its live check over a folder in a record's place",
    law("folder-as-record"),
  );
  // The guide's block, docs/agents/local-dev.md: "It stops if either tree has changed".
  it.fails("migrates only to what main has once it holds the lock", law("migrate-after-wait"));
});

const slug = "test-downtown";
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stock-laws-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(directory, { recursive: true, force: true });
});

const historyFile = () => join(directory, slug + ".jsonl");
const recorded = () =>
  readFileSync(historyFile(), "utf8")
    .trim()
    .split("\n")
    .map((line) => (JSON.parse(line) as { event: string }).event);

/** Runs the sender once a minute and returns the states the receiver was sent. */
async function send(start: string, minutes: number) {
  const url = "https://receiver.example/x/";
  const states: string[] = [];
  const results: boolean[] = [];
  for (let minute = 0; minute < minutes; minute++) {
    const now = new Date(Date.parse(start) + minute * 60_000);
    const accept: typeof fetch = async (_url, init) => {
      states.push((JSON.parse(init!.body as string) as { state: string }).state);
      return new Response("Ok.");
    };
    results.push(await sendStockAlerts({ directory, url, now, send: accept }));
  }
  return { states, results };
}

describe("the stock check", () => {
  const database = withTestDatabase(async (opened) => {
    await resetShops(opened);
    await opened.rows(sql`TRUNCATE ${importRun}`);
    await loadShops(opened.db, testShops);
  });
  const check = (now: string) =>
    checkStock(database.db, {
      slug,
      firstDay: "2026-11-01",
      directory,
      now: new Date(now),
      service: () => "unavailable",
    });
  const publish = () =>
    database.rows(sql`UPDATE ${searchPublication} SET published_revision = revision,
      generation = ${"a".repeat(64)}`);
  function delivery(modified: string) {
    const path = join(directory, "stock.json");
    writeFileSync(path, "[]");
    utimesSync(path, new Date(modified), new Date(modified));
    return path;
  }
  async function deliver(modified: string) {
    const outcome = await importStockFile(database.db, slug, delivery(modified));
    expect(outcome.status).toBe("succeeded");
    await publish();
  }

  // The check refuses only an earlier time than the last record's and the sender wants a later one.
  // A clock that is set back can give an alert and its recovery the same millisecond.
  it.fails("records a recovery that the sender will send", async () => {
    const now = "2026-11-02T12:01:00Z";
    expect((await check(now)).issue).toBe("missed");
    await deliver("2026-11-02T12:00:30Z");
    for (const time of [now, "2026-11-02T12:06:00Z"]) expect((await check(time)).issue).toBeNull();
    expect((await send("2026-11-02T12:06:30Z", 5)).states).toEqual(["alerting", "ok"]);
  });

  // One check while the clock was ahead silences every check until that time comes.
  it.fails("records a missed delivery whatever time an earlier record has", async () => {
    await check("2027-03-01T13:00:00Z");
    expect(recorded()).toEqual(["alert"]);
    await deliver("2026-11-01T11:00:00Z");
    expect((await check("2026-11-01T13:00:00Z")).issue).toBeNull();
    expect((await check("2026-11-02T13:00:00Z")).issue).toBe("missed");
    // Whether the healthy check between them is recorded too is a choice.
    expect(recorded().filter((event) => event === "alert")).toHaveLength(2);
  });

  // The failed run has the date of a file that was saved before it. Each healthy rerun of that
  // file is logged unchanged, which doesn't count as a save.
  it.fails("reports no failed save once the same file has loaded", async () => {
    await deliver("2026-11-01T11:00:00Z");
    expect((await check("2026-11-01T13:00:00Z")).issue).toBeNull();
    let sessions = 0;
    const dropsOnce: ImportDb = {
      withSession: (work) =>
        database.db.withSession((db, stage) => {
          const dropped = () => {
            throw new Error("Connection terminated unexpectedly");
          };
          const lost = new Proxy(db, {
            get: (target, key) => (key === "select" ? dropped : Reflect.get(target, key)),
          });
          return work(sessions++ ? db : lost, stage);
        }),
    };
    const file = delivery("2026-11-01T11:00:00Z");
    expect((await importStockFile(dropsOnce, slug, file)).status).toBe("failed");
    expect((await importStockFile(database.db, slug, file)).status).toBe("unchanged");
    expect((await check("2026-11-01T13:05:00Z")).issue).toBeNull();
  });
});

describe("the alert sender", () => {
  const alert = (checkedAt: string) =>
    appendFileSync(
      historyFile(),
      JSON.stringify({
        event: "alert",
        source: `stock:${slug}`,
        checkedAt,
        due: checkedAt.slice(0, 10),
        issue: "missed",
      }) + "\n",
    );

  // Deleting an alert file with a wrong date leaves its progress, which then hides new alerts.
  it.fails("says when its progress is later than every record", async () => {
    alert("2027-11-01T12:01:00.000Z");
    expect(await send("2026-11-01T12:01:30Z", 1)).toEqual({
      states: ["alerting"],
      results: [true],
    });
    rmSync(historyFile());
    alert("2026-11-02T12:01:00.000Z");
    const { states, results } = await send("2026-11-02T12:01:30Z", 3);
    expect(states.includes("alerting") || results.includes(false)).toBe(true);
  });

  // fetch refuses a username or password before it connects, so a retry never helps.
  it.fails("fails when nothing can be sent to its address", async () => {
    alert("2026-11-01T12:01:00.000Z");
    const [url, now] = ["https://user:pass@127.0.0.1/x", new Date("2026-11-01T12:01:30Z")];
    expect(await sendStockAlerts({ directory, url, now, send: fetch })).toBe(false);
  });
});

describe.runIf(hasRealPostgres)("the drift check", () => {
  const database = withTestDatabase();
  let printed: string;

  // The migrations are applied, but the card-name index is an older version's.
  beforeAll(async () => {
    await resetScryfall(database);
    await loadPrintings(database, [searchLine("Lightning Bolt", "m11")]);
    await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
    await rebuildCardNameIndex(database.db);
    const version = sql.identifier(cardNameIndex.indexVersion.name);
    await database.rows(
      sql`UPDATE ${cardNameIndex} SET ${version} = ${CARD_NAME_INDEX_VERSION - 1}`,
    );
    const command = ["--import", "tsx", "src/tools/dev-drift.ts", "--no-fetch"];
    const env = { ...gitFixtureEnv(), LCB_SEARCH_SOCKET: "" };
    printed = spawnSync(process.execPath, command, { encoding: "utf8", env }).stdout;
    await resetScryfall(database);
    await database.rows(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
    expect(printed).toMatch(/^Migrations: /m);
  });

  // The updater asks for db:migrate only when the drizzle folder changes. Raising
  // CARD_NAME_INDEX_VERSION needs it too (#906).
  it.fails("reports a card-name index built by an older version of the code", () => {
    expect(printed).toMatch(/^(?!Checkout|Dependencies|Untracked).*(index|card.?name)/im);
  });
});
