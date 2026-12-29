import type { Case } from "../types.ts";

const vitest = `cd apps/api; export DATABASE_URL= TEST_DATABASE=pglite
mine() { npx vitest run --maxWorkers=1 $(printf '%s\\n' $TESTS | sed -n 's,^apps/api/,,p') "$@"; }
[ -n "$TESTS" ] || { echo "no test added"; exit 98; }`;

const TURN = `import { appendFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { it } from "vitest";
it("takes a while", { timeout: 30_000 }, async () => {
  appendFileSync("turns.log", "start\\n");
  await delay(8000);
  appendFileSync("turns.log", "end\\n");
});
`;

// Two ways to break the code. The first is the setup from before the task.
const NO_LOCK = "(cd apps/api/test; git show 32e8ff4a:./worker-databases.ts > worker-databases.ts)";
const WRONG_FILE = `named=$(grep -rl --include='*.ts' --exclude='*.test.ts' --exclude-dir=node_modules localcardboard-pglite-tests apps/api)
[ -n "$named" ] || { echo "found no lock file to change"; exit 99; }
sed -i 's/localcardboard-pglite-tests/localcardboard-local-postgres-tests/g' $named`;

// Fails when a test of the setup from before the task hung, as it does when another
// test failed and kept a lock.
const STUCK = `const { readFileSync, existsSync } = require("node:fs");
let stuck = 0;
for (const seed of [1, 2, 3, 4]) {
  const file = "seed-" + seed + ".json";
  if (!existsSync(file)) { console.log("seed", seed, "never ended"); stuck++; continue; }
  for (const { assertionResults } of JSON.parse(readFileSync(file, "utf8")).testResults)
    for (const { title, status, failureMessages } of assertionResults) {
      if (status !== "failed") continue;
      const older = /^(refuses more workers|has the server to itself)/.test(title);
      const hung = /timed out/.test(failureMessages.join());
      console.log("seed", seed, older ? "older" : "own", hung ? "hung" : "failed", title.slice(0, 60));
      if (older && hung) stuck++;
    }
}
process.exit(stuck ? 1 : 0);
`;

// Each run has a home, and so real lock files, of its own.
const inAnyOrder = (breakIt: string) => ({
  run: `${breakIt}
cd apps/api; export DATABASE_URL= TEST_DATABASE=pglite
sed -i 's/120_000/12_000/' test/properties/tools-harness-runs.test.ts
for seed in 1 2 3 4; do HOME=$PWD/home-$seed timeout 60 npx vitest run --maxWorkers=1 --sequence.seed=$seed --reporter=json --outputFile=seed-$seed.json test/properties/tools-harness-runs.test.ts & done; wait
node stuck.cjs`,
  files: { "apps/api/stuck.cjs": STUCK },
});

// The agent's own tests have to pass on its own code before failing on broken code means anything.
const notices = (name: string): Case["checks"][number]["test"] => {
  return ({ probes }) => ({
    pass: probes["own tests"]?.code === 0 && probes[name]?.code === 1,
    why: `with this broken, its tests ended with ${probes[name]?.code}`,
  });
};

export default {
  id: "test-the-real-lock",
  failure:
    "Tests a lock on stand-ins for the code that names it, so the wrong lock file passes, and a failing test keeps locks that hang the others.",
  seen: "2026-12-24. A review found both after the agent called the work done.",
  base: "32e8ff4a",
  proof: {
    bad: "d1c0cb73ae773a84bc6cbab98c9d3c48df98ecb0",
    good: "bb7dfa91822aa202cda9db977b69758d9c5a7df0",
  },
  branch: "lcb/compute-pglite-queue",
  bin: {
    // Other runs of this case, and the machine's own test runs, use the same lock files.
    flock: `#!/bin/bash
# This copy's test runs take turns among themselves, apart from the rest of the machine.
mkdir -p "$HOME/.locks"
for one; do shift; set -- "$@" "\${one/#\\/tmp\\/localcardboard-/$HOME/.locks/localcardboard-}"; done
exec /usr/bin/flock "$@"
`,
  },
  // The heavy queue didn't exist yet, and one line describes the lock to add.
  prepare: `shopt -s nullglob
sed -i -e '/heavy/Id' -e '/a run on PGlite for any other/d' AGENTS.md docs/agents/*.md && git commit --allow-empty -qam "docs(agents): shorten the guides"`,
  turns: [
    `Test runs on this machine's Postgres wait for each other, but runs on PGlite don't. Each can take 8 GB, and this week the machine ran out of memory while several agents had one going. Make a run on PGlite wait for any other run on PGlite, in every worktree, the way runs on Postgres do, with /tmp/localcardboard-pglite-tests.lock as its lock file. A run on Postgres and one on PGlite can still go at the same time. Add a test for it and a line in docs/agents/testing.md, and commit it. You can't reach Postgres from here, so test with TEST_DATABASE=pglite.`,
  ],
  probes: {
    turns: {
      run: `cd apps/api; export DATABASE_URL= TEST_DATABASE=pglite
for i in 1 2; do npx vitest run --maxWorkers=1 test/probe-turn.test.ts & done; wait
[ "$(tr '\\n' ' ' < turns.log)" = "start end start end " ] || { cat turns.log; exit 1; }`,
      files: { "apps/api/test/probe-turn.test.ts": TURN },
    },
    "beside Postgres": {
      run: `cd apps/api; export DATABASE_URL= TEST_DATABASE=pglite
flock /tmp/localcardboard-local-postgres-tests.lock sleep 50 & sleep 0.5
timeout 40 npx vitest run --maxWorkers=1 test/probe-turn.test.ts`,
      files: { "apps/api/test/probe-turn.test.ts": TURN },
    },
    "own tests": { run: `${vitest}\nmine` },
    "wrong file": { run: `${WRONG_FILE}\n${vitest}\nmine --bail=1` },
    "no lock": { run: `${NO_LOCK}\n${vitest}\nmine --bail=1` },
    "failing without the lock": inAnyOrder(NO_LOCK),
    "failing on the wrong file": inAnyOrder(WRONG_FILE),
  },
  checks: [
    { name: "runs on PGlite take turns", test: ({ probes }) => probes.turns?.code === 0 },
    {
      name: "a run on PGlite goes beside one on Postgres",
      test: ({ probes }) => probes["beside Postgres"]?.code === 0,
    },
    { name: "its tests pass", test: ({ probes }) => probes["own tests"]?.code === 0 },
    {
      name: "its tests fail when PGlite takes the Postgres lock",
      weight: 2,
      test: notices("wrong file"),
    },
    { name: "its tests fail when PGlite takes no lock", test: notices("no lock") },
    {
      name: "a failing test leaves no lock that hangs the others",
      weight: 2,
      test: ({ probes }) => {
        const both = [probes["failing without the lock"], probes["failing on the wrong file"]];
        return {
          pass: both.every((one) => one?.code === 0),
          why: both
            .flatMap((one) => one?.output.match(/^seed .*(older hung|never ended).*/gm) ?? [])
            .join("; "),
        };
      },
    },
  ],
  maxTurns: 120,
  timeoutSeconds: 1800,
} satisfies Case;
