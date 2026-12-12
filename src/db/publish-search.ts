import { spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { errorMessage } from "@/lib/error-message";
import { BINARY, buildSnapshot } from "@/tools/searchd-snapshot";
import { connectForImport } from "./client";
import { rows } from "./query";
import { searchPublication } from "./schema";
import { DaemonConnection } from "./search/daemon-connection";

const generation = z.string().regex(/^[0-9a-f]{64}$/);
const acknowledgement = z.object({ ok: z.literal(true), generation });
const report = z.object({ generation, reloaded: acknowledgement });
type Target = { out: string; socket: string; binary: string };

async function daemonGeneration(
  socket: string,
  request: { op: "ping" } | { op: "reload"; path: string } = { op: "ping" },
) {
  const connection = new DaemonConnection(socket, () => {});
  try {
    const reply = await connection.call(request, request.op === "reload" ? 30_000 : 5_000);
    if (!reply.ok) throw new Error(`the daemon at ${socket} refused: ${reply.error}`);
    return generation.parse(reply.generation);
  } finally {
    connection.close();
  }
}

function checkedGeneration(binary: string, path: string) {
  const check = spawnSync(binary, ["check", "--snapshot", path], { encoding: "utf8" });
  if (check.error) throw check.error;
  if (check.status !== 0) return undefined;
  return generation.parse(JSON.parse(check.stdout).generation);
}

function prepareBuildDirectory(out: string, lock: number) {
  const dir = `${out}.publish`;
  const owner = join(dir, "owner");
  const previous = lstatSync(dir, { throwIfNoEntry: false });
  if (previous) {
    const held = fstatSync(lock);
    const marker = previous.isDirectory() ? lstatSync(owner, { throwIfNoEntry: false }) : undefined;
    if (marker?.dev !== held.dev || marker.ino !== held.ino) {
      throw new Error(`publication directory in use: ${dir}`);
    }
    rmSync(dir, { recursive: true });
  }
  mkdirSync(dir, { mode: 0o700 });
  linkSync(`${out}.lock`, owner);
  return dir;
}

async function replaceSnapshot({ out, socket, binary }: Target, full: boolean, lock: number) {
  const base = lstatSync(out, { throwIfNoEntry: false });
  if (base && !base.isFile()) throw new Error(`not a snapshot file: ${out}`);
  const before = await daemonGeneration(socket);
  const stock = !full && checkedGeneration(binary, out) === before;
  const dir = prepareBuildDirectory(out, lock);
  const candidate = join(dir, "snapshot");
  try {
    if (stock) linkSync(out, candidate);
    const run = buildSnapshot({ out: candidate, socket, binary, "stock-only": stock }, lock);
    if (run.status !== 0) throw new Error("snapshot build or reload failed");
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
    const installed = await daemonGeneration(socket, { op: "reload", path: resolve(out) });
    if (installed !== built.generation || (await daemonGeneration(socket)) !== built.generation) {
      throw new Error(`the daemon at ${socket} left generation ${built.generation}`);
    }
    return { refresh: stock ? "stock" : "full", generation: built.generation };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function publish(target: Target) {
  return connectForImport().withSession(async (db) => {
    const [owner] = await rows<{ acquired: boolean }>(
      db,
      sql`SELECT pg_try_advisory_lock('search_publication'::regclass::int, 1) AS acquired`,
    );
    if (!owner?.acquired) throw new Error("another search publisher is running");
    const [change] = await db.select().from(searchPublication);
    if (!change || change.revision === change.publishedRevision) return { status: "idle" };

    // Share Rust's path lock with the child so it survives a killed publisher.
    const lock = openSync(`${target.out}.lock`, "a");
    try {
      const acquired = spawnSync("flock", ["-n", "3"], {
        stdio: ["ignore", "ignore", "inherit", lock],
      });
      if (acquired.error) throw acquired.error;
      if (acquired.status !== 0) throw new Error(`snapshot in use: ${target.out}`);
      const { revision, fullRevision, publishedRevision } = change;
      const built = await replaceSnapshot(target, fullRevision > publishedRevision, lock);
      const [saved] = await db
        .update(searchPublication)
        .set({ publishedRevision: revision })
        .where(eq(searchPublication.publishedRevision, publishedRevision))
        .returning({ latest: searchPublication.revision });
      if (!saved) throw new Error(`could not acknowledge revision ${revision}`);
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

if (import.meta.main) {
  try {
    const {
      values: { out, socket, binary },
    } = parseArgs({
      options: {
        out: { type: "string" },
        socket: { type: "string" },
        binary: { type: "string", default: BINARY },
      },
    });
    if (!out || !socket) throw new Error("pass --out <snapshot> and --socket <serving socket>");
    if (process.env.LCB_SEARCH_SOCKET && socket !== process.env.LCB_SEARCH_SOCKET) {
      throw new Error("--socket must match LCB_SEARCH_SOCKET");
    }
    console.log(JSON.stringify(await publish({ out, socket, binary })));
  } catch (error) {
    console.error(`searchd:publish: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
