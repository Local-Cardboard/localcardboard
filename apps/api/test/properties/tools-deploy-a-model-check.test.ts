import { execFile, spawn } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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

const SKILL = ".agents/skills/verify-search-fallback";

let dir: string;
let env: NodeJS.ProcessEnv;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-model-laws-"));
  writeFileSync(join(dir, "tla2tools-1.7.4.jar"), "");
  writeFileSync(join(dir, "java"), "#!/bin/sh\n", { mode: 0o755 });
  env = { ...gitFixtureEnv(), LCB_VERIFY_CACHE: dir, JAVA: join(dir, "java") };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What a commit changes: the `- Synced:` line, another line of that file, or other files. */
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
    // Two sides that both change the `- Synced:` line conflict, and a person picks one.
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
  // The hash is of a commit on the branch, which a squash or a rebase leaves behind.
  const line = synced && `- Synced: ${synced}. Reviewed at \`${"0123456789".repeat(4)}\`.\n`;
  return {
    [`${SKILL}/SKILL.md`]: `# Models\n\nThe \`- Synced:\` line.\n${line}\nMore ${touched("skill")}\n`,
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
  const skill = join(repo, SKILL);
  for (const folder of [skill, join(repo, ".git/objects"), join(repo, ".git/refs")])
    mkdirSync(folder, { recursive: true });
  writeFileSync(join(repo, ".git/HEAD"), "ref: refs/heads/main\n");
  copyFileSync(join(ROOT, SKILL, "check.sh"), join(skill, "check.sh"));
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
  it("starts at the last commit that changed the Synced line, however branches joined (LCB-305, #902)", async () => {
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
          [join(ROOT, ".agents/skills/verify-invariants/check.sh"), "tla/SearchSlots.cfg"],
          { env: runEnv, encoding: "utf8" },
        ),
      prefix: "verify-invariants.",
    },
    {
      name: "verify-search-fallback",
      run: (runEnv: NodeJS.ProcessEnv) =>
        execFileAsync("bash", [join(ROOT, SKILL, "check.sh"), "Mint.cfg"], {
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
