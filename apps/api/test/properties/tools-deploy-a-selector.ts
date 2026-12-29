import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitFixtureEnv } from "../git-fixture";

export const ROOT = join(import.meta.dirname, "../../../..");
export const readRoot = (path: string) => readFileSync(join(ROOT, path), "utf8");

/** Every file Git tracks, from the repository's root. */
export const trackedFiles = () =>
  execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);

/** Each step of a workflow as its text, with its name. A step starts at six spaces and a dash. */
export const stepsOf = (workflow: string) =>
  readRoot(`.github/workflows/${workflow}`)
    .split(/^ {6}- /m)
    .slice(1)
    .map((text) => ({ text, name: /^(?: {8})?name: (.+)$/m.exec(text)?.[1] ?? "" }));

/** The Bash of the step of ci.yml with this ID. */
export function stepScript(id: string) {
  const step = stepsOf("ci.yml").find(({ text }) => text.includes(`\n        id: ${id}\n`));
  const block = step?.text.match(/^ {8}run: \|[+-]?\n((?: {10}[^\n]*\n|\n)+)/m)?.[1];
  if (!block) throw new Error(`Read the ${id} step's Bash from .github/workflows/ci.yml`);
  return block.replace(/^ {10}/gm, "");
}

/** The paths one commit holds, each with its text, or its mode and its text. */
type Files = Record<string, string | { mode: string; text: string }>;
type Comparison = { base: string; head: string; event: string };

// fast-import reads any path in quotes, and one with a newline only so.
const quoted = (path: string) =>
  `"${path.replace(/["\\]/g, "\\$&").replaceAll("\n", "\\n").replaceAll("\t", "\\t")}"`;
const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;

/** A throwaway repository in which CI's own step picks the checks for one change after another. */
export function selector() {
  const cwd = mkdtempSync(join(tmpdir(), "lcb-ci-selector-"));
  const env = {
    ...gitFixtureEnv(),
    // Here a-z holds letters with accents too, where this locale is installed. GitHub's runners
    // use C.UTF-8 today.
    LC_ALL: "en_US.UTF-8",
  };
  const git = (args: string[], input = "") =>
    execFileSync("git", args, { cwd, env, input, encoding: "utf8", stdio: "pipe" }).trim();
  git(["init", "-q", "-b", "main", "--template="]);
  writeFileSync(join(cwd, "step.sh"), stepScript("changes"));

  /** Saves each set of files as a commit on a branch of that name, in one Git command. */
  function save(commits: Record<string, Files>) {
    const stream = Object.entries(commits).flatMap(([name, files]) => [
      `commit refs/heads/${name}\ncommitter Fixture <fixture@example.com> 1700000000 +0000\n`,
      `${data(name)}deleteall\n`,
      ...Object.entries(files).map(([path, file]) => {
        const { mode, text } = typeof file === "string" ? { mode: "100644", text: file } : file;
        return `M ${mode} inline ${quoted(path)}\n${data(text)}`;
      }),
    ]);
    git(["fast-import", "--quiet", "--force"], stream.join(""));
  }

  // GitHub runs a step with bash -e. Four Bashes share the cases, each in a subshell of its own.
  function run(cases: string[], prelude = "") {
    writeFileSync(join(cwd, "cases"), cases.map((line) => `${line}\n`).join(""));
    const loop = `${prelude}
      some() {
        export RUNNER_TEMP=$PWD/runner-$1 GITHUB_OUTPUT=$PWD/output-$1
        mkdir -p "$RUNNER_TEMP"
        local k=0 outputs
        while IFS='|' read -r -u 3 BASE GITHUB_SHA GITHUB_EVENT_NAME CHANGED; do
          (( k++ % 4 == $1 )) || continue
          : >"$GITHUB_OUTPUT"
          (set -e; . ./step.sh) >/dev/null 2>&1
          local status=$?
          outputs=$(tr '\\n' ' ' <"$GITHUB_OUTPUT")
          echo "$k $status $outputs"
        done 3<cases
      }
      for share in 0 1 2 3; do some "$share" & done
      wait`;
    const printed = execFileSync("bash", ["-c", loop], { cwd, env, encoding: "utf8" });
    return printed
      .trimEnd()
      .split("\n")
      .map((line) => {
        const [k, status, ...outputs] = line.trim().split(" ");
        const on = outputs.filter((output) => output.endsWith("=true"));
        const checks = on.map((output) => output.split("=")[0]!).sort();
        return { k: Number(k), status: Number(status), checks };
      })
      .sort((a, b) => a.k - b.k)
      .map(({ status, checks }) => ({ status, checks }));
  }

  /** What the step picks for each comparison of two commits. */
  const compare = (cases: Comparison[]) =>
    run(cases.map(({ base, head, event }) => `${base}|${head}|${event}|`));

  /** What the step picks on a pull request for each change, given as the files on both sides. */
  function select(changes: { before: Files; after: Files }[]) {
    const branches = changes.flatMap(({ before, after }, k) => [
      [`before-${k}`, before] as const,
      [`after-${k}`, after] as const,
    ]);
    save(Object.fromEntries(branches));
    return compare(
      changes.map((_, k) => ({
        ...{ base: `before-${k}`, head: `after-${k}`, event: "pull_request" },
      })),
    );
  }

  /** What the step picks when each path alone is new. */
  const selectNew = (paths: string[]) =>
    select(paths.map((path) => ({ before: {}, after: { [path]: "new\n" } })));

  /** Which tracked paths are documents alone to the step. Git is stubbed, so each takes 1 ms. */
  const documents = (paths: string[]) =>
    run(
      paths.map((path) => `base|head|pull_request|${path}`),
      `git() { case " $* " in *" --quiet "*) return 1 ;; esac; printf '%s\\0' "$CHANGED"; }`,
    ).map(({ checks }) => checks.includes("docs_only"));

  const remove = () => rmSync(cwd, { recursive: true, force: true });
  return { cwd, env, git, save, compare, select, selectNew, documents, remove };
}
