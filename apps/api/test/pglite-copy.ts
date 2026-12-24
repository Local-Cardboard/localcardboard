import { hash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { PGlite } from "@electric-sql/pglite";

// Running every migration on a new PGlite takes about 5 s of CPU, and on PGlite each test file
// has a database of its own. So the first file to need one saves its freshly migrated data
// folder, and every later file, run and worktree starts from that copy. Its name hashes what
// made it, the migrations and bun.lock (PGlite's and PostGIS's versions), so a change to
// either makes a new one.
const PREFIX = "pglite-";
const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;

export function savedCopyPath(folder: string, migrations: string, lockfile: string): string {
  const files = readdirSync(migrations, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const contents = [...files, lockfile].map((path) => hash("sha256", readFileSync(path)));
  const names = files.map((path) => relative(migrations, path));
  return join(folder, `${PREFIX}${hash("sha256", JSON.stringify([names, contents]))}.tar`);
}

export function savedCopyFolder(env: Record<string, string | undefined> = process.env): string {
  return join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "localcardboard", "pglite");
}

// A copy that can't be read counts as missing. Another worktree can also delete an old one here.
export async function readSavedCopy(path: string): Promise<Blob | undefined> {
  const data = await readFile(path).catch(() => undefined);
  return data && new Blob([data]);
}

// Several workers can save at once: each writes a file of its own, then renames it into place,
// so a reader only ever finds a whole copy. The flush keeps that true after a crash.
export async function saveCopy(path: string, client: Pick<PGlite, "dumpDataDir">): Promise<void> {
  const folder = join(path, "..");
  await mkdir(folder, { recursive: true });
  const partial = join(folder, `${PREFIX}${randomUUID()}.partial`);
  try {
    const dump = await client.dumpDataDir("none");
    await writeFile(partial, Buffer.from(await dump.arrayBuffer()), { flush: true });
    await rename(partial, path);
  } finally {
    await rm(partial, { force: true });
  }
  for (const name of readdirSync(folder)) {
    const other = join(folder, name);
    if (!name.startsWith(PREFIX) || other === path) continue;
    const modified = statSync(other, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (Date.now() - modified > KEPT_FOR_MS) await rm(other, { force: true });
  }
}
