// Stands in for the dev database's migration history in updater-sandbox.sh: a JSON list in
// $HOME/history. What reads and extends it is the repo's and Drizzle's own code.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { getMigrationsToRun } from "drizzle-orm/migrator.utils";
import { migrationStatus } from "../src/tools/migration-status.ts";

const store = join(process.env.HOME!, "history");
const applied: { name: string; hash: string }[] = existsSync(store)
  ? JSON.parse(readFileSync(store, "utf8"))
  : [];

const [mode] = process.argv.slice(2);
if (mode === "drift") {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "drizzle/*/migration.sql"]);
  const tracked = new Set(listed.toString().split("\0"));
  const { state, detail, summary } = migrationStatus(applied, tracked);
  console.log(`Migrations: ${state} ${detail || summary}`);
  // The real check also needs the checkout's build.
  process.exitCode = state === "OK" && existsSync(".next/lcb-dev-build") ? 0 : 1;
} else {
  const localMigrations = readMigrationFiles({ migrationsFolder: "drizzle" });
  const run = getMigrationsToRun({ localMigrations, dbMigrations: applied as never });
  const added = run.map(({ name, hash }) => ({ name, hash }));
  writeFileSync(store, JSON.stringify([...applied, ...added]));
  console.log(`applied ${added.map(({ name }) => name).join(" ") || "nothing"}`);
}
