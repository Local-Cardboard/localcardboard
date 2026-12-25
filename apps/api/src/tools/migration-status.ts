import { readFileSync } from "node:fs";
import { readMigrationFiles } from "drizzle-orm/migrator";

interface Migration {
  name: string | null;
  hash: string;
}

interface Comparison {
  state: "OK" | "STALE" | "CHANGED" | "DIVERGED" | "AHEAD";
  detail: string;
}

function compare(applied: Migration[], files: readonly Migration[]): Comparison {
  for (const [i, { name, hash }] of applied.entries()) {
    const file = files[i];
    if (!name) {
      return { state: "DIVERGED", detail: `migration ${i + 1} has no recorded name` };
    }
    if (!file) {
      return {
        state: "AHEAD",
        detail: `this copy applied ${applied.length - i} that this checkout lacks, from ${name}`,
      };
    }
    if (name !== file.name) {
      return {
        state: "DIVERGED",
        detail: `migration ${i + 1} is ${name} in this copy but ${file.name} here`,
      };
    }
    if (hash !== file.hash) {
      return { state: "CHANGED", detail: `${name} isn't the SQL this copy applied` };
    }
  }
  const missing = files.length - applied.length;
  return missing ? { state: "STALE", detail: `${missing} to apply` } : { state: "OK", detail: "" };
}

export function migrationStatus(
  applied: Migration[],
  tracked?: Set<string>,
  all = readMigrationFiles({ migrationsFolder: "drizzle" }),
) {
  const files = tracked
    ? all.filter(({ name }) => tracked.has(`drizzle/${name}/migration.sql`))
    : all;
  const summary = `${applied.length} applied of ${files.length} in this checkout`;
  return { summary, ...compare(applied, files), untracked: all.length - files.length };
}

function verifyCopy() {
  const [database, mode, command, source] = process.argv.slice(2);
  const list = readFileSync(0, "utf8");
  const applied = list
    ? list.split("\n").map((line) => {
        const space = line.lastIndexOf(" ");
        return { name: line.slice(0, space), hash: line.slice(space + 1) };
      })
    : [];
  const { summary, state, detail } = migrationStatus(applied);
  console.log(`database   ${database} (${mode}), migrations ${summary}`);
  if (state === "OK" || (state === "STALE" && command === "launch")) return 0;
  if (state === "STALE") {
    console.log(`           STALE: ${detail}: run 'launch' again to migrate`);
    return 1;
  }
  console.log(`           ${state}: ${detail}`);
  let again = `'launch' (with --empty if ${source} has them too)`;
  if (mode === "empty") again = "'launch --empty'";
  if (mode === "fresh") again = "'launch --fresh' (downloads the card data)";
  console.log(
    "           launch won't migrate this copy. To keep it, use a checkout that matches its history.",
  );
  console.log(`           For a new copy, run 'cleanup', then ${again}.`);
  return 1;
}

if (import.meta.main) {
  try {
    process.exitCode = verifyCopy();
  } catch (error) {
    console.error(error);
    console.error(
      "lcb-verify: couldn't read this checkout's migrations (Drizzle's error is above)",
    );
    process.exitCode = 1;
  }
}
