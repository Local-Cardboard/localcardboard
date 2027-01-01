import { spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getSearchDaemon } from "@/lib/env";
import { errorMessage } from "@/lib/error-message";
import { BINARY, buildSnapshot } from "@/tools/searchd-snapshot";
import { connectForImport } from "./import-client";
import { rows } from "./query";
import { searchPublication } from "./schema";
import { DaemonConnection, MESSAGES } from "./search/daemon-connection";

const generation = z.string().regex(/^[0-9a-f]{64}$/);
const acknowledgement = z.object({ ok: z.literal(true), generation });
const report = z.object({ generation, reloaded: acknowledgement });
type Target = { out: string; socket: string; binary: string };
type Reader = Target & { before: string; other?: string };
const READER_PROBE_MS = 500;
const PRIMARY_PROBE_MS = 100;

async function daemonGeneration(
  socket: string,
  request: { op: "ping" } | { op: "reload"; path: string; whole: boolean } = { op: "ping" },
  waitMs = request.op === "reload" ? 30_000 : 5_000,
) {
  const connection = new DaemonConnection(socket, () => {});
  try {
    const reply = await connection.call(request, waitMs);
    if (!reply.ok) throw new Error(`the daemon at ${socket} refused: ${reply.error}`);
    if (request.op === "reload" && request.whole && reply.messages !== MESSAGES) {
      console.warn(
        `The daemon at ${socket} is from another release and may keep damaged card data. Restart it.`,
      );
    }
    return generation.parse(reply.generation);
  } finally {
    connection.close();
  }
}

async function publicationReader(target: Target, published: string | null): Promise<Reader> {
  const { socket } = target;
  const standby = getSearchDaemon()?.standby;
  if (!standby) return { ...target, before: await daemonGeneration(socket) };
  const ping = (address: string, waitMs = READER_PROBE_MS) =>
    daemonGeneration(address, { op: "ping" }, waitMs).catch(() => undefined);
  const primary = await ping(socket, PRIMARY_PROBE_MS);
  if (
    published &&
    primary !== published &&
    (await ping(standby)) === published &&
    checkedGeneration(target.binary, target.out) === published
  ) {
    if (!primary)
      console.warn("Primary search daemon unavailable. Publishing through the standby.");
    return { ...target, socket: standby, before: published, other: socket };
  }
  if (!primary) throw new Error("primary search daemon unavailable and no verified standby");
  return { ...target, before: primary, other: standby };
}

async function catchUp({ other, out, before }: Reader, expected: string, reopen: boolean) {
  if (!other) return;
  try {
    const serving = await daemonGeneration(other, { op: "ping" }, READER_PROBE_MS);
    if (serving === expected && !reopen) return;
    // A reader on another generation may have missed the repair of the card data it holds.
    const whole = reopen || serving !== before;
    const reload = { op: "reload", path: out, whole } as const;
    if ((await daemonGeneration(other, reload, READER_PROBE_MS)) !== expected) {
      console.warn(
        "The two search daemons loaded different files. Check the primary and standby snapshot paths.",
      );
    }
  } catch {
    console.warn(
      "Only one search daemon confirmed this snapshot. Check the primary and standby, then run searchd:publish again.",
    );
  }
}

type Check = { generation?: string; refused?: string; unfinished?: string };

function checkSnapshot(binary: string, path: string, wholeFile: boolean): Check {
  const depth = wholeFile ? [] : ["--header-only"];
  const check = spawnSync(binary, ["check", ...depth, "--snapshot", path], { encoding: "utf8" });
  if (check.error) throw check.error;
  if (check.status === 0) {
    return { generation: generation.parse(JSON.parse(check.stdout).generation) };
  }
  const reason = check.status === 1 && /^lcb-search: (.+)/m.exec(check.stderr)?.[1];
  if (reason) return { refused: `${path} fails lcb-search check: ${reason}` };
  const end = check.signal ?? `exit ${check.status}`;
  return { unfinished: `lcb-search check of ${path} didn't finish (${end})` };
}

const checkedGeneration = (binary: string, path: string) =>
  checkSnapshot(binary, path, false).generation;

function removeBuildDirectory(dir: string) {
  rmSync(join(dir, "build"), { recursive: true, force: true });
  unlinkSync(join(dir, "owner"));
  rmdirSync(dir);
}

function prepareBuildDirectory(out: string, lock: number) {
  const parent = dirname(out);
  const prefix = `.${basename(out)}.publish-`;
  const held = fstatSync(lock);
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const dir = join(parent, entry.name);
    const marker = lstatSync(join(dir, "owner"), { throwIfNoEntry: false });
    if (marker?.dev === held.dev && marker.ino === held.ino) removeBuildDirectory(dir);
  }
  const dir = mkdtempSync(join(parent, prefix));
  linkSync(`${out}.lock`, join(dir, "owner"));
  return dir;
}

async function replaceSnapshot(
  { out, socket, binary, before }: Reader,
  change: typeof searchPublication.$inferSelect,
  lock: number,
  allowFull: boolean,
) {
  const base = lstatSync(out, { throwIfNoEntry: false });
  if (base && !base.isFile()) throw new Error(`not a snapshot file: ${out}`);
  // Nothing else reads all of a file that sits on disk before a daemon starts from it. A run
  // that may build in full reads it, as only that run can replace a damaged one.
  const check: Check =
    base && change.generation === before ? checkSnapshot(binary, out, allowFull) : {};
  const problem = check.refused ?? check.unfinished;
  if (problem) console.warn(`${problem}. It needs a full build.`);
  const compatible = check.generation === before;
  // The reader can hold card data from an older file, which that check didn't read, and a stock
  // refresh keeps it. So the same runs have the reader open the installed file whole.
  const installed = { op: "reload", path: out, whole: allowFull } as const;
  if (compatible && change.revision === change.publishedRevision) {
    if (allowFull && (await daemonGeneration(socket, installed)) !== before) {
      throw new Error(`the daemon at ${socket} left generation ${before}`);
    }
    return undefined;
  }
  const stock = compatible && change.fullRevision <= change.publishedRevision;
  if (!stock && !allowFull) {
    throw new Error("full build held. Run searchd:publish in a quiet window");
  }
  const dir = prepareBuildDirectory(out, lock);
  const build = join(dir, "build");
  const candidate = join(build, "snapshot");
  try {
    mkdirSync(build);
    if (stock) linkSync(out, candidate);
    const run = buildSnapshot({ out: candidate, socket, binary, "stock-only": stock }, lock);
    if (run.status !== 0) {
      const { refused } = stock ? checkSnapshot(binary, out, true) : {};
      if (refused) throw new Error(`${refused}. Run searchd:publish in a quiet window`);
      throw new Error("snapshot build or reload failed");
    }
    const built = report.parse(JSON.parse(run.stdout));
    if (
      built.generation === before ||
      built.reloaded.generation !== built.generation ||
      (await daemonGeneration(socket)) !== built.generation
    ) {
      throw new Error(`the daemon at ${socket} did not confirm generation ${built.generation}`);
    }
    renameSync(candidate, out);
    const parent = openSync(dirname(out), "r");
    try {
      fsyncSync(parent);
    } finally {
      closeSync(parent);
    }
    const loaded = await daemonGeneration(socket, installed);
    if (loaded !== built.generation || (await daemonGeneration(socket)) !== built.generation) {
      throw new Error(`the daemon at ${socket} left generation ${built.generation}`);
    }
    return { refresh: stock ? "stock" : "full", generation: built.generation };
  } finally {
    removeBuildDirectory(dir);
  }
}

export async function publishImports(binary = BINARY, options: { allowFull?: boolean } = {}) {
  const { LCB_SEARCH_SOCKET: socket, LCB_SEARCH_SNAPSHOT: out } = process.env;
  if (!socket && !out) return undefined;
  if (!socket || !out) throw new Error("set both LCB_SEARCH_SOCKET and LCB_SEARCH_SNAPSHOT");
  return publish({ out, socket, binary }, true, options.allowFull ?? false);
}

async function publish({ out, socket, binary }: Target, automatic = false, forceFull = false) {
  if (socket !== process.env.LCB_SEARCH_SOCKET) {
    throw new Error("--socket must match LCB_SEARCH_SOCKET");
  }
  if (process.env.LCB_SEARCH_SNAPSHOT && out !== process.env.LCB_SEARCH_SNAPSHOT) {
    throw new Error("--out must match LCB_SEARCH_SNAPSHOT");
  }
  const name = basename(out);
  if (out.endsWith("/") || name === "." || name === "..") {
    throw new Error(`not a snapshot file: ${out}`);
  }
  const configured = { out: join(realpathSync.native(dirname(out)), name), socket, binary };
  const allowFull = !automatic || forceFull || process.env.LCB_SEARCH_FULL_BUILD === "allow";
  return connectForImport().withSession(async (db) => {
    const key = sql`'search_publication'::regclass::int, 1`;
    if (automatic) {
      await db.execute(sql`SELECT pg_advisory_lock(${key})`);
    } else {
      const [owner] = await rows<{ acquired: boolean }>(
        db,
        sql`SELECT pg_try_advisory_lock(${key}) AS acquired`,
      );
      if (!owner?.acquired) throw new Error("another search publisher is running");
    }
    await db
      .insert(searchPublication)
      .values({ id: 1, revision: 0n, fullRevision: 0n })
      .onConflictDoNothing();
    const [change] = await db.select().from(searchPublication);
    if (!change) throw new Error("missing search publication");

    // Share Rust's path lock with the child so it survives a killed publisher.
    const lock = openSync(`${configured.out}.lock`, "a");
    try {
      const acquired = spawnSync("flock", ["-n", "3"], {
        stdio: ["ignore", "ignore", "inherit", lock],
      });
      if (acquired.error) throw acquired.error;
      if (acquired.status !== 0) throw new Error(`snapshot in use: ${configured.out}`);
      const target = await publicationReader(configured, change.generation);
      const { revision, publishedRevision } = change;
      const built = await replaceSnapshot(target, change, lock, allowFull);
      if (!built) {
        await catchUp(target, target.before, allowFull);
        return { status: "idle" };
      }
      const [saved] = await db
        .update(searchPublication)
        .set({ publishedRevision: revision, generation: built.generation })
        .where(eq(searchPublication.publishedRevision, publishedRevision))
        .returning({ latest: searchPublication.revision });
      if (!saved) throw new Error(`could not acknowledge revision ${revision}`);
      await catchUp(target, built.generation, allowFull);
      return {
        status: "published",
        revision: String(revision),
        ...built,
        pending: saved.latest > revision,
      };
    } finally {
      closeSync(lock);
    }
  });
}

/** @internal Exported for tests. */
export async function runPublishCli(argv: readonly string[]): Promise<void> {
  try {
    const {
      values: { out, socket, binary },
    } = parseArgs({
      args: [...argv],
      options: {
        out: { type: "string" },
        socket: { type: "string" },
        binary: { type: "string", default: BINARY },
      },
    });
    if (!out || !socket) throw new Error("pass --out <snapshot> and --socket <serving socket>");
    console.log(JSON.stringify(await publish({ out, socket, binary })));
  } catch (error) {
    console.error(`searchd:publish: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await runPublishCli(process.argv.slice(2));
}
