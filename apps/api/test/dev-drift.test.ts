import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { hasRealPostgres, openTestDatabase, type TestDatabase } from "./db";
import { gitFixtureEnv } from "./git-fixture";

const MASCOT = "src/app/LCB-mouth-mascot-(b&w).png";
const INPUT = "src/app/page.tsx";
const RESTARTS = [
  "systemctl --user restart lcb-player-api.service",
  "systemctl --user restart lcb-dev-assets.service",
];
const lastMigration = readdirSync("drizzle").sort().at(-1)!;
let dir: string;
let origin: string;
let checkout: string;
let env: NodeJS.ProcessEnv;

// One persistent tsx child runs dev-drift.ts repeatedly so we avoid ~55 cold Node+tsx boots.
const DRIVER = `
import { createInterface } from "node:readline";
const startCwd = process.cwd();
const toolUrl = process.env.TOOL;
const write = process.stdout.write.bind(process.stdout);
let said = [];
console.log = console.error = (...args) => said.push(args.join(" "));
let run = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { args, env } = JSON.parse(line);
  said = [];
  for (const key of Object.keys(process.env)) {
    if (!(key in env)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  process.chdir(startCwd);
  process.argv = [process.argv[0], "dev-drift.ts", ...args];
  process.exitCode = 0;
  try {
    await import(toolUrl + "?run=" + ++run);
  } finally {
    process.chdir(startCwd);
  }
  write(JSON.stringify({ code: process.exitCode ?? 0, out: said.join("\\n") + (said.length ? "\\n" : "") }) + "\\n");
}
process.exitCode = 0;`;

let driverDir: string;
let templateDir: string;
let templateOrigin: string;
let driverTool: {
  run(args: string[], callEnv: NodeJS.ProcessEnv): Promise<{ code: number; out: string }>;
  stop(): Promise<void>;
};

beforeAll(() => {
  driverDir = mkdtempSync(join(tmpdir(), "dev-drift-driver-"));
  const driverPath = join(driverDir, "driver.mjs");
  writeFileSync(driverPath, DRIVER);
  const child = spawn(process.execPath, ["--import", "tsx", driverPath], {
    env: {
      ...process.env,
      TOOL: pathToFileURL("src/tools/dev-drift.ts").href,
    },
  });
  const broken = text(child.stderr);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  driverTool = {
    async run(args, callEnv) {
      const cleanEnv: Record<string, string> = {};
      for (const [key, value] of Object.entries(callEnv)) {
        if (value !== undefined) cleanEnv[key] = value;
      }
      child.stdin.write(`${JSON.stringify({ args, env: cleanEnv })}\n`);
      const line = await lines.next();
      if (line.done) throw new Error(`The dev-drift driver stopped: ${await broken}`);
      return JSON.parse(line.value) as { code: number; out: string };
    },
    async stop() {
      child.stdin.end();
      if (child.exitCode === null) await once(child, "exit");
      rmSync(driverDir, { force: true, recursive: true });
      rmSync(templateDir, { force: true, recursive: true });
    },
  };

  // Build the origin + cloned checkout template (with all migrations) once instead of
  // running cpSync("drizzle") + git init/add/commit/clone before every test.
  templateDir = mkdtempSync(join(tmpdir(), "dev-drift-template-"));
  templateOrigin = join(templateDir, "origin");
  const templateCheckout = join(templateDir, "local checkout");
  const templateEnv = gitFixtureEnv();
  const templateGit = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, env: templateEnv, encoding: "utf8" }).trim();
  mkdirSync(join(templateOrigin, "src/app"), { recursive: true });
  mkdirSync(join(templateOrigin, "src/tools"));
  writeFileSync(join(templateOrigin, "src/tools/lcb-verify.sh"), "");
  writeFileSync(join(templateOrigin, INPUT), "first\n");
  writeFileSync(join(templateOrigin, ".gitignore"), ".next/\nnode_modules/\n");
  writeFileSync(
    join(templateOrigin, "bun.lock"),
    JSON.stringify({ workspaces: { "": { dependencies: { example: "1.0.0" } } } }),
  );
  writeFileSync(
    join(templateOrigin, "package.json"),
    JSON.stringify({
      scripts: {
        build: 'echo build >> "$CALLS" && mkdir -p .next && echo $$ > .next/BUILD_ID',
        "db:migrate": 'echo migrate >> "$CALLS" && echo "$DATABASE_URL" >&2 && exit 1',
        "searchd:publish": 'echo publish >> "$CALLS"',
      },
    }),
  );
  cpSync("drizzle", join(templateOrigin, "drizzle"), { recursive: true });
  templateGit(templateOrigin, "init", "-q", "-b", "main", "--template=");
  templateGit(templateOrigin, "add", "-A");
  templateGit(templateOrigin, "commit", "-qm", "change");
  templateGit(templateDir, "clone", "-q", "--template=", templateOrigin, templateCheckout);
  mkdirSync(join(templateCheckout, "node_modules/example"), { recursive: true });
  writeFileSync(join(templateCheckout, "node_modules/example/package.json"), '{"version":"1.0.0"}');
  writeFileSync(join(templateDir, "calls"), "");
  writeFileSync(
    join(templateDir, "systemctl"),
    '#!/bin/sh\nif [ "$2" = show ]; then echo "$SERVED"; exit; fi\necho "systemctl $*" >> "$CALLS"\n[ ! -e "$CALLS.fail" ]\n',
    { mode: 0o755 },
  );
});

afterAll(() => driverTool.stop());

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
}

function commit(cwd: string) {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "change");
  return git(cwd, "rev-parse", "HEAD");
}

async function drift(...args: string[]) {
  const result = await driverTool.run(["--checkout", checkout, ...args], env);
  if (env.DATABASE_URL) expect(result.out.includes(env.DATABASE_URL)).toBe(false);
  return result;
}

function driftSubprocess(...args: string[]) {
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "src/tools/dev-drift.ts", "--checkout", checkout, ...args],
    { encoding: "utf8", env },
  );
  const out = result.stdout + result.stderr;
  expect(result.error).toBeUndefined();
  if (env.DATABASE_URL) expect(out.includes(env.DATABASE_URL)).toBe(false);
  return { code: result.status, out };
}

function calls() {
  return readFileSync(join(dir, "calls"), "utf8").trim().split("\n").filter(Boolean);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dev-drift-"));
  cpSync(templateDir, dir, { recursive: true });
  origin = join(dir, "origin");
  checkout = join(dir, "local checkout");
  const gitConfig = join(checkout, ".git/config");
  writeFileSync(gitConfig, readFileSync(gitConfig, "utf8").replaceAll(templateOrigin, origin));
  env = {
    ...gitFixtureEnv(),
    LCB_SEARCH_SOCKET: "",
    CALLS: join(dir, "calls"),
    SERVED: checkout,
    PATH: `${dir}:${process.env.PATH}`,
  };
});

afterEach(() => rmSync(dir, { force: true, recursive: true }));

it.each(["unstaged", "staged"])(
  "leaves %s edits byte for byte when main is behind",
  async (stage) => {
    writeFileSync(join(origin, INPUT), "upstream\n");
    commit(origin);
    const local = Buffer.from([0, 255, 1, 10, 13]);
    writeFileSync(join(checkout, INPUT), local);
    if (stage === "staged") git(checkout, "add", INPUT);
    const before = git(checkout, "rev-parse", "HEAD");
    const { code, out } = await drift("--fix");
    expect(code, out).toBe(1);
    expect(out).toContain("1 behind");
    expect(out).toContain("tracked files modified");
    expect(git(checkout, "rev-parse", "HEAD")).toBe(before);
    expect(readFileSync(join(checkout, INPUT))).toEqual(local);
    expect(calls()).toEqual([]);
  },
);

it.each(["ahead", "other branch"])("refuses to repair a checkout on %s", async (reason) => {
  if (reason === "ahead") {
    appendFileSync(join(checkout, INPUT), "my change");
    commit(checkout);
  } else {
    git(checkout, "switch", "-qc", "feature");
  }
  const before = git(checkout, "rev-parse", "HEAD");
  const { code, out } = await drift("--fix");
  expect(code, out).toBe(1);
  expect(out).toContain(reason === "ahead" ? "1 ahead" : "feature");
  expect(out).toContain("Stopped");
  expect(git(checkout, "rev-parse", "HEAD")).toBe(before);
  expect(calls()).toEqual([]);
});

it("keeps an untracked file when the fast-forward would overwrite it", async () => {
  writeFileSync(join(origin, MASCOT), "remote");
  commit(origin);
  writeFileSync(join(checkout, MASCOT), "mine");
  const { code, out } = await drift("--fix");
  expect(code, out).toBe(1);
  expect(out).toContain(MASCOT);
  expect(readFileSync(join(checkout, MASCOT), "utf8")).toBe("mine");
  expect(calls()).toEqual([]);
});

function moveApi() {
  const api = join(origin, "apps/api");
  mkdirSync(api, { recursive: true });
  for (const path of ["src", "drizzle", "package.json"])
    renameSync(join(origin, path), join(api, path));
  writeFileSync(join(origin, "package.json"), "{}");
}

it("stops before fast-forwarding across an API move", async () => {
  const before = git(checkout, "rev-parse", "HEAD");
  moveApi();
  commit(origin);
  expect((await drift("--fix")).out).toContain("apps/api");
  expect(git(checkout, "rev-parse", "HEAD")).toBe(before);
  expect(calls()).toEqual([]);
});

it.each(["--no-fetch", "--fix"])(
  "stops %s in the wrong directory after an API move",
  async (flag) => {
    moveApi();
    commit(origin);
    git(checkout, "pull", "-q", "--ff-only");
    const moved = git(checkout, "rev-parse", "HEAD");
    writeFileSync(join(origin, "change"), "");
    commit(origin);
    const { code, out } = await drift(flag);
    expect(code, out).toBe(1);
    expect(out).toContain("apps/api");
    expect(out).not.toMatch(/Dependencies:|Migrations:|Build:/);
    expect(git(checkout, "rev-parse", "HEAD")).toBe(moved);
    expect(calls()).toEqual([]);
  },
);

it("reports untracked files across the repository from apps/api", async () => {
  moveApi();
  commit(origin);
  git(checkout, "pull", "-q", "--ff-only");
  const root = checkout;
  checkout = join(root, "apps/api");
  mkdirSync(join(root, "apps/web"));
  const paths = ["notes.txt", "apps/api/local file.txt", "apps/web/draft.tsx"];
  for (const path of paths) writeFileSync(join(root, path), "mine");
  writeFileSync(join(origin, "notes.txt"), "upstream");
  commit(origin);

  const { code, out } = await drift("--fix");
  expect(code, out).toBe(1);
  for (const path of paths) expect(out).toContain(`Untracked: "${path}"`);
  expect(out).not.toContain("node_modules");
  expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("mine");
  expect(calls()).toEqual([]);
});

it("never repairs against a cached remote", () => {
  // Runs as a standalone tsx subprocess to verify the CLI entrypoint end-to-end.
  const { code, out } = driftSubprocess("--no-fetch", "--fix");
  expect(code, out).toBe(1);
  expect(out).toContain("Use --no-fetch only for inspection");
  expect(calls()).toEqual([]);
});

it("never repairs against an unreachable remote", async () => {
  git(checkout, "remote", "set-url", "origin", join(dir, "missing"));
  const { code, out } = await drift("--fix");
  expect(code, out).toBe(1);
  expect(out).toContain("git fetch failed");
  expect(calls()).toEqual([]);
});

it("reports other checks when the database is unreachable without printing its address", async () => {
  env.DATABASE_URL = "postgresql://user:secret@localhost/db?host=/nonexistent";
  const { code, out } = await drift();
  expect(code, out).toBe(1);
  expect(out).not.toContain("secret");
  expect(out).toContain("Migrations: Could not");
  expect(out).toContain("Build: STALE");
});

describe.runIf(hasRealPostgres)("drift against the worker database", { timeout: 30_000 }, () => {
  let database: TestDatabase;
  beforeAll(async () => {
    database = await openTestDatabase();
  });
  afterAll(async () => {
    await database.close();
  });

  it("checks the moved API build against the repository commit, lockfile and both manifests", async () => {
    moveApi();
    mkdirSync(join(origin, "apps/api/data"));
    writeFileSync(join(origin, "apps/api/data/hidden-tags.json"), "[]");
    writeFileSync(
      join(origin, "bun.lock"),
      JSON.stringify({
        workspaces: {
          "": { dependencies: { example: "1.0.0" } },
          "apps/api": { dependencies: { example: "1.0.0", local: "2.0.0" } },
        },
      }),
    );
    const head = commit(origin);
    git(checkout, "pull", "-q", "--ff-only");
    const root = checkout;
    checkout = join(root, "apps/api");
    const local = join(checkout, "node_modules/local");
    mkdirSync(local, { recursive: true });
    writeFileSync(join(local, "package.json"), '{"version":"2.0.0"}');
    const fixed = await drift("--fix");
    expect(fixed.code, fixed.out).toBe(0);
    expect(readFileSync(join(checkout, ".next/lcb-dev-build"), "utf8")).toContain(head);
    expect(existsSync(join(root, ".next"))).toBe(false);
    expect((await drift("--no-fetch")).code).toBe(0);
    for (const path of [
      "bun.lock",
      "package.json",
      "apps/api/package.json",
      "apps/api/data/hidden-tags.json",
      "apps/api/" + INPUT,
    ]) {
      appendFileSync(join(root, path), "\n");
      expect((await drift("--no-fetch")).out, path).toContain("Build: STALE");
      git(root, "restore", path);
    }
    writeFileSync(join(local, "package.json"), '{"version":"1.0.0"}');
    expect((await drift("--no-fetch")).out).toContain("missing or mismatched: local");
    rmSync(join(root, "node_modules/example/package.json"));
    expect((await drift("--no-fetch")).out).toContain("missing or mismatched: example, local\n");
    expect(calls()).toEqual(["build"]);
  });

  it("fetches, fast-forwards, and rebuilds once without treating a local image as drift", async () => {
    writeFileSync(join(checkout, MASCOT), "mine");
    writeFileSync(join(origin, INPUT), "new\n");
    const next = commit(origin);
    const report = await drift();
    expect(report.code, report.out).toBe(1);
    expect(report.out).toContain("1 behind");
    expect(report.out).toContain("Build: STALE");
    expect(git(checkout, "rev-parse", "HEAD")).not.toBe(next);
    expect(calls()).toEqual([]);
    const fixed = await drift("--fix");
    expect(fixed.code, fixed.out).toBe(0);
    expect(git(checkout, "rev-parse", "HEAD")).toBe(next);
    for (const command of RESTARTS) expect(fixed.out).toContain(command);
    expect(readFileSync(join(checkout, MASCOT), "utf8")).toBe("mine");
    writeFileSync(join(checkout, MASCOT), "edited");
    for (const flags of [[], ["--fix"]]) {
      const clean = await drift(...flags);
      expect(clean.code, clean.out).toBe(0);
      expect(clean.out).toContain(MASCOT);
      expect(clean.out).toContain("Migrations: OK");
    }
    expect(readFileSync(join(checkout, MASCOT), "utf8")).toBe("edited");
    expect(calls()).toEqual(["build"]);
  });

  it("detects a different build ID, source edits, and a new commit with unchanged inputs", async () => {
    expect((await drift("--restart")).code).toBe(1);
    expect(calls()).toEqual([]);
    const fixed = await drift("--fix", "--restart");
    expect(fixed.code, fixed.out).toBe(0);
    expect(calls()).toEqual(["build", ...RESTARTS]);
    const id = join(checkout, ".next/BUILD_ID");
    const original = readFileSync(id);
    writeFileSync(id, "another build");
    expect((await drift()).out).toContain("Build: STALE");
    writeFileSync(id, original);
    appendFileSync(join(checkout, INPUT), "edit");
    expect((await drift()).out).toContain("Build: STALE");
    writeFileSync(join(checkout, INPUT), "first\n");
    writeFileSync(join(origin, "README.md"), "new commit");
    commit(origin);
    const next = await drift("--fix");
    expect(next.code, next.out).toBe(0);
    expect(calls()).toEqual(["build", ...RESTARTS, "build"]);
  });

  // Next.js builds every route file it finds, also one that nobody has added to Git, with
  // whatever it imports.
  it("detects a change to a new file that isn't in Git yet", async () => {
    const files = ["route.ts", "page.jsx", "list.mjs", "types.d.mts", "list.json", "page.css"].map(
      (name) => join(checkout, "src/app", name),
    );
    for (const file of files) writeFileSync(file, "first");
    await drift("--fix");
    expect((await drift()).out).toContain("Build: .next matches");
    for (const file of files) {
      writeFileSync(file, "second");
      expect((await drift()).out, file).toContain("Build: STALE");
      writeFileSync(file, "first");
    }
    rmSync(files[0]!);
    expect((await drift()).out).toContain("Build: STALE");
  });

  it("restarts both services on a retry after a restart failed, though the build is current", async () => {
    writeFileSync(join(dir, "calls.fail"), "");
    const failed = await drift("--fix", "--restart");
    expect(failed.code, failed.out).toBe(1);
    expect(calls()).toEqual(["build", RESTARTS[0]]);
    rmSync(join(dir, "calls.fail"));
    const retried = await drift("--fix", "--restart");
    expect(retried.code, retried.out).toBe(0);
    expect(calls()).toEqual(["build", RESTARTS[0], ...RESTARTS]);
  });

  it("refuses --restart before fixing anything when the services run from another checkout", async () => {
    env.SERVED = origin;
    const { code, out } = await drift("--fix", "--restart");
    expect(code, out).toBe(1);
    expect(out).toContain(
      `Services: lcb-player-api.service runs from ${origin}, not this checkout.`,
    );
    expect(calls()).toEqual([]);
    env.SERVED = checkout;
    const fixed = await drift("--fix", "--restart");
    expect(fixed.code, fixed.out).toBe(0);
    expect(calls()).toEqual(["build", ...RESTARTS]);
  });

  it("requires the locked workspace link alongside exact registry versions", async () => {
    const name = "@example/contracts";
    const workspace = join(origin, "packages/contracts");
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "package.json"), JSON.stringify({ name }));
    writeFileSync(
      join(origin, "bun.lock"),
      JSON.stringify({
        workspaces: {
          "": { dependencies: { example: "1.0.0" }, devDependencies: { [name]: "workspace:*" } },
          "packages/contracts": { name },
        },
      }),
    );
    commit(origin);
    git(checkout, "pull", "-q", "--ff-only");
    const installed = join(checkout, "node_modules", name);
    const target = join(checkout, "packages/contracts");
    const mismatch = `missing or mismatched: ${name}`;
    expect((await drift("--no-fetch")).out).toContain(mismatch);
    mkdirSync(join(checkout, "node_modules/@example"));
    symlinkSync(workspace, installed);
    expect((await drift("--no-fetch")).out).toContain(mismatch);
    rmSync(installed);
    symlinkSync(target, installed);
    const fixed = await drift("--fix");
    expect(fixed.code, fixed.out).toBe(0);
    expect(calls()).toEqual(["build"]);
    writeFileSync(join(checkout, "node_modules/example/package.json"), '{"version":"2.0.0"}');
    expect((await drift("--no-fetch")).out).toContain("missing or mismatched: example");
    writeFileSync(join(target, "package.json"), '{"name":"other"}');
    expect((await drift("--no-fetch")).out).toContain(name);
  });

  it("rechecks dependencies after a fast-forward and installs only on a mismatch", async () => {
    writeFileSync(
      join(origin, "bun.lock"),
      '{"workspaces":{"":{"dependencies":{"example":"2.0.0"}}}}',
    );
    commit(origin);
    writeFileSync(
      join(dir, "bun"),
      `#!/bin/sh
if [ "$1" != install ]; then PATH="${process.env.PATH}" exec bun "$@"; fi
echo "bun $*" >> "$CALLS"
echo '{"version":"2.0.0"}' > node_modules/example/package.json
`,
      { mode: 0o755 },
    );
    const fixed = await drift("--fix");
    expect(fixed.code, fixed.out).toBe(0);
    expect((await drift("--fix")).code).toBe(0);
    expect(calls()).toEqual(["bun install --frozen-lockfile", "build"]);
  });

  it.each(["CHANGED", "DIVERGED", "AHEAD"])(
    "stops before migration or build on %s",
    async (state) => {
      const folder = join(origin, "drizzle", lastMigration);
      if (state === "CHANGED") appendFileSync(join(folder, "migration.sql"), "-- changed\n");
      if (state === "DIVERGED") renameSync(folder, folder + "-renamed");
      if (state === "AHEAD") rmSync(folder, { recursive: true });
      commit(origin);
      const { code, out } = await drift("--fix");
      expect(code, out).toBe(1);
      expect(out).toContain(`Migrations: ${state}`);
      expect(out).toContain("matches the database history");
      expect(calls()).toEqual([]);
    },
  );

  it("attempts only STALE migrations and stops on failure without printing child output", () => {
    const folder = join(origin, "drizzle", "20990101000000_new");
    mkdirSync(folder);
    writeFileSync(join(folder, "migration.sql"), "SELECT 1;\n");
    commit(origin);
    // Run as a subprocess so raw child stderr is checked for leaked DATABASE_URL.
    const { code, out } = driftSubprocess("--fix", "--restart");
    expect(code, out).toBe(1);
    expect(out).toContain("Migrations: STALE 1 to apply");
    expect(out).toContain("npm run db:migrate failed. Run it yourself");
    expect(calls()).toEqual(["migrate"]);
    expect(existsSync(join(checkout, ".next"))).toBe(false);
  });

  it("ignores untracked SQL and refuses to apply it alongside a tracked migration", async () => {
    const local = join(checkout, "drizzle", "20990101000000_local");
    mkdirSync(local);
    writeFileSync(join(local, "migration.sql"), "SELECT 1;\n");
    const fixed = await drift("--fix");
    expect(fixed.code, fixed.out).toBe(0);
    expect(fixed.out).toContain("Migrations: OK");
    const incoming = join(origin, "drizzle", "20990102000000_new");
    mkdirSync(incoming);
    writeFileSync(join(incoming, "migration.sql"), "SELECT 2;\n");
    commit(origin);
    const blocked = await drift("--fix");
    expect(blocked.code, blocked.out).toBe(1);
    expect(blocked.out).toContain("Move untracked migrations");
    expect(calls()).toEqual(["build"]);
  });

  it("leaves publication to the operator and treats Postgres alone as current", async () => {
    await database.rows(sql`TRUNCATE search_publication, import_run`);
    try {
      await database.rows(sql`INSERT INTO search_publication VALUES (1, 8, 7, 7, repeat('a', 64))`);
      await database.rows(sql`INSERT INTO import_run
        (source, status, started_at, finished_at, search_revision, counts)
        VALUES ('test', 'succeeded', now(), now(), 8, '{}')`);
      const postgres = await drift("--fix");
      expect(postgres.code, postgres.out).toBe(0);
      expect(postgres.out).toContain("Nothing needs publishing");
      env.LCB_SEARCH_SOCKET = join(dir, "search.sock");
      const pending = await drift("--fix");
      expect(pending.code, pending.out).toBe(1);
      expect(pending.out).toContain("revision 8, published 7, 1 pending");
      expect(pending.out).toContain(
        'npm run searchd:publish -- --out "$LCB_SEARCH_SNAPSHOT" --socket "$LCB_SEARCH_SOCKET"',
      );
      await database.rows(sql`UPDATE search_publication SET published_revision = 8`);
      expect((await drift()).out).toContain("1 pending");
      await database.rows(
        sql`UPDATE search_publication SET generation = repeat('b', 64), published_revision = 8`,
      );
      const published = await drift();
      expect(published.code, published.out).toBe(0);
      expect(published.out).toContain("Search publication: OK");
      expect(calls()).toEqual(["build"]);
    } finally {
      await database.rows(sql`TRUNCATE search_publication, import_run`);
    }
  });
});
