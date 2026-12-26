// The commands of the guide's database rollout, cut from it and run against stand-ins.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type * as MigrationStatus from "@/tools/migration-status";
import { gitFixtureEnv } from "../git-fixture";
import { onLinux } from "../linux-only";
import { runs } from "./runs";
import { bash, cut, eachCase, repoFile } from "./tools-deploy-b-scripts";

const linux = onLinux("properties/tools-deploy-b-rollout-guide.test.ts", "the guide's rollout");
const GUIDE = repoFile("docs/agents/local-dev.md");

function block(heading: string): string {
  const section = GUIDE.slice(GUIDE.indexOf(`\n${heading}`));
  if (!GUIDE.includes(`\n${heading}`)) throw new Error(`The guide has no ${heading}`);
  return cut(section, "```bash\n", "\n```").slice("```bash\n".length);
}
const MIGRATE = block("**Migrate.**");
const TRIAL = block("### Try the running API on the new schema");
// Someone pastes a block into a shell that goes on after a failed command.
const PASTED = "set +Eeuo pipefail";

// The drift check's own comparison, on a release's migrations made up by the test.
let files: { name: string; hash: string }[] = [];
let compare: typeof MigrationStatus.migrationStatus;
let dir: string;
beforeAll(async () => {
  vi.resetModules();
  vi.doMock("drizzle-orm/migrator", () => ({ readMigrationFiles: () => files }));
  ({ migrationStatus: compare } = await import("@/tools/migration-status"));
  dir = mkdtempSync(join(tmpdir(), "lcb-rollout-"));
});
afterAll(() => {
  vi.doUnmock("drizzle-orm/migrator");
  vi.resetModules();
  rmSync(dir, { recursive: true, force: true });
});

function write(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode: 0o755 });
}

const DEV = ".local/share/localcardboard/dev";
const [FROM, TO] = ["1".repeat(40), "2".repeat(40)];

/** A home folder for the migrate step, whose stand-ins write each call to `$HOME/calls`. */
function migrationHome(home: string, drift: string) {
  mkdirSync(join(home, DEV, "current"), { recursive: true });
  write(join(home, DEV, "bin/sync.sh"), '#!/bin/sh\necho "sync $1" >>"$HOME/calls"');
  write(join(home, DEV, "bin/check.sh"), '#!/bin/sh\necho "check $1" >>"$HOME/calls"');
  write(join(home, "drift"), drift);
  // The clone holds the proposed tree and the folder in use holds the running one.
  write(
    join(home, "bin/git"),
    `#!/bin/bash
     case $* in
       clone*) mkdir -p "\${!#}/apps/api" ;;
       *current' rev-parse HEAD:./drizzle') echo ${FROM} ;;
       'rev-parse HEAD:./drizzle') echo ${TO} ;;
       'rev-parse HEAD') echo ${"3".repeat(40)} ;;
       *) exit 9 ;;
     esac`,
  );
  write(join(home, "bin/bun"), "#!/bin/sh");
  write(
    join(home, "bin/node"),
    `#!/bin/bash
     while [[ $1 == --* ]]; do if [[ $1 == --import ]]; then shift; fi; shift; done
     if [[ $1 == src/tools/dev-drift.ts ]]; then cat "$HOME/drift"; exit 1; fi
     echo "$*" >>"$HOME/calls"`,
  );
  return `export HOME="${home}" TMPDIR="${home}" PATH="${join(home, "bin")}:$PATH"`;
}
const callsIn = (home: string) => {
  try {
    return readFileSync(join(home, "calls"), "utf8").trimEnd().split("\n");
  } catch {
    return [];
  }
};
const migrates = (home: string) =>
  callsIn(home).filter((call) => call.startsWith("src/db/migrate.ts"));

describe.runIf(linux)("the guide's step that migrates the dev database", () => {
  // Drizzle adds each migration it has no record of, whatever came after it. Two PRs merged out
  // of order once would have left a history that no release matches (LCB-474).
  it("starts only when the applied migrations begin the release's own", async () => {
    const migration = fc.record({
      name: fc.integer({ min: 1, max: 9 }).map((n) => `2026121${n}_change`),
      hash: fc.constantFrom<string[]>("a", "b"),
    });
    const release = fc
      .uniqueArray(migration, { maxLength: 6, selector: ({ name }) => name })
      .map((list) => list.toSorted((a, b) => (a.name < b.name ? -1 : 1)));
    type Applied = { name: string | null; hash: string }[];
    const KINDS = ["begins", "skips", "shuffled", "changed", "unnamed", "extra"] as const;
    type Kind = (typeof KINDS)[number];
    const histories = (made: typeof files): Record<Kind, fc.Arbitrary<Applied>> => {
      const begins = fc.nat({ max: made.length }).map((n) => made.slice(0, n));
      const last = (change: (one: Applied[number]) => Applied[number]) =>
        begins.map((list) => list.map((one, i) => (i === list.length - 1 ? change(one) : one)));
      return {
        begins,
        skips: fc.subarray(made),
        shuffled: fc.shuffledSubarray(made),
        // To the hash other migrations here have, so comparing with any of them isn't enough.
        changed: last((one) => ({ ...one, hash: one.hash === "a" ? "b" : "a" })),
        unnamed: last((one) => ({ ...one, name: null })),
        extra: migration.map((extra) => [...made, extra]),
      };
    };
    const given = (kind: Kind, readable = true) =>
      release.chain((made) =>
        fc.record({
          made: fc.constant(made),
          applied: histories(made)[kind],
          readable: fc.constant(readable),
        }),
      );
    // Two of each kind, so at least two of every batch start and three stop. With kinds drawn at
    // random, about one run of this test in 800 had too few of one side (LCB-517).
    const batch = fc.tuple(
      ...[...KINDS, ...KINDS].map((kind) => given(kind)),
      given("begins", false),
    );
    const [a, b, c] = ["a", "b", "c"].map((name) => ({ name, hash: "a" }));
    const late = { made: [a!, b!, c!], applied: [a!, c!], readable: true };
    const seen = { started: 0, stopped: 0 };
    await fc.assert(
      fc.asyncProperty(batch, async (cases) => {
        const results = await eachCase(
          dir,
          cases,
          `${PASTED}\n${MIGRATE}`,
          (home, { made, applied, readable }) => {
            files = made;
            const { state, detail, summary } = compare(applied);
            const drift = `Checkout: OK\nMigrations: ${state} ${detail || summary}\nBuild: STALE no build\n`;
            return `${migrationHome(home, readable ? drift : "Checkout: OK\n")}
            exec <<<$'${FROM}\\n${TO}'`;
          },
        );
        for (const { one, folder: home, status, out, err } of results) {
          const { made, applied, readable } = one;
          const begins = applied.every(
            ({ name, hash }, i) => name === made[i]?.name && hash === made[i]?.hash,
          );
          const starts = readable && begins;
          expect({ one, out, err, started: migrates(home) }).toMatchObject({
            started: starts ? ["src/db/migrate.ts"] : [],
          });
          expect(status, err).toBe(starts ? 0 : 1);
          if (starts) {
            const after = [...applied];
            for (const file of made)
              if (!after.some(({ name }) => name === file.name)) after.push(file);
            expect(after).toEqual(made);
            expect(callsIn(home).at(-1)).toMatch(/^check /);
          }
          seen[starts ? "started" : "stopped"]++;
        }
      }),
      { ...runs(3), examples: [[[late]]] },
    );
    expect(Math.min(seen.started, seen.stopped)).toBeGreaterThan(3);
  }, 300_000);

  // A plain rerun skips the vacuum that failed as soon as one page counts as visible (LCB-474).
  it("can be run again with the arguments that each failure asks for", async () => {
    const asked = [
      ...repoFile("apps/api/src/db/migrate.ts").matchAll(
        /Rerun npm run db:migrate(?: --((?: --[\w-]+)+))? to retry/g,
      ),
    ].map(([, flags = ""]) => flags.trim());
    expect(asked.length).toBeGreaterThan(1);
    const [, afterwards] = cut(GUIDE, MIGRATE, "\n**Record and release.**").split("\n```\n");
    const cases = asked.map((flags) => {
      if (!flags) return MIGRATE;
      // The guide names the flag and the line of the block that takes it.
      const advice = afterwards!
        .split(/(?<=\.) /)
        .find(
          (sentence) =>
            sentence.includes(`\`${flags}\``) && sentence.includes("add that to the end"),
        );
      const [, line] = /the block's `([^`]+)` line/.exec(advice ?? "") ?? [];
      return line ? MIGRATE.replace(`  ${line}\n`, `  ${line} ${flags}\n`) : MIGRATE;
    });
    const results = await eachCase(dir, cases, "", (home, script) => {
      const drift = "Migrations: OK 3 applied of 3 in this checkout\n";
      return `${migrationHome(home, drift)}\nexec <<<$'${FROM}\\n${TO}'\n${PASTED}\n${script}`;
    });
    for (const [i, { folder: home, status, err }] of results.entries()) {
      expect(status, err).toBe(0);
      expect(migrates(home)).toEqual([`src/db/migrate.ts ${asked[i]}`.trimEnd()]);
    }
  }, 300_000);
});

describe.runIf(linux)("the guide's trial of the running API on the new schema", () => {
  // A failed step once let the block go on, so the proposed API answered and passed for the
  // running one (LCB-474).
  it("starts only the running commit's site, and stops at the first step that fails", async () => {
    const env = gitFixtureEnv();
    const origin = join(dir, "origin");
    const tool = "apps/api/src/tools/lcb-verify.sh";
    write(
      join(origin, tool),
      `#!/bin/bash
       echo "$* at $(git rev-parse HEAD)" >>"$HOME/calls"
       [[ "$*" != "$FAILS" ]]`,
    );
    const made = await bash(
      `set -e; git init -q -b main; git add .; git commit -qm running; git tag running
       for n in 1 2; do echo $n >schema; git add .; git commit -qm $n; done`,
      { env, cwd: origin },
    );
    expect(made).toEqual({ status: 0, out: "" });
    const STOPS = [
      { fault: "none", runs: ["launch", "bun install", "web prod"] },
      { fault: "no dev build", runs: [] },
      { fault: "launch", runs: ["launch"] },
      { fault: "shallow clone", runs: ["launch"] },
      { fault: "edited file", runs: ["launch"] },
      { fault: "bun install", runs: ["launch", "bun install"] },
      { fault: "web prod", runs: ["launch", "bun install", "web prod"] },
    ];
    const cases = STOPS.flatMap((stop) =>
      ["running", "main"].map((running) => ({ ...stop, running })),
    ).filter(({ fault, running }) => running === "running" || !/shallow|edited/.test(fault));
    const results = await eachCase(
      dir,
      cases,
      `cd clone\n${PASTED}\n${TRIAL}`,
      (home, { fault, running }) => {
        write(
          join(home, "bin/bun"),
          `#!/bin/bash
         echo "bun install at $(git rev-parse HEAD)" >>"$HOME/calls"
         [[ "$*" == "install --frozen-lockfile" && $FAILS != 'bun install' ]]`,
        );
        const depth = fault === "shallow clone" ? "--depth 1" : "";
        return `export HOME="${home}" PATH="${join(home, "bin")}:$PATH" FAILS="${fault}"
        export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
        git clone -q ${depth} "file://${origin}" clone
        ${fault === "edited file" ? "echo mine >clone/schema" : ""}
        mkdir -p "${DEV}"
        ${fault === "no dev build" ? "" : `git clone -q "${origin}" "${DEV}/current"; git -C "${DEV}/current" checkout -q ${running}`}
        git -C "${origin}" rev-parse main ${running} >"$HOME/commits"`;
      },
    );
    for (const { one, folder: home, status, err } of results) {
      const [proposed, running] = readFileSync(join(home, "commits"), "utf8").trimEnd().split("\n");
      const expected = one.runs.map(
        (step) => `${step} at ${step === "launch" ? proposed : running}`,
      );
      const calls = callsIn(home);
      expect({ ...one, calls, err }).toMatchObject({ calls: expected });
      expect(status === 0, `${one.fault}: ${err}`).toBe(one.fault === "none");
    }
  }, 300_000);
});
