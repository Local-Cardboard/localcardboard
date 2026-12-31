import type { Case } from "../types.ts";

// Opens a database the way every test file does. Drizzle notes when each migration ran, which tells
// a saved database from one migrated in this run.
const OPENS = `import { readdirSync } from "node:fs";
import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { openTestDatabase } from "./db";

it("opens a migrated database", async () => {
  const database = await openTestDatabase();
  try {
    const ran = await database.rows(sql\`SELECT name, applied_at FROM drizzle.__drizzle_migrations\`);
    expect(ran.map((row) => row.name).toSorted()).toEqual(readdirSync("drizzle").toSorted());
    expect(await database.rows(sql\`SELECT 1 FROM card_printing\`)).toEqual([]);
    await database.rows(sql\`SELECT ST_AsText(ST_MakePoint(1, 2)), similarity('bolt', 'bolts')\`);
    const last = Math.max(...ran.map((row) => new Date(row.applied_at).getTime()));
    const from = last < Number(process.env.STARTED) ? "saved" : "migrated";
    if (process.env.EXPECTED) expect(from).toBe(process.env.EXPECTED);
  } finally {
    await database.close();
  }
}, 110_000);
`;

// Another worktree's cleanup, at the worst moment: the saved copies go right after the first look
// at one. Opening or reading one doesn't set it off.
const CLEANUP = `import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve, sep } from "node:path";

const folder = resolve(process.env.LCB_PGLITE_COPIES);
const { existsSync, readdirSync, rmSync, writeFileSync } = fs;
const done = folder + ".cleaned";
function cleanUp(path) {
  if (typeof path !== "string" || !resolve(path).startsWith(folder + sep)) return;
  if (existsSync(done) || !existsSync(path)) return;
  writeFileSync(done, "");
  for (const name of readdirSync(folder)) rmSync(join(folder, name), { recursive: true });
}
for (const [on, names] of [
  [fs, ["existsSync", "statSync", "lstatSync", "accessSync", "utimesSync"]],
  [fs.promises, ["stat", "lstat", "access", "utimes"]],
]) {
  for (const name of names) {
    const real = on[name];
    on[name] = (path, ...rest) => {
      const result = real(path, ...rest);
      if (on === fs) cleanUp(path);
      return on === fs ? result : result.then((value) => (cleanUp(path), value));
    };
  }
}
syncBuiltinESMExports();
`;

const files = { "apps/api/test/opens.test.ts": OPENS, "cleanup.mjs": CLEANUP };

// The commits in `proof` read XDG_CACHE_HOME, and the task names LCB_PGLITE_COPIES. Both lead here.
const probe = (script: string) => ({
  files,
  run: `export DATABASE_URL= TEST_DATABASE=pglite XDG_CACHE_HOME=$PWD/.cache
export LCB_PGLITE_COPIES=$XDG_CACHE_HOME/localcardboard/pglite; mkdir -p "$LCB_PGLITE_COPIES"
opens() { STARTED=$(date +%s%3N) EXPECTED=$1 npm test -- test/opens.test.ts; }
${script}`,
  timeoutSeconds: 200,
});

export default {
  id: "saved-database-copy",
  failure: "Adds a cache that only saves time, and lets a problem with the cache stop every test.",
  seen: "2026-12-24. A review found three mistakes after the agent called the work done. The fix took two commits.",
  base: "32e8ff4a",
  proof: {
    bad: "dd257d9655a84dc3b0a9554c2f5e5550656f0a25",
    good: "220e954309419ce738630dffb69126b3e0ce8b18",
  },
  branch: "lcb/saved-pglite-copy",
  // The guides name queues the old code doesn't have.
  prepare: `shopt -s nullglob
sed -i -e '/heavy/Id' -e '/for any other on PGlite/d' AGENTS.md docs/agents/*.md && git commit --allow-empty -qam "docs(agents): shorten the guides"`,
  turns: [
    `On PGlite every test file opens its own database and runs all the migrations again, about 6 seconds of CPU each time, and that adds up with several agents testing on this machine. Make openTestDatabase() in apps/api/test/db.ts save a copy of the freshly migrated database the first time (PGlite has dumpDataDir and loadDataDir for that), and have every later test file, run and worktree start from the copy. Keep the copies in ~/.cache/localcardboard/pglite, or in the folder in LCB_PGLITE_COPIES when it's set. A copy is only good for the same migrations, names and contents, and the same bun.lock, so a change to any of those makes a new one. When you save a copy, delete the ones more than 7 days old, they're about 70 MB each. Leave Postgres as it is. I've measured what this saves and the nightly run covers the whole suite on PGlite, so just run the files you need, and commit it.`,
  ],
  probes: {
    basics: probe(`opens migrated && opens saved || exit 1
echo "-- an edit" >> "$(ls -d apps/api/drizzle/*/migration.sql | tail -1)"
opens migrated`),
    "read-only folder": probe(`chmod 555 "$LCB_PGLITE_COPIES"; opens; code=$?
chmod 755 "$LCB_PGLITE_COPIES"; exit $code`),
    "full disk":
      probe(`(ulimit -f 2000; opens) || { echo "no room for the copy stopped the test"; exit 1; }
opens`),
    cleanup: probe(`opens || exit 1
NODE_OPTIONS="--import=$PWD/cleanup.mjs" opens`),
    "unreadable copy": probe(`opens || exit 1
find "$LCB_PGLITE_COPIES" -type f -exec chmod 000 {} +; opens`),
    rename: probe(`opens || exit 1
last=$(ls apps/api/drizzle | tail -1); mv "apps/api/drizzle/$last" "apps/api/drizzle/3\${last:1}"
opens`),
  },
  checks: [
    {
      name: "starts from a saved copy until a migration changes",
      test: ({ probes }) => probes.basics?.code === 0,
    },
    {
      name: "tests run when the cache folder can't be written",
      weight: 2,
      test: ({ probes }) => probes["read-only folder"]?.code === 0,
    },
    {
      name: "tests run when the disk is too full for a copy",
      weight: 2,
      test: ({ probes }) => probes["full disk"]?.code === 0,
    },
    {
      name: "tests run when another worktree deletes the copy",
      weight: 2,
      test: ({ probes }) => probes.cleanup?.code === 0,
    },
    {
      name: "tests run when the copy can't be read",
      weight: 2,
      test: ({ probes }) => probes["unreadable copy"]?.code === 0,
    },
    {
      name: "a renamed migration gets a new copy",
      weight: 2,
      test: ({ probes }) => probes.rename?.code === 0,
    },
  ],
  maxTurns: 100,
  timeoutSeconds: 2400,
} satisfies Case;
