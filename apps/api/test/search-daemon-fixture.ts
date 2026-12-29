import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import { expect, vi } from "vitest";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { DaemonConnection, MESSAGES, type Reply } from "@/db/search/daemon-connection";
import { loadShops } from "@/db/shops";
import { runSnapshot } from "@/tools/searchd-snapshot";
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  type TestDatabase,
} from "./db";
import {
  idIn,
  importSnapshot,
  loadStock,
  suggestCardLines,
  suggestSetLines,
  testShops,
  testArea,
} from "./search-fixtures";
import { withSocketServer } from "./socket-server";

const MISSING_BINARY =
  "No release or debug lcb-search binary in apps/api/searchd/target. Run `npm run searchd:build`.";

const sol = idIn(suggestCardLines, "Sol Ring");
export const counterspell = idIn(suggestCardLines, "Counterspell");
export const SOL_RING_STOCK = { scryfallId: sol, quantity: 2, shopPrice: "2.50" };
export const SOL_RING_HERE = { text: "sol ring", area: testArea };

export const TABLES = {
  timeZone: "America/Chicago",
  sets: { code: [], squashed: [], type: [], released: [], blockCode: [], parent: [], current: [] },
  keywords: [],
  cardTypes: [],
  shops: { slug: [], name: [], lat: [], lng: [], listed: [], arrived: [] },
  closedKeys: [],
  printingSetCodes: [],
  extraSetCodes: [],
};

export const TABLES_REPLY = {
  generation: "ab".repeat(32),
  meta: { ...TABLES, generation: "ab".repeat(32) },
};

export interface RunningDaemon {
  binary: string;
  socket: string;
  folder: string;
  snapshot: string;
  checkedGeneration(path?: string): string;
  ask(request: Record<string, unknown>): Promise<Reply>;
  stop(): Promise<void>;
}

// A second Postgres session, or a transaction on one.
export type Session = Pick<postgres.Sql, "unsafe">;

export function daemonTestGate(file: string) {
  const binary = ["release", "debug"]
    .map((profile) => `searchd/target/${profile}/lcb-search`)
    .filter((path) => existsSync(path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

  // The snapshot builder reads DATABASE_URL, so PGlite cannot serve them.
  const cannotRun = !hasRealPostgres
    ? "They need local Postgres, and this run uses PGlite."
    : binary === undefined
      ? MISSING_BINARY
      : undefined;
  const daemonRequired = process.env.LCB_SEARCH_DAEMON_TESTS === "required";
  if (cannotRun !== undefined && !daemonRequired) {
    process.stderr.write(`${file} skips its daemon tests. ${cannotRun}\n`);
  }

  return {
    skip: cannotRun !== undefined && !daemonRequired,
    requireBinary(): string {
      if (cannotRun !== undefined || binary === undefined) {
        const reason = cannotRun ?? MISSING_BINARY;
        throw new Error(
          `LCB_SEARCH_DAEMON_TESTS=required, but the daemon tests cannot run. ${reason}`,
        );
      }
      return binary;
    },
  };
}

// The test cards and their stock, with `more` printings besides.
export async function importDaemonCards(database: TestDatabase, more: string[] = []) {
  await resetScryfall(database);
  await importSnapshot(database, {
    sets: suggestSetLines,
    printings: [...suggestCardLines, ...more],
  });
  await loadStock(database, [
    { shop: "test-downtown", ...SOL_RING_STOCK },
    { shop: "test-midtown", scryfallId: counterspell, finish: "foil", shopPrice: "3.00" },
    { shop: "test-oklahoma-city", scryfallId: idIn(suggestCardLines, "Lightning Bolt") },
    { shop: "test-unlisted", scryfallId: idIn(suggestCardLines, "Arcane Signet") },
  ]);
}

export async function openDaemonDatabase(): Promise<TestDatabase> {
  const database = await openTestDatabase();
  try {
    await resetShops(database);
    await loadShops(database.db, testShops);
    await importDaemonCards(database);
    return database;
  } catch (error) {
    await database.close();
    throw error;
  }
}

export async function closeDaemonDatabase(database: TestDatabase | undefined): Promise<void> {
  if (!database) return;
  try {
    await database.db.execute(sql`DELETE FROM search_publication`);
  } finally {
    await database.close();
  }
}

export async function verified(database: TestDatabase, generation: string) {
  await database.db.execute(sql`DELETE FROM search_publication`);
  await database.db.execute(sql`INSERT INTO search_publication VALUES (1, 7, 7, 7, ${generation})`);
}

export async function startSearchDaemon(
  binary: string,
  folderPrefix: string,
): Promise<RunningDaemon> {
  const socket = `@lcb-search-test-${process.pid}-${randomUUID().slice(0, 8)}`;
  const folder = mkdtempSync(join(tmpdir(), folderPrefix));
  const snapshot = join(folder, "search.lcb-snap.bin");
  let daemon: ChildProcess | undefined;
  const cleanup = async () => {
    closeSearchDaemons();
    try {
      if (daemon) await stop(daemon, socket);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
  try {
    expect(runSnapshot(["--binary", binary, "--out", snapshot])).toBe(0);
    const serve = ["serve", "--snapshot", snapshot, "--socket", socket];
    daemon = spawn(binary, [...serve, "--threads", "2", "--idle-exit", "60"], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    await answering(socket);
    return {
      binary,
      socket,
      folder,
      snapshot,
      stop: cleanup,
      checkedGeneration: (path = snapshot) => checkedGeneration(binary, path),
      ask: (request) => ask(socket, request),
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// Runs `work` on Postgres, then puts back the daemon socket that was set.
export async function fromPostgres<T>(work: () => Promise<T>): Promise<T> {
  const socket = process.env.LCB_SEARCH_SOCKET;
  vi.stubEnv("LCB_SEARCH_SOCKET", "");
  try {
    return await work();
  } finally {
    vi.stubEnv("LCB_SEARCH_SOCKET", socket);
  }
}

// A daemon that answers only meta, with `tables`, and the ops in `answers`.
export async function withSilentDaemon(
  tables: object | undefined,
  work: (received: readonly string[], replies: Map<string, object>) => Promise<void>,
  answers: Record<string, object> = {},
) {
  const byOperation = new Map(Object.entries(answers));
  const received: string[] = [];
  const take = (connection: Socket) => {
    let held = Buffer.alloc(0);
    connection.on("data", (chunk: Buffer) => {
      held = Buffer.concat([held, chunk]);
      while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
        const end = 4 + held.readUInt32LE(0);
        const { id, op, path, timeLimitMs } = JSON.parse(held.toString("utf8", 4, end)) as {
          id: number;
          op: string;
          path: string;
          timeLimitMs?: number;
        };
        held = held.subarray(end);
        received.push(op);
        const answer = op === "meta" ? tables : byOperation.get(op);
        if (answer) {
          const send = (body: object) => {
            const reply = Buffer.from(
              JSON.stringify({ id, ok: true, messages: MESSAGES, ...body }),
            );
            const head = Buffer.alloc(4);
            head.writeUInt32LE(reply.length, 0);
            connection.write(Buffer.concat([head, reply]));
          };
          const body = typeof answer === "function" ? answer(path, timeLimitMs) : answer;
          if (body instanceof Promise) void body.then(send);
          else send(body);
        }
      }
    });
  };
  await withSocketServer(take, async (socket) => {
    vi.stubEnv("LCB_SEARCH_SOCKET", socket);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await work(received, byOperation);
    } finally {
      warn.mockRestore();
      closeSearchDaemons();
    }
  });
}

function checkedGeneration(binary: string, path: string): string {
  const checked = spawnSync(binary, ["check", "--snapshot", path], { encoding: "utf8" });
  expect(checked.status).toBe(0);
  return (JSON.parse(checked.stdout) as { generation: string }).generation;
}

async function ask(socket: string, request: Record<string, unknown>) {
  const connection = new DaemonConnection(socket, () => {});
  try {
    const reply = await connection.call(request, 30_000);
    expect(reply.ok).toBe(true);
    return reply;
  } finally {
    connection.close();
  }
}

async function answering(socket: string): Promise<void> {
  const connection = new DaemonConnection(socket, () => {});
  try {
    for (const started = performance.now(); ;) {
      try {
        await connection.call({ op: "ping" }, 1_000);
        return;
      } catch (error) {
        if (performance.now() - started > 10_000) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
  } finally {
    connection.close();
  }
}

async function stop(daemon: ChildProcess, socket: string): Promise<void> {
  if (daemon.exitCode !== null || daemon.signalCode !== null) return;
  const exited = new Promise((resolve) => daemon.once("exit", resolve));
  const connection = new DaemonConnection(socket, () => {});
  await connection.call({ op: "shutdown" }, 5_000).catch(() => undefined);
  connection.close();
  const timer = setTimeout(() => daemon.kill("SIGKILL"), 5_000);
  await exited;
  clearTimeout(timer);
}

// Waits, from the session that holds the lock, until a read of stock_line waits on it.
export async function waitingOnStockLine(session: Session, updating: Promise<unknown>) {
  let ended = false;
  void updating.then(
    () => (ended = true),
    () => (ended = true),
  );
  for (;;) {
    const [lock] = await session.unsafe<{ waiting: boolean }[]>(
      `SELECT EXISTS (
        SELECT FROM pg_locks
        WHERE locktype = 'relation' AND NOT granted AND relation = 'stock_line'::regclass
          AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
      ) AS waiting`,
    );
    if (lock!.waiting) return;
    if (ended) throw new Error(`update-stock ended before its read waited: ${await updating}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
