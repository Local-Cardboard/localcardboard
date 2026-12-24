import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readSavedCopy, saveCopy, savedCopyPath } from "./pglite-copy";

let folder: string;
let migrations: string;
let lockfile: string;
const migration = (name: string) => join(migrations, name, "migration.sql");
const copyPath = () => savedCopyPath(join(folder, "saved"), migrations, lockfile);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "lcb-pglite-copy-"));
  migrations = `./${relative("", join(folder, "drizzle"))}`; // db.ts passes a ./ path too
  lockfile = join(folder, "bun.lock");
  for (const name of ["1_first", "2_second"]) {
    mkdirSync(join(migrations, name), { recursive: true });
    writeFileSync(migration(name), name);
  }
  writeFileSync(lockfile, "pglite 1");
});

afterEach(() => rmSync(folder, { force: true, recursive: true }));

it("never reuses a copy made by other migrations or another PGlite", () => {
  const paths = [copyPath()];
  expect(copyPath()).toBe(paths[0]);
  writeFileSync(migration("2_second"), "edited");
  paths.push(copyPath());
  renameSync(join(migrations, "2_second"), join(migrations, "3_second"));
  paths.push(copyPath());
  mkdirSync(join(migrations, "4_third"));
  writeFileSync(migration("4_third"), "");
  paths.push(copyPath());
  writeFileSync(lockfile, "pglite 2");
  paths.push(copyPath());
  expect(new Set(paths).size).toBe(paths.length);
});

it("saves a whole copy or nothing", async () => {
  const path = copyPath();
  const failing = { dumpDataDir: () => Promise.reject(new Error("no memory")) };
  await expect(saveCopy(path, failing)).rejects.toThrow("no memory");
  expect(await readSavedCopy(path)).toBeUndefined();
  await saveCopy(path, { dumpDataDir: () => Promise.resolve(new Blob(["data"])) });
  expect(await (await readSavedCopy(path))?.text()).toBe("data");
  expect(readdirSync(join(folder, "saved"))).toHaveLength(1);
});
