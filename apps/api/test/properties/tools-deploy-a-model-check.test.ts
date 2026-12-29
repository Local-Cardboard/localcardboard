import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "../git-fixture";
import { runs } from "./runs";
import { ROOT } from "./tools-deploy-a-selector";

const execFileAsync = promisify(execFile);

// What the search model check says about the code changed since someone last compared the
// models with it. Only that report runs here: Java is a stub that checks nothing.

const FALLBACK = "tools/proofs/verify-search-fallback";

let dir: string;
let env: NodeJS.ProcessEnv;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-model-laws-"));
  writeFileSync(join(dir, "tla2tools-1.7.4.jar"), "");
  writeFileSync(join(dir, "java"), "#!/bin/sh\n", { mode: 0o755 });
  env = { ...gitFixtureEnv(), LCB_VERIFY_CACHE: dir, JAVA: join(dir, "java") };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What a commit changes: the reviewed revision, another line of that file, or other files. */
const edit = fc.uniqueArray(
  fc.constantFrom("synced", "synced", "skill", "covered-1", "covered-2", "covered-1", "other"),
  { minLength: 1, maxLength: 3 },
);
const branch = (minLength: number, maxLength: number) => fc.array(edit, { minLength, maxLength });
const history = fc.record({
  before: branch(1, 3),
  main: branch(0, 2),
  branch: branch(0, 3),
  joinedBy: fc.constantFrom("squash", "rebase", "merge"),
  // How many commits a clone fetched, if not all.
  depth: fc.option(fc.integer({ min: 1, max: 3 }), { freq: 2 }),
});
type History = typeof history extends fc.Arbitrary<infer T> ? T : never;

interface Commit {
  parents: number[];
  edits: string[];
}

function commitsOf({ before, main, branch: own, joinedBy }: History): Commit[] {
  const commits: Commit[] = [];
  const add = (edits: string[], ...parents: number[]) => commits.push({ parents, edits }) - 1;
  let tip = -1;
  const grow = (lists: string[][], from: number) =>
    lists.reduce((last, edits) => (last < 0 ? add(edits) : add(edits, last)), from);
  tip = grow(before, tip);
  if (joinedBy === "rebase" || own.length === 0) grow([...main, ...own], tip);
  else if (joinedBy === "squash") grow([...main, [...new Set(own.flat())]], tip);
  else {
    // Two sides that both change the reviewed revision conflict, and a person picks one.
    const bothSync = [main, own].every((side) => side.flat().includes("synced"));
    const ours = main.map((edits) => edits.filter((each) => !bothSync || each !== "synced"));
    const theirs = grow(own, tip);
    add([], grow(ours, tip), theirs);
  }
  return commits;
}

const NAMES = { "covered-1": "src/one.ts", "covered-2": "src/two words.ts", other: "docs/x.md" };

/** The files as each commit leaves them. A line names the commits that changed it so far. */
function filesAt(commits: Commit[], at: number): Record<string, string> {
  const seen = reachable(commits, at);
  const touched = (what: string) => seen.filter((k) => commits[k]!.edits.includes(what)).join(" ");
  const synced = touched("synced");
  // A squash or a rebase can leave the recorded hash behind.
  const line = synced && `reviewed\t${synced}\n`;
  return {
    [`${FALLBACK}/review.tsv`]: `${line}other\t${touched("skill")}\n`,
    ...Object.fromEntries(
      Object.entries(NAMES).map(([what, path]) => [path, `fact ${touched(what)}\n`]),
    ),
  };
}

function reachable(commits: Commit[], from: number): number[] {
  const seen = new Set<number>();
  const visit = (k: number) => {
    if (seen.has(k)) return;
    seen.add(k);
    commits[k]!.parents.forEach(visit);
  };
  visit(from);
  return [...seen].sort((a, b) => a - b);
}

function expected(commits: Commit[], depth: number | null) {
  const head = commits.length - 1;
  const all = reachable(commits, head);
  // A shallow clone's last commit looks like the first one ever, so what it changed is lost.
  const known = depth === null ? all : all.slice(all.length - depth + 1);
  const sync = known.findLast((k) => commits[k]!.edits.includes("synced"));
  if (sync === undefined) return depth === null ? "none" : "unknown";
  const earlier = new Set(reachable(commits, sync));
  const since = all.filter(
    (k) => !earlier.has(k) && commits[k]!.edits.some((each) => each.startsWith("covered")),
  );
  return { sync, since };
}

let cases = 0;
async function report(commits: Commit[], depth: number | null) {
  const repo = join(dir, String(++cases));
  const skill = join(repo, FALLBACK);
  for (const folder of [skill, join(repo, ".git/objects"), join(repo, ".git/refs")])
    mkdirSync(folder, { recursive: true });
  writeFileSync(join(repo, ".git/HEAD"), "ref: refs/heads/main\n");
  for (const file of ["check.sh", "tlc-passes.sh"])
    copyFileSync(join(ROOT, FALLBACK, file), join(skill, file));
  for (const file of ["Any.tla", "Any.cfg"]) writeFileSync(join(skill, file), "");
  for (const [path, content] of Object.entries(filesAt(commits, commits.length - 1))) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  }
  const covered = [NAMES["covered-1"], NAMES["covered-2"]].map((path) => `Part\t${path}\tfact\n`);
  writeFileSync(join(skill, "code-facts.tsv"), `# Part, file and code.\n${covered.join("")}`);

  const text = (content: string) => `data ${Buffer.byteLength(content)}\n${content}\n`;
  const stream = commits.map(({ parents }, k) => {
    const [first, ...others] = parents;
    return [
      `commit refs/heads/main\nmark :${k + 1}\n`,
      `committer Fixture <fixture@example.com> ${1_700_000_000 + k * 60} +0000\n${text(`c${k}`)}`,
      first === undefined ? "" : `from :${first + 1}\n`,
      ...others.map((other) => `merge :${other + 1}\n`),
      ...Object.entries(filesAt(commits, k)).map(
        ([path, content]) => `M 100644 inline ${path}\n${text(content)}`,
      ),
    ].join("");
  });
  const git = (args: string[], input = "") =>
    new Promise<string>((resolve, reject) => {
      const child = spawn("git", args, { cwd: repo, env, stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0
          ? resolve(stdout)
          : reject(new Error(`git ${args.join(" ")} failed (${code}): ${stderr}`)),
      );
      // git log can end before this is written. Its exit code says whether it worked.
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  await git(["fast-import", "--quiet", "--force"], stream.join(""));
  const named = (await git(["log", "--format=%H %s"])).split("\n").filter(Boolean);
  const hashes = new Map(named.map((line) => line.split(" ").reverse() as [string, string]));
  if (depth !== null) {
    writeFileSync(join(repo, ".git/shallow"), `${hashes.get(`c${commits.length - depth}`)}\n`);
  }

  const said = await new Promise<string>((resolve) => {
    execFile("bash", [join(skill, "check.sh")], { env }, (_, out, err) => resolve(out + err));
  });
  rmSync(repo, { recursive: true, force: true });
  const facts = said.slice(0, said.indexOf("Running TLC"));
  const sync = /^Sync commit: (\w+)/m.exec(facts)?.[1];
  if (!sync || sync === "none" || sync === "unknown") return sync ?? facts;
  const since = [...facts.matchAll(/^ {2}[0-9a-f]+ c(\d+)$/gm)].map(([, k]) => Number(k));
  return {
    sync: Number([...hashes].find(([, hash]) => hash.startsWith(sync))?.[0].slice(1)),
    // A merge of two sides that both changed covered files is listed too.
    since: since.filter((k) => commits[k]!.parents.length < 2).sort((a, b) => a - b),
  };
}

describe("the search model check's report of changed code", { timeout: 60_000 }, () => {
  it("starts at the last commit that changed the reviewed revision, however branches joined (LCB-305, #902)", async () => {
    const squashed: History = {
      ...{ before: [["other"]], main: [], branch: [["synced", "covered-1"], ["covered-2"]] },
      ...{ joinedBy: "squash", depth: null },
    };
    await fc.assert(
      fc.asyncProperty(fc.array(history, { minLength: 4, maxLength: 4 }), async (some) => {
        const results = some.map((one) => {
          const commits = commitsOf(one);
          // Only a straight history has one last commit to stop at.
          const straight = commits.every(({ parents }) => parents.length < 2);
          const depth =
            straight && one.depth !== null && one.depth < commits.length ? one.depth : null;
          return { commits, depth };
        });
        const reports = await Promise.all(
          results.map(({ commits, depth }) => report(commits, depth)),
        );
        expect(reports).toEqual(results.map(({ commits, depth }) => expected(commits, depth)));
      }),
      {
        ...runs(5),
        examples: [
          [
            [
              squashed,
              { ...squashed, main: [["covered-1"]], branch: [["synced"], ["covered-1"]] },
              { ...squashed, joinedBy: "merge", main: [["covered-1"]] },
              {
                ...squashed,
                branch: [["synced"], ["covered-1"], ["skill"]],
                joinedBy: "rebase",
                depth: 2,
              },
            ],
          ],
        ],
      },
    );
  });
});

function hasWritableVarTmp(): boolean {
  try {
    accessSync("/var/tmp", constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

describe("TLC scratch_root and -cleanup in both proof scripts", { timeout: 30_000 }, () => {
  const scripts = [
    {
      name: "verify-invariants",
      run: (runEnv: NodeJS.ProcessEnv) =>
        execFileAsync(
          "bash",
          [join(ROOT, "tools/proofs/verify-invariants/check.sh"), "tla/SearchSlots.cfg"],
          { env: runEnv, encoding: "utf8" },
        ),
      prefix: "verify-invariants.",
    },
    {
      name: "verify-search-fallback",
      run: (runEnv: NodeJS.ProcessEnv) =>
        execFileAsync("bash", [join(ROOT, FALLBACK, "check.sh"), "Mint.cfg"], {
          env: runEnv,
          encoding: "utf8",
        }),
      prefix: "verify-search-fallback.",
    },
  ];

  async function invokeWithStubs(
    script: (typeof scripts)[number],
    { tmpDir, statScript }: { tmpDir?: string; statScript: string },
  ): Promise<string> {
    const caseDir = mkdtempSync(join(tmpdir(), "lcb-tlc-scratch-"));
    try {
      const binDir = join(caseDir, "bin");
      const logsDir = join(caseDir, "logs");
      const javaArgsFile = join(caseDir, "java.args");
      mkdirSync(binDir, { recursive: true });
      mkdirSync(logsDir, { recursive: true });
      const jar = join(caseDir, "tla2tools-1.7.4.jar");
      writeFileSync(jar, "");
      const javaStub = join(caseDir, "java");
      writeFileSync(
        javaStub,
        `#!/bin/sh\nprintf '%s\\n' "$@" > "${javaArgsFile}"\necho "Model checking completed. No error has been found."\n`,
        { mode: 0o755 },
      );
      writeFileSync(join(binDir, "stat"), statScript, { mode: 0o755 });
      const runEnv: NodeJS.ProcessEnv = {
        ...gitFixtureEnv(),
        PATH: `${binDir}:${process.env.PATH}`,
        LCB_VERIFY_CACHE: caseDir,
        LCB_VERIFY_LOGS: logsDir,
        JAVA: javaStub,
        TLA_JAR: jar,
      };
      if (tmpDir === undefined) delete runEnv.TMPDIR;
      else runEnv.TMPDIR = tmpDir;
      await script.run(runEnv);
      return readFileSync(javaArgsFile, "utf8");
    } finally {
      rmSync(caseDir, { recursive: true, force: true });
    }
  }

  for (const script of scripts) {
    it.concurrent(`${script.name}: honors explicit TMPDIR and passes -cleanup`, async () => {
      const explicit = mkdtempSync(join(tmpdir(), "lcb-tlc-explicit-"));
      try {
        const args = (
          await invokeWithStubs(script, {
            tmpDir: explicit,
            statScript: "#!/bin/sh\nexit 1\n",
          })
        ).split("\n");
        expect(args).toContain("-cleanup");
        const metadir = args[args.indexOf("-metadir") + 1] ?? "";
        expect(metadir.startsWith(`${explicit}/${script.prefix}`)).toBe(true);
      } finally {
        rmSync(explicit, { recursive: true, force: true });
      }
    });

    it.runIf(hasWritableVarTmp()).concurrent(
      `${script.name}: chooses /var/tmp when /tmp is tmpfs and /var/tmp is disk`,
      async () => {
        const args = (
          await invokeWithStubs(script, {
            statScript:
              '#!/bin/sh\ncase "$*" in */var/tmp*) echo ext4 ;; */tmp*) echo tmpfs ;; *) exit 1 ;; esac\n',
          })
        ).split("\n");
        const metadir = args[args.indexOf("-metadir") + 1] ?? "";
        expect(metadir.startsWith(`/var/tmp/${script.prefix}`)).toBe(true);
      },
    );

    it.concurrent(`${script.name}: falls back to /tmp when stat fails`, async () => {
      const args = (
        await invokeWithStubs(script, {
          statScript: "#!/bin/sh\nexit 1\n",
        })
      ).split("\n");
      const metadir = args[args.indexOf("-metadir") + 1] ?? "";
      expect(metadir.startsWith(`/tmp/${script.prefix}`)).toBe(true);
    });
  }
});

describe("a model check that passed before", { timeout: 60_000 }, () => {
  const INVARIANTS = "tools/proofs/verify-invariants";
  const MODEL = `${INVARIANTS}/tla/SearchSlots.tla`;
  const CONFIG = `${INVARIANTS}/tla/SearchSlots.cfg`;
  const PASSED = "Model checking completed. No error has been found.";
  const FINISHED = "Finished in 07s at (2026-12-25 00:45:18)";
  const CONFIGS = ["SearchSnapshots.cfg", "Paths.cfg", "Mint.cfg", "Publication.cfg"];

  /** Both proof runners in a repository of their own, with a Java that counts TLC runs and says what it's told. */
  function checkout() {
    const repo = mkdtempSync(join(dir, "passes-"));
    const file = (path: string) => join(repo, path);
    for (const skill of [FALLBACK, INVARIANTS])
      cpSync(join(ROOT, skill), file(skill), { recursive: true });
    mkdirSync(file("src"), { recursive: true });
    writeFileSync(file("src/fact.ts"), "fact\n");
    writeFileSync(
      file(`${FALLBACK}/code-facts.tsv`),
      "# Part, file and code.\nPart\tsrc/fact.ts\tfact\n",
    );
    execFileSync("git", ["init", "-q", "--template=", repo], { env });
    execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "base"], { cwd: repo, env });
    const java = `#!/bin/sh
case "$*" in
  *tlc2.TLC*)
    echo run >>"${file("runs")}"
    cat "${file("says")}"
    if [ -n "\${CLOBBER_LOG:-}" ]; then
      printf '%s\\n%s\\n' "${PASSED}" "${FINISHED}" >"\$CLOBBER_LOG"
    fi
    ;;
  *)
    echo ver >>"${file("versions")}"
    echo "\${JAVA_SAYS:-21}"
    ;;
esac
`;
    writeFileSync(file("java"), java, { mode: 0o755 });
    writeFileSync(file("tla2tools-1.7.4.jar"), "jar");
    writeFileSync(file("runs"), "");
    writeFileSync(file("versions"), "");
    const says = (text: string) => writeFileSync(file("says"), `${text}\n${FINISHED}\n`);
    says(PASSED);
    /** Runs one script. Returns exit status, run counts, and captured output. */
    function check(script: string, args: string[] = [], more: Record<string, string> = {}) {
      const beforeRuns = readFileSync(file("runs"), "utf8").length;
      const beforeVersions = readFileSync(file("versions"), "utf8").length;
      const own = { ...env, CI: "", LCB_TLC_FRESH: "", LCB_VERIFY_CACHE: repo, ...more };
      const { status, stdout, stderr } = spawnSync("bash", [file(`${script}/check.sh`), ...args], {
        env: { ...own, LCB_VERIFY_LOGS: file("logs"), JAVA: file("java"), TLA_JAR: "" },
        encoding: "utf8",
      });
      return {
        status,
        runs: (readFileSync(file("runs"), "utf8").length - beforeRuns) / 4,
        versionRuns: (readFileSync(file("versions"), "utf8").length - beforeVersions) / 4,
        stdout,
        stderr,
      };
    }
    const detail = (res: ReturnType<typeof check>) =>
      `status=${String(res.status)}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`;
    const edit = (path: string) =>
      writeFileSync(file(path), `${readFileSync(file(path), "utf8")}\n`);
    /** Checks one model, which passes, and gives how often it ran. */
    const slots = (more?: Record<string, string>) => {
      const res = check(INVARIANTS, ["tla/SearchSlots.cfg"], more);
      expect(res.status, detail(res)).toBe(0);
      return res.runs;
    };
    return { check, detail, edit, file, says, slots };
  }

  it("rejects changed, missing and empty code facts without starting Java", () => {
    const { check, file } = checkout();
    const facts = () => check(FALLBACK, ["--facts"]);
    expect(facts()).toMatchObject({
      status: 0,
      runs: 0,
      versionRuns: 0,
      stdout: expect.stringContaining("all match"),
    });
    writeFileSync(file("src/fact.ts"), "different");
    for (const missing of [false, true]) {
      if (missing) rmSync(file("src/fact.ts"));
      expect(facts()).toMatchObject({
        status: 2,
        runs: 0,
        versionRuns: 0,
        stdout: expect.stringContaining("Part: src/fact.ts"),
      });
    }
    for (const invalid of [
      "",
      "# empty\n",
      "Part\tsrc/fact.ts\t ",
      "Part\t../outside\tfact",
      "Part\t/foo\tfact",
    ]) {
      writeFileSync(file(`${FALLBACK}/code-facts.tsv`), invalid);
      expect(facts()).toMatchObject({
        status: 3,
        runs: 0,
        versionRuns: 0,
        stderr: expect.stringContaining("malformed"),
      });
    }
  });

  it("runs again only once its model, config, TLC, flags or Java has changed", () => {
    const { edit, file, slots } = checkout();
    expect([slots(), slots()]).toEqual([1, 0]);
    for (const path of [MODEL, CONFIG]) {
      edit(path);
      expect(slots(), path).toBe(1);
    }
    edit(`${INVARIANTS}/tla/DeckGate.tla`);
    expect(slots()).toBe(0);
    edit("tla2tools-1.7.4.jar");
    expect(slots()).toBe(1);
    expect(slots({ JAVA_SAYS: "22" })).toBe(1);
    const passes = file(`${FALLBACK}/tlc-passes.sh`);
    const flagged = readFileSync(passes, "utf8").replace("-cleanup ", "-cleanup -deadlock ");
    writeFileSync(passes, flagged);
    expect([slots(), slots()], "a new TLC flag").toEqual([1, 0]);
  });

  it("always runs in CI and with LCB_TLC_FRESH=1", () => {
    const { slots } = checkout();
    expect(slots({ CI: "true" })).toBe(1);
    expect(slots()).toBe(1);
    expect([slots({ CI: "true" }), slots({ LCB_TLC_FRESH: "1" }), slots()]).toEqual([1, 1, 0]);
  });

  it("is forgotten once a fresh run fails", () => {
    const { check, detail, says } = checkout();
    for (const script of [FALLBACK, INVARIANTS]) {
      const args = script === FALLBACK ? [] : ["tla/SearchSlots.cfg"];
      says(PASSED);
      const passed = check(script, args);
      expect(passed.status, detail(passed)).toBe(0);
      says("Error: Invariant Safe is violated.");
      for (const LCB_TLC_FRESH of ["1", ""]) {
        const failed = check(script, args, { LCB_TLC_FRESH });
        expect(failed.status, detail(failed)).toBe(1);
        expect(failed.runs, detail(failed)).toBe(1);
        expect(failed.stdout, detail(failed)).toContain("FAIL");
      }
    }
  });

  it("is reused only for a pass, and says so with when it ran", () => {
    const { check, detail } = checkout();
    const fresh = check(FALLBACK);
    expect(fresh.status, detail(fresh)).toBe(0);
    expect(fresh.runs, detail(fresh)).toBe(CONFIGS.length);
    expect(fresh.versionRuns, detail(fresh)).toBe(1);
    const again = check(FALLBACK);
    expect(again.status, detail(again)).toBe(0);
    expect(again.runs, detail(again)).toBe(0);
    expect(again.versionRuns, detail(again)).toBe(1);
    expect(again.stdout, detail(again)).toContain("ran 2026-12-25 00:45:18, took 07s");
    // A mutant is another model, so the pass above never stands in for it.
    const mutants = check(INVARIANTS, ["mutant/SearchSlots.cfg/the place is given"]);
    expect(mutants.status, detail(mutants)).toBe(1);
    expect(mutants.runs, detail(mutants)).toBeGreaterThan(1);
    expect(mutants.versionRuns, detail(mutants)).toBe(1);
    expect(mutants.stdout, detail(mutants)).toContain("FAIL  mutant/SearchSlots.cfg/");
  });

  it("isolates each TLC run from concurrent overwrites of the shared log path", () => {
    const { check, detail, file, says } = checkout();
    says("Error: Invariant Safe is violated.");
    const targets = [
      { script: FALLBACK, args: [] as string[], sharedLog: file("last-tlc-SearchSnapshots.out") },
      {
        script: INVARIANTS,
        args: ["tla/SearchSlots.cfg"],
        sharedLog: file("logs/tla_SearchSlots.cfg.log"),
      },
    ];
    for (const { script, args, sharedLog } of targets) {
      const first = check(script, args, { CLOBBER_LOG: sharedLog });
      expect(first.status, detail(first)).toBe(1);
      expect(first.runs, detail(first)).toBe(1);
      expect(readFileSync(sharedLog, "utf8")).toContain("Error: Invariant Safe is violated.");
      // No false pass was cached under the failing model's key.
      const second = check(script, args);
      expect(second.status, detail(second)).toBe(1);
      expect(second.runs, detail(second)).toBe(1);
    }
  });

  it("reruns a mutant when a cached log does not prove its expected property, and prunes stale passes", () => {
    const { check, detail, file, says } = checkout();
    const mutantFilter = "mutant/SearchSlots.cfg/the place is given back";
    const mutantsFile = file(`${INVARIANTS}/tla/SearchSlots.mutants.tsv`);

    // Cache the unmodified baseline first, then cache the mutant proving NoIdlePlace.
    const baseline = check(INVARIANTS, ["tla/SearchSlots.cfg"]);
    expect(baseline.status, detail(baseline)).toBe(0);

    says("Error: Invariant NoIdlePlace is violated.");
    const first = check(INVARIANTS, [mutantFilter]);
    expect(first.status, detail(first)).toBe(0);
    expect(first.runs, detail(first)).toBe(1);
    const reused = check(INVARIANTS, [mutantFilter]);
    expect(reused.status, detail(reused)).toBe(0);
    expect(reused.runs, detail(reused)).toBe(0);

    // Change only the expected property (same mutant text => same tlc_key); cached log must miss and rerun.
    writeFileSync(
      mutantsFile,
      readFileSync(mutantsFile, "utf8").replace(
        "SearchSlots.cfg\tNoIdlePlace\t",
        "SearchSlots.cfg\tOtherInvariant\t",
      ),
    );
    says("Error: Invariant OtherInvariant is violated.");
    const rerun = check(INVARIANTS, [mutantFilter]);
    expect(rerun.status, detail(rerun)).toBe(0);
    expect(rerun.runs, detail(rerun)).toBe(1);

    // Stale (>30 days) cached pass files are pruned on invocation.
    const stale = file("tlc-passes/stale.log");
    writeFileSync(stale, `${PASSED}\n${FINISHED}\n`);
    const oldDate = new Date(Date.now() - 32 * 24 * 60 * 60 * 1000);
    utimesSync(stale, oldDate, oldDate);
    const afterPrune = check(INVARIANTS, ["tla/SearchSlots.cfg"]);
    expect(afterPrune.status, detail(afterPrune)).toBe(0);
    expect(existsSync(stale)).toBe(false);
  });

  it("runs Z3 scripts, TLA+ mutants, and Kani harnesses in parallel with deterministic output", () => {
    const { check, detail, file, says } = checkout();

    // Parallel Z3: stub python3 sleeps briefly so concurrent runs finish faster and preserve order.
    const z3py = file("z3py");
    writeFileSync(
      z3py,
      `#!/bin/sh
if [ "$1" = "-c" ]; then exit 0; fi
if [ "\${FAIL_Z3:-}" = "$(basename "$1")" ]; then echo "broken"; exit 1; fi
sleep 0.05
exit 0
`,
      { mode: 0o755 },
    );
    const z3Pass = check(INVARIANTS, ["z3/"], { Z3PY: z3py, LCB_PROOF_JOBS: "4" });
    expect(z3Pass.status, detail(z3Pass)).toBe(0);
    const z3Names = z3Pass.stdout
      .split("\n")
      .filter((line) => line.startsWith("PASS  z3/"))
      .map((line) => line.split(/\s+/)[1]);
    expect(z3Names.length).toBeGreaterThan(2);
    expect(z3Names).toEqual([...z3Names].sort());

    const failingScript = z3Names[1]!.slice("z3/".length);
    const z3Fail = check(INVARIANTS, ["z3/"], {
      Z3PY: z3py,
      LCB_PROOF_JOBS: "4",
      FAIL_Z3: failingScript,
    });
    expect(z3Fail.status, detail(z3Fail)).toBe(1);
    expect(z3Fail.stdout).toContain(`FAIL  z3/${failingScript}:`);

    // Parallel TLA+ mutants in verify-invariants keep deterministic order and reuse cached passes.
    expect(check(INVARIANTS, ["tla/SearchSlots.cfg"]).status).toBe(0);
    says(
      [
        "Error: Invariant NoIdlePlace is violated.",
        "Error: Invariant EveryPlaceIsHeld is violated.",
        "Error: Invariant WithinTheLimits is violated.",
        "Error: Invariant SharedReadGoesOn is violated.",
        "Error: Invariant OpenGroupsWait is violated.",
        "Error: Invariant LineIsWaiting is violated.",
        "Error: Invariant FullLineKeepsTheFirst is violated.",
        "Error: Action property InOrder is violated.",
        "Temporal properties were violated.",
      ].join("\n"),
    );
    const parMutants = check(INVARIANTS, ["mutant/SearchSlots.cfg/"], { LCB_TLC_JOBS: "4" });
    expect(parMutants.status, detail(parMutants)).toBe(0);
    expect(parMutants.runs, detail(parMutants)).toBe(9);
    const parMutantsCached = check(INVARIANTS, ["mutant/SearchSlots.cfg/"], { LCB_TLC_JOBS: "4" });
    expect(parMutantsCached.status, detail(parMutantsCached)).toBe(0);
    expect(parMutantsCached.runs, detail(parMutantsCached)).toBe(0);

    // Parallel verify-search-fallback --mutants batches preparation and caches all mutant results.
    says(
      [
        PASSED,
        "Error: Invariant OneSnapshotPerAnswer is violated.",
        "Error: Invariant GenerationNamesOneSnapshot is violated.",
        "Error: Invariant NoOlderThanServed is violated.",
        "Error: Invariant CompatibleStock is violated.",
        "Error: Invariant ConfirmedReload is violated.",
        "Error: Invariant VerifiedRevision is violated.",
        "Error: Invariant FirstPublication is violated.",
        "Error: Invariant AuthorizedAnswer is violated.",
        "Error: Invariant FallbackPolicy is violated.",
        "Error: Invariant AuthorizedPromotion is violated.",
        "Error: Invariant ReleaseKeepsFile is violated.",
      ].join("\n"),
    );
    const fbMutants = check(FALLBACK, ["--mutants"], { LCB_TLC_JOBS: "4" });
    expect(fbMutants.status, detail(fbMutants)).toBe(0);
    expect(fbMutants.stdout).toContain("caught  no gen check in work():");
    const fbMutantsCached = check(FALLBACK, ["--mutants"], { LCB_TLC_JOBS: "4" });
    expect(fbMutantsCached.status, detail(fbMutantsCached)).toBe(0);
    expect(fbMutantsCached.runs, detail(fbMutantsCached)).toBe(0);

    // Batched Kani runs all selected harnesses in one cargo kani invocation with --jobs and checks count.
    const kaniBin = file("kani-bin");
    mkdirSync(kaniBin, { recursive: true });
    const kaniArgs = file("kani.args");
    const kaniCount = file("kani.count");
    writeFileSync(kaniCount, "");
    const searchdSrc = file("apps/api/searchd/src");
    mkdirSync(searchdSrc, { recursive: true });
    writeFileSync(
      join(searchdSrc, "sample.rs"),
      "#[kani::proof]\nfn alpha() {}\n#[kani::proof]\nfn beta() {}\n",
    );
    writeFileSync(
      join(kaniBin, "cargo"),
      `#!/bin/sh
if [ "$1" = "kani" ] && [ "$2" = "--version" ]; then echo "kani 0.69.0"; exit 0; fi
if [ "$1" = "kani" ] && [ "$2" = "--help" ]; then echo "  -j, --jobs <N>  parallel jobs"; exit 0; fi
echo run >>"${kaniCount}"
printf '%s\\n' "$@" >"${kaniArgs}"
if [ "\${KANI_REPORT:-}" = "short" ]; then
  echo "Complete - 1 successfully verified harnesses, 0 failures, 1 total."
  exit 0
fi
echo "Complete - 2 successfully verified harnesses, 0 failures, 2 total."
exit 0
`,
      { mode: 0o755 },
    );
    const kaniEnv = { PATH: `${kaniBin}:${process.env.PATH}`, LCB_KANI_JOBS: "4" };
    const kaniPass = check(INVARIANTS, ["kani/"], kaniEnv);
    expect(kaniPass.status, detail(kaniPass)).toBe(0);
    expect(readFileSync(kaniCount, "utf8").trim().split("\n")).toHaveLength(1);
    const recorded = readFileSync(kaniArgs, "utf8").trim().split("\n");
    expect(recorded).toContain("--jobs");
    expect(recorded).toContain("--output-format");
    expect(recorded).toContain("terse");
    expect(recorded).toContain("sample::alpha");
    expect(recorded).toContain("sample::beta");
    expect(kaniPass.stdout).toContain("PASS  kani/sample::alpha");
    expect(kaniPass.stdout).toContain("PASS  kani/sample::beta");

    // A batch that reports fewer verified harnesses than requested fails even on exit 0.
    const kaniShort = check(INVARIANTS, ["kani/"], { ...kaniEnv, KANI_REPORT: "short" });
    expect(kaniShort.status, detail(kaniShort)).toBe(1);
    expect(kaniShort.stdout).toContain("FAIL  kani (2 harnesses):");
  });
});
