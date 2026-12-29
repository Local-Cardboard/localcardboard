import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { migrationsDigest } from "./worker-databases";

const SNAPSHOT_FORMAT_VERSION = "v1";
const SNAPSHOT_FILE = /^pglite-[0-9a-f]{24}\.tar$/;
const MAX_SAVED_SNAPSHOTS = 2;
let tempCounter = 0;

const require = createRequire(import.meta.url);

function installedPackageVersion(pkg: string): string {
  let dir = dirname(require.resolve(pkg));
  for (;;) {
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        name?: string;
        version?: string;
      };
      if (manifest.name === pkg && manifest.version) return manifest.version;
    }
    const parent = dirname(dir);
    if (parent === dir) return "unknown";
    dir = parent;
  }
}

const pgliteVersion = installedPackageVersion("@electric-sql/pglite");
const postgisVersion = installedPackageVersion("@electric-sql/pglite-postgis");

export function pgliteSnapshotKey(migrationsFolder: string): string | undefined {
  const digest = migrationsDigest(migrationsFolder);
  if (!digest) return undefined;
  return createHash("sha256")
    .update(
      JSON.stringify([
        SNAPSHOT_FORMAT_VERSION,
        digest,
        pgliteVersion,
        postgisVersion,
        process.platform,
        process.arch,
      ]),
    )
    .digest("hex")
    .slice(0, 24);
}

export function pgliteSnapshotPath(
  migrationsFolder: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (env.LCB_PGLITE_SNAPSHOT === "0") return undefined;
  const key = pgliteSnapshotKey(migrationsFolder);
  if (!key) return undefined;
  const dir = env.LCB_PGLITE_SNAPSHOT_DIR || join(tmpdir(), "localcardboard-pglite-snapshots");
  return join(dir, `pglite-${key}.tar`);
}

export function readPgliteSnapshot(path: string): Blob | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const bytes = readFileSync(path);
    return bytes.byteLength > 0 ? new Blob([bytes]) : undefined;
  } catch {
    return undefined;
  }
}

export function prunePgliteSnapshots(dir: string, keepPath?: string): void {
  try {
    const snapshots = readdirSync(dir)
      .filter((name) => SNAPSHOT_FILE.test(name))
      .map((name) => join(dir, name))
      .flatMap((path) => {
        const info = statSync(path, { throwIfNoEntry: false });
        return info ? [{ path, mtimeMs: info.mtimeMs }] : [];
      })
      .sort((a, b) => {
        if (a.path === keepPath) return -1;
        if (b.path === keepPath) return 1;
        return b.mtimeMs - a.mtimeMs;
      });
    for (const { path } of snapshots.slice(MAX_SAVED_SNAPSHOTS)) {
      rmSync(path, { force: true });
    }
  } catch {
    // Best-effort cache pruning.
  }
}

export async function writePgliteSnapshot(path: string, dump: Blob): Promise<boolean> {
  const dir = dirname(path);
  const staged = `${path}.tmp.${process.pid}.${++tempCounter}`;
  try {
    mkdirSync(dir, { recursive: true });
    const bytes = Buffer.from(await dump.arrayBuffer());
    if (bytes.byteLength === 0) return false;
    writeFileSync(staged, bytes);
    renameSync(staged, path);
    prunePgliteSnapshots(dir, path);
    return true;
  } catch {
    rmSync(staged, { force: true });
    return false;
  }
}

export function removePgliteSnapshot(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Best-effort cleanup of a corrupt or unreadable snapshot.
  }
}
