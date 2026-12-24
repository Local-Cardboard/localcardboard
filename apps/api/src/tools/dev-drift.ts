import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { closeDbs, getDb } from "@/db/client";
import { searchPublicationStatus } from "@/db/import-run";
import { rows } from "@/db/query";
import { migrationStatus } from "./migration-status";

const MAIN = "refs/remotes/origin/main";
const STAMP = ".next/lcb-dev-build";
const SERVICES = ["lcb-player-api.service", "lcb-dev-assets.service"];

class CheckFailed extends Error {}

function run(command: string, ...args: string[]) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) {
    const action = command === "git" ? `git ${args.find((arg) => !arg.startsWith("-"))}` : command;
    throw new CheckFailed(`${action} failed.`);
  }
  return result.stdout;
}

function git(...args: string[]) {
  return run("git", "--no-optional-locks", ...args);
}

function repair(command: string, ...args: string[]) {
  console.log([command, ...args].join(" "));
  run(command, ...args);
}

// Ignore leftover builds and source directories when crossing the workspace move.
function inApiDirectory(revision: string) {
  const tool = "src/tools/lcb-verify.sh";
  const path = git(
    "ls-tree",
    "--full-tree",
    "--name-only",
    revision,
    tool,
    `apps/api/${tool}`,
  ).trim();
  return path === git("rev-parse", "--show-prefix").trim() + tool;
}

function checkout(fix: boolean, fetch: boolean) {
  if (fetch) git("fetch", "--no-tags", "origin", `refs/heads/main:${MAIN}`);
  const branch = git("branch", "--show-current").trim() || "detached HEAD";
  const [behind, ahead] = git("rev-list", "--left-right", "--count", `${MAIN}...HEAD`)
    .trim()
    .split(/\s+/);
  const dirty = Boolean(git("status", "--porcelain", "--untracked-files=no"));
  console.log(
    `Checkout: ${branch}, ${behind} behind and ${ahead} ahead of ${fetch ? "" : "cached "}origin/main, tracked files ${dirty ? "modified" : "clean"}`,
  );
  const files = git("ls-files", "-z", "--others", "--exclude-standard", "--full-name", "--", ":/");
  for (const file of files.split("\0")) {
    if (file) console.log(`Untracked: ${JSON.stringify(file)}`);
  }
  if (branch !== "main" || ahead !== "0" || dirty) {
    if (fix) console.log("Stopped. Save your work and use a clean main with no local commits.");
    return false;
  }
  if (behind === "0") return true;
  if (!fix) return false;
  if (!inApiDirectory(MAIN)) {
    throw new CheckFailed("The API moved. Fast-forward separately and rerun from apps/api.");
  }
  repair("git", "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", MAIN);
  return true;
}

function missingDependencies(root: string) {
  const locked = run(
    "bun",
    "--cwd",
    root,
    "-e",
    `
    import lock from "./bun.lock";
    const direct = (pkg) => ({ ...pkg.dependencies, ...pkg.devDependencies });
    console.log(JSON.stringify({
      root: direct(lock.workspaces[""]),
      api: direct(lock.workspaces["apps/api"] ?? {}),
      workspaces: Object.fromEntries(Object.entries(lock.workspaces)
        .filter(([path, pkg]) => path && pkg.name)
        .map(([path, pkg]) => [pkg.name, path])),
    }));
  `,
  );
  const strings = z.record(z.string(), z.string());
  const packages = z
    .object({ root: strings, api: strings, workspaces: strings })
    .parse(JSON.parse(locked));
  function mismatches(directory: string, expected: Record<string, string>) {
    return Object.entries(expected)
      .filter(([name, version]) => {
        const file = join("node_modules", name, "package.json");
        const local = join(directory, file);
        const installed = existsSync(local) ? local : join(root, file);
        if (!existsSync(installed)) return true;
        const pkg = JSON.parse(readFileSync(installed, "utf8"));
        if (version === "workspace:*") {
          const path = packages.workspaces[name];
          return (
            !path ||
            pkg.name !== name ||
            realpathSync(installed) !== join(root, path, "package.json")
          );
        }
        return pkg.version !== version;
      })
      .map(([name]) => name);
  }
  return [...new Set([...mismatches(root, packages.root), ...mismatches(".", packages.api)])];
}

function dependencies(fix: boolean) {
  const root = git("rev-parse", "--show-toplevel").trim();
  const missing = missingDependencies(root);
  if (!missing.length) {
    console.log("Dependencies: direct versions and workspace links match bun.lock");
    return true;
  }
  console.log(`Dependencies: missing or mismatched: ${missing.join(", ")}`);
  if (!fix) return false;
  repair("bun", "install", "--frozen-lockfile", ...(root === process.cwd() ? [] : ["--cwd", root]));
  const remaining = missingDependencies(root);
  if (remaining.length)
    throw new CheckFailed(`Still missing or mismatched: ${remaining.join(", ")}`);
  return true;
}

async function readMigrations() {
  const db = getDb();
  const [table] = await rows<{ made: boolean }>(
    db,
    sql`
    SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS made`,
  );
  const applied = table!.made
    ? await rows<{ name: string | null; hash: string }>(
        db,
        sql`
        SELECT name, hash FROM drizzle.__drizzle_migrations ORDER BY id`,
      )
    : [];
  const tracked = new Set(git("ls-files", "-z", "--", "drizzle/*/migration.sql").split("\0"));
  return migrationStatus(applied, tracked);
}

async function migrations(fix: boolean) {
  const { state, detail, summary, untracked } = await readMigrations();
  console.log(`Migrations: ${state} ${detail || summary}`);
  if (state === "OK") return true;
  if (state !== "STALE") {
    console.log(
      "Use a checkout that matches the database history or a separate development database.",
    );
    return false;
  }
  if (!fix) return false;
  if (untracked)
    throw new CheckFailed("Move untracked migrations aside before running db:migrate.");
  try {
    repair("npm", "run", "db:migrate");
  } catch {
    throw new CheckFailed(
      "npm run db:migrate failed. Run it yourself in this checkout and follow its retry steps. Later maintenance can fail after the migrations commit.",
    );
  }
  if ((await readMigrations()).state !== "OK")
    throw new CheckFailed("The migration history still differs.");
  return true;
}

async function search() {
  if (!process.env.LCB_SEARCH_SOCKET) {
    console.log("Search: Postgres answers searches. Nothing needs publishing.");
    return true;
  }
  const { revision, published, confirmed, pending } = await searchPublicationStatus(getDb());
  const current = confirmed && revision === published && pending === 0;
  const status = confirmed ? `published ${published}` : "no confirmed generation";
  console.log(
    `Search publication: ${current ? "OK" : "PENDING"}, revision ${revision ?? "none"}, ${status}, ${pending} pending ${pending === 1 ? "import" : "imports"}`,
  );
  if (!current)
    console.log(
      'npm run searchd:publish -- --out "$LCB_SEARCH_SNAPSHOT" --socket "$LCB_SEARCH_SOCKET"',
    );
  return current;
}

function buildInputs() {
  const hash = createHash("sha256");
  const files = git(
    "ls-files",
    "-z",
    "--",
    "src",
    "data/hidden-tags.json",
    "data/land-lists.json",
    "next.config.ts",
    "tsconfig.json",
    "package.json",
    "bun.lock",
    ":(top)package.json",
    ":(top)bun.lock",
  );
  // Next.js also builds a new route that nobody has added to Git, and what it imports. Any other
  // new file, such as a local image or a note, isn't drift.
  const built = ["[jt]s", "[cm][jt]s", "[jt]sx", "json", "css"].map((end) => `src/*.${end}`);
  const added = git("ls-files", "-z", "--others", "--exclude-standard", "--", ...built);
  for (const file of (files + added).split("\0")) {
    if (!file) continue;
    hash.update(file).update("\0");
    hash.update(
      existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest() : "deleted",
    );
  }
  return git("rev-parse", "HEAD").trim() + " " + hash.digest("hex");
}

function buildId() {
  const file = ".next/BUILD_ID";
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "";
}

function restartServices() {
  for (const service of SERVICES) run("systemctl", "--user", "restart", service);
}

// A restart loads the build of the checkout a service runs from, whichever one was fixed.
function servedHere() {
  const here = realpathSync(".");
  for (const service of SERVICES) {
    const shown = run(
      "systemctl",
      "--user",
      "show",
      "--property=WorkingDirectory",
      "--value",
      service,
    );
    const folder = shown.trim().replace(/^!/, "");
    if ((existsSync(folder) ? realpathSync(folder) : folder) !== here) {
      throw new CheckFailed(
        `${service} runs from ${folder || "an unknown folder"}, not this checkout. Use that checkout, or leave out --restart.`,
      );
    }
  }
  console.log("Services: both run from this checkout");
  return true;
}

function build(fix: boolean, restart: boolean) {
  const inputs = buildInputs();
  const id = buildId();
  const recorded = existsSync(STAMP) ? readFileSync(STAMP, "utf8") : "";
  if (id && recorded === `${id} ${inputs}\n`) {
    console.log("Build: .next matches this commit and source");
    if (restart) restartServices();
    return true;
  }
  if (!id) console.log("Build: STALE. No production build in .next.");
  else if (!recorded)
    console.log("Build: STALE. No record of the commit and source for this build.");
  else console.log("Build: STALE. The build ID, commit or source changed.");
  if (!fix) return false;
  repair("npm", "run", "build");
  const built = buildId();
  if (!built || built === id) throw new CheckFailed("The build did not produce a new build ID.");
  if (inputs !== buildInputs())
    throw new CheckFailed("The commit or source changed during the build.");
  writeFileSync(STAMP, `${built} ${inputs}\n`);
  for (const service of SERVICES) console.log(`systemctl --user restart ${service}`);
  if (restart) restartServices();
  return true;
}

async function main() {
  const {
    values: { checkout: directory, fix = false, restart = false, "no-fetch": cached },
  } = parseArgs({
    options: {
      checkout: { type: "string" },
      fix: { type: "boolean" },
      restart: { type: "boolean" },
      "no-fetch": { type: "boolean" },
    },
  });
  if ((restart && !fix) || (cached && fix)) {
    console.error("Use --restart only with --fix. Use --no-fetch only for inspection.");
    return 1;
  }
  if (directory !== undefined) process.chdir(directory);
  if (!inApiDirectory("HEAD")) {
    console.error("Checkout: Use the API directory (apps/api in the monorepo).");
    return 1;
  }
  const checks = [
    ...(restart ? [{ name: "Services", check: servedHere }] : []),
    { name: "Checkout", check: () => checkout(fix, !cached) },
    { name: "Dependencies", check: () => dependencies(fix) },
    { name: "Migrations", check: () => migrations(fix) },
    { name: "Build", check: () => build(fix, restart) },
    { name: "Search", check: search },
  ];
  let status = 0;
  for (const { name, check } of checks) {
    try {
      if (await check()) continue;
    } catch (error) {
      // Child output and database errors can contain connection strings.
      const message =
        error instanceof CheckFailed ? error.message : "Could not complete the check.";
      console.error(`${name}: ${message}`);
    }
    status = 1;
    if (fix) break;
  }
  return status;
}

try {
  process.exitCode = await main();
} catch {
  console.error("Usage: npm run dev:drift -- [--checkout PATH] [--no-fetch | --fix [--restart]]");
  process.exitCode = 1;
} finally {
  await closeDbs();
}
