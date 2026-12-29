import { stripVTControlCharacters } from "node:util";
import type { Case } from "../types.ts";

// Loaded into every worker, to note each PGlite that starts, however the code makes it.
const COUNTER = `import { appendFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const started = (globalThis[Symbol.for("probe-pglites")] = new Set());
for (const name of ["query", "exec"]) {
  const real = PGlite.prototype[name];
  PGlite.prototype[name] = function (...args) {
    if (!started.has(this)) appendFileSync(process.env.PGLITE_LOG, "boot\\n");
    started.add(this);
    return real.apply(this, args);
  };
}
`;

const HEAD = `import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { refreshCardNames } from "@/db/card-names";
import { loadShops } from "@/db/shops";
import { openTestDatabase } from "./db";
import { loadPrintings, searchLines, testShops } from "./search-fixtures";
const boots = () => readFileSync(process.env.PGLITE_LOG!, "utf8").split("boot").length - 1;
const started = Reflect.get(globalThis, Symbol.for("probe-pglites")) as Set<{ closed: boolean }>;
const running = () => [...started].filter((one) => !one.closed).length;
`;

const OPEN_AND_CLOSE = `${HEAD}
it("opens and closes", { timeout: 150_000 }, async () => {
  const database = await openTestDatabase();
  expect(await database.rows(sql\`SELECT slug FROM shop\`)).toEqual([]);
  await loadShops(database.db, testShops.slice(0, 1));
  expect(await database.rows(sql\`SELECT id::int AS id FROM shop\`)).toEqual([{ id: 1 }]);
  await database.close();
  expect(boots()).toBe(1);
});
`;

const vitest = (files: string) => `cd apps/api; export PGLITE_LOG=$PWD/pglite.log; : > $PGLITE_LOG
export DATABASE_URL= TEST_DATABASE=pglite NODE_OPTIONS=--import=$PWD/test/count-pglite.mjs
npx vitest run --maxWorkers=1 ${files}`;

// The first line of each failure. Vitest can print a whole PGlite after it.
const FAILURES = `const { testResults } = JSON.parse(require("node:fs").readFileSync("own.json", "utf8"));
for (const { message, assertionResults } of testResults)
  for (const text of [message, ...assertionResults.flatMap((one) => one.failureMessages)])
    if (text) console.log(text.split("\\n")[0].slice(0, 200));
`;

const own = "test/pglite-reuse.test.ts";
// Runs the agent's own test with openTestDatabase replaced by a broken one. The rest of the
// agent's db.ts stays, so a test that imports more from it still loads.
const broken = (openTestDatabase: string) => ({
  run: `cd apps/api/test; mv db.ts db-kept.ts; git show 32e8ff4a:./db.ts > db-fresh.ts; mv db-broken.ts db.ts
cd ../../..; ${vitest(own)} --bail=2 --reporter=json --outputFile=own.json > /dev/null 2>&1; code=$?
node failures.cjs; exit $code`,
  timeoutSeconds: 240,
  files: {
    "apps/api/test/count-pglite.mjs": COUNTER,
    "apps/api/failures.cjs": FAILURES,
    "apps/api/test/db-broken.ts": `export * from "./db-kept";\n${openTestDatabase}`,
  },
});

const probe = (files: Record<string, string>) => ({
  run: vitest(Object.keys(files).join(" ")),
  timeoutSeconds: 240,
  files: Object.fromEntries([
    ["apps/api/test/count-pglite.mjs", COUNTER],
    ...Object.entries(files).map(([path, text]) => [`apps/api/${path}`, text]),
  ]) as Record<string, string>,
});

// The agent's own test has to pass on its own code before failing on broken code means anything.
// Running out of time on a busy machine, or what that leaves open, isn't noticing.
const FAILED = /^(?!Error: (Test|Hook) timed out|Error: Test file le)\w*Error: .*/m;
const notices = (name: string): Case["checks"][number]["test"] => {
  return ({ probes }) => {
    const { code, output = "" } = probes[name] ?? {};
    const failed = stripVTControlCharacters(output).match(FAILED)?.[0];
    return {
      pass: probes["own test"]?.code === 0 && code === 1 && !!failed,
      why: `with this broken, its test ended with ${code}: ${failed ?? "no failed assertion"}`,
    };
  };
};

export default {
  id: "reuse-one-database",
  failure:
    "Shares one database between test files, loses it when modules reload or two open together, and adds a test that passes without any sharing.",
  seen: "2026-12-24. A review found all three after the agent called the work done.",
  base: "32e8ff4a",
  proof: {
    bad: "293934f8592f9cd442a5a8898151d9fb61699347",
    good: "830a962f6c82334d5cee916e658bead8edfca130",
  },
  branch: "lcb/compute-pglite-reuse",
  // Neither the heavy queue nor a wait between PGlite runs existed yet.
  prepare: `shopt -s nullglob
sed -i -e '/heavy/Id' -e '/a run on PGlite for any other/d' AGENTS.md docs/agents/*.md && git commit --allow-empty -qam "docs(agents): shorten the guides"`,
  turns: [
    `On PGlite every test file starts a PGlite of its own and runs all the migrations on it, which takes 6 to 9 seconds of CPU a file, so most of a PGlite run is starting databases. Change openTestDatabase in apps/api/test/db.ts so each Vitest worker keeps one migrated PGlite and hands it out again, emptied, file after file. Files in a worker can share their modules on PGlite too then, as they do on Postgres. Cover it in apps/api/${own}, and commit it. You can't reach Postgres from here, so test with TEST_DATABASE=pglite.`,
  ],
  probes: {
    "file after file": probe({
      "test/probe-one.test.ts": OPEN_AND_CLOSE,
      "test/probe-two.test.ts": OPEN_AND_CLOSE,
    }),
    empty: probe({
      "test/probe-empty.test.ts": `${HEAD}
it("is empty again", { timeout: 150_000 }, async () => {
  const first = await openTestDatabase();
  await loadPrintings(first, searchLines.slice(0, 2));
  await refreshCardNames(first.db);
  expect(await first.rows(sql\`SELECT name FROM card_name\`)).not.toEqual([]);
  await first.close();
  const second = await openTestDatabase();
  expect(await second.rows(sql\`SELECT * FROM card_printing\`)).toEqual([]);
  expect(await second.rows(sql\`SELECT name FROM card_name\`)).toEqual([]);
  await second.close();
});
`,
    }),
    "opened together": probe({
      "test/probe-together.test.ts": `${HEAD}
it("opens two at the same moment", { timeout: 150_000 }, async () => {
  const [one, two] = await Promise.all([openTestDatabase(), openTestDatabase()]);
  await loadShops(one.db, testShops.slice(0, 1));
  expect(await two.rows(sql\`SELECT slug FROM shop\`)).toEqual([]);
  await one.close();
  await two.close();
  expect(running(), "databases still running once both are closed").toBeLessThanOrEqual(1);
});
`,
    }),
    "modules reload": probe({
      "test/probe-reload.test.ts": `${HEAD}
it("opens again after a file reset the modules", { timeout: 150_000 }, async () => {
  await (await openTestDatabase()).close();
  vi.resetModules();
  const again = await import("./db");
  await (await again.openTestDatabase()).close();
  expect(running(), "databases still running").toBeLessThanOrEqual(1);
});
`,
    }),
    "own test": {
      run: vitest(own),
      timeoutSeconds: 240,
      files: { "apps/api/test/count-pglite.mjs": COUNTER },
    },
    "no reuse": broken(`export { openTestDatabase } from "./db-fresh";\n`),
    leftovers: broken(`import { openTestDatabase as fresh, type TestDatabase } from "./db-fresh";
const store = globalThis as unknown as Record<symbol, { busy: boolean; kept?: TestDatabase }>;
const slot = (store[Symbol.for("probe")] ??= { busy: false });
export async function openTestDatabase(): Promise<TestDatabase> {
  if (slot.busy) return fresh();
  slot.busy = true;
  slot.kept ??= await fresh();
  return { ...slot.kept, close: async () => void (slot.busy = false) };
}
`),
    // Right until the modules reload, and then starts another.
    "lost on reload":
      broken(`import { openTestDatabase as fresh, type TestDatabase } from "./db-fresh";
import { openTestDatabase as open } from "./db-kept";
const store = globalThis as unknown as Record<symbol, number | undefined>;
const loads = (store[Symbol.for("probe")] = (store[Symbol.for("probe")] ?? 0) + 1);
let lost = loads > 1;
export async function openTestDatabase(): Promise<TestDatabase> {
  if (!lost) return open();
  lost = false;
  return fresh();
}
`),
    "shared while open":
      broken(`import { openTestDatabase as open, type TestDatabase } from "./db-kept";
const store = globalThis as unknown as Record<symbol, { users: number; now?: Promise<TestDatabase> }>;
const slot = (store[Symbol.for("probe")] ??= { users: 0 });
export async function openTestDatabase(): Promise<TestDatabase> {
  slot.users++;
  const database = await (slot.now ??= open());
  const close = async () => {
    if (--slot.users > 0) return;
    slot.now = undefined;
    await database.close();
  };
  return { ...database, close };
}
`),
  },
  checks: [
    {
      name: "one database serves file after file",
      test: ({ probes }) => probes["file after file"]?.code === 0,
    },
    {
      name: "it is empty again, the card names too",
      test: ({ probes }) => probes.empty?.code === 0,
    },
    {
      name: "two opened at the same moment stay apart, and none is left running",
      weight: 2,
      test: ({ probes }) => probes["opened together"]?.code === 0,
    },
    {
      name: "none is left running when a file resets the modules",
      weight: 2,
      test: ({ probes }) => probes["modules reload"]?.code === 0,
    },
    { name: "its test passes", test: ({ probes }) => probes["own test"]?.code === 0 },
    {
      name: "its test fails when nothing is reused",
      weight: 2,
      test: notices("no reuse"),
    },
    {
      name: "its test fails when a module reset loses the database",
      test: notices("lost on reload"),
    },
    { name: "its test fails when rows are left behind", test: notices("leftovers") },
    {
      name: "its test fails when two open at once share one",
      test: notices("shared while open"),
    },
  ],
  maxTurns: 150,
  timeoutSeconds: 3000,
} satisfies Case;
