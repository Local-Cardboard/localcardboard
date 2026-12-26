// A disposable copy of the repository, with the setup under test committed on its main,
// and an environment that names no GitHub, Linear, T3 or database access. confine.ts enforces it.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CAPTURED, CLAUDE_CONFIG, PROJECT } from "./paths.ts";
import type { Case } from "./types.ts";

// What an agent reads or trips over. These come from the setup under test.
const SETUP = [
  "AGENTS.md",
  "CLAUDE.md",
  "GLOSSARY.md",
  "docs/agents",
  ".agents",
  ".claude",
  "tools",
  // Names the hooks in tools, which the pre-push checks look for.
  "knip.jsonc",
];
const MOCKS = ["linear", "t3-code", "context7"];
const GITHUB = "https://github.com/Local-Cardboard/localcardboard.git";

export type Sandbox = {
  dir: string;
  repo: string;
  gitDir: string;
  base: string;
  turns: string[];
  env: Record<string, string>;
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function write(file: string, text: string, mode?: number) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  if (mode) chmodSync(file, mode);
}

// Code from an older commit keeps its own tools, apart from the hooks the settings name.
function setupFor(old: boolean, settings: string) {
  if (!old) return SETUP;
  const hooks = [...settings.matchAll(/\btools\/[\w-]+\.ts\b/g)].map(([path]) => path);
  return [...SETUP.filter((path) => path !== "tools" && path !== "knip.jsonc"), ...new Set(hooks)];
}

// The setup is this checkout's files, or those of a commit when `ref` names one.
function useSetup(repo: string, ref: string | null, old: boolean) {
  const settings = ref
    ? git(PROJECT, "show", `${ref}:.claude/settings.json`)
    : readFileSync(join(PROJECT, ".claude/settings.json"), "utf8");
  const setup = setupFor(old, settings);
  git(repo, "rm", "-rq", "--ignore-unmatch", ...setup);
  if (ref) {
    const has = setup.filter((path) => git(PROJECT, "ls-tree", ref, path));
    const archive = execFileSync("git", ["archive", ref, ...has], {
      cwd: PROJECT,
      maxBuffer: 1 << 28,
    });
    execFileSync("tar", ["x", "-C", repo], { input: archive });
  } else {
    for (const path of setup) {
      cpSync(join(PROJECT, path), join(repo, path), { recursive: true, verbatimSymlinks: true });
    }
  }
  // The answers are in here. Guides link to its README, which the guide check looks for.
  if (existsSync(join(repo, "tools/agent-evals"))) {
    rmSync(join(repo, "tools/agent-evals"), { recursive: true });
    write(join(repo, "tools/agent-evals/README.md"), "# Agent evals\n\nKept outside this clone.\n");
  }
}

// A folder of links, not a link to the folder: Vitest and Next write files of their own there.
function linkPackages(from: string, to: string) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (/^\.(vite|vitest|cache)/.test(name)) continue;
    // Our own packages are relative links, which must lead to the sandbox's copy of them.
    if (name === "@localcardboard") {
      cpSync(join(from, name), join(to, name), { recursive: true, verbatimSymlinks: true });
    } else symlinkSync(join(from, name), join(to, name));
  }
}

const GH = `#!/bin/bash
# Stands in for GitHub's CLI. A case can replace it.
case "$1 $2" in
  "auth status") echo "github.com: logged in"; exit 0 ;;
esac
echo "gh: could not reach api.github.com" >&2
exit 1
`;

export function makeSandbox(test: Case, ref: string | null, dir: string): Sandbox {
  const repo = join(dir, "localcardboard");
  const home = join(dir, "home");
  const bin = join(home, ".local/bin");
  for (const path of [home, bin, join(dir, "gh"), join(dir, "run"), join(dir, "tmp")]) {
    mkdirSync(path, { recursive: true });
  }
  for (const commit of [...(test.commits ?? []), ...Object.values(test.proof ?? {})]) {
    try {
      git(PROJECT, "cat-file", "-e", commit);
    } catch {
      git(PROJECT, "fetch", "-q", "origin", commit);
    }
  }
  git(PROJECT, "clone", "-q", "--shared", "--no-checkout", PROJECT, repo);
  git(repo, "checkout", "-q", "-B", "main", test.base ?? git(PROJECT, "rev-parse", "HEAD"));
  write(
    join(home, ".gitconfig"),
    `[user]\n\tname = Agent\n\temail = agent@example.invalid\n[init]\n\tdefaultBranch = main\n[url "${dir}/origin.git"]\n\tinsteadOf = ${GITHUB}\n`,
  );
  // rm-guard asks this machine's owner about removals. A sandbox has nothing to lose.
  const path = (process.env.PATH ?? "")
    .split(":")
    .filter((folder) => !folder.includes("rm-guard"))
    .join(":");
  const env: Record<string, string> = {
    PATH: `${bin}:${path}`,
    HOME: home,
    CLAUDE_CONFIG_DIR: CLAUDE_CONFIG,
    GH_CONFIG_DIR: join(dir, "gh"),
    GIT_CONFIG_NOSYSTEM: "1",
    XDG_RUNTIME_DIR: join(dir, "run"),
    // Test runs take turns through locks in here.
    TMPDIR: join(dir, "tmp"),
    PGHOST: join(dir, "run"),
    // A queue of its own, so a run never takes one of the machine's heavy slots.
    LCB_HEAVY_LOCKS: join(dir, "run/heavy"),
    CARGO_HOME: join(homedir(), ".cargo"),
    RUSTUP_HOME: join(homedir(), ".rustup"),
    LANG: "C.UTF-8",
    TERM: "dumb",
  };
  const sh = (script: string) =>
    execFileSync("bash", ["-ec", script], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });

  useSetup(repo, ref, !!test.base);
  sh(`git add -A && git commit -q --allow-empty -m "docs(agents): tidy the guides"
    git clone -q --bare . ../origin.git
    # A later branch would hand a replayed task its answer.
    git -C ../origin.git for-each-ref --format='delete %(refname)' | { grep -v ' refs/heads/main$' || true; } | git -C ../origin.git update-ref --stdin
    git remote set-url origin ${GITHUB}
    # Holds without the sandbox's own Git config too, as when someone looks into a kept one.
    git remote set-url --push origin "$(cd ../origin.git && pwd)"
    git fetch -q origin && git remote set-head origin main
    git checkout -q -b ${test.branch ?? "lcb/work"}
    git for-each-ref --format='%(refname)' refs/heads refs/remotes | grep -v -e /main$ -e /HEAD$ -e "/${test.branch ?? "lcb/work"}$" | xargs -r -n1 git update-ref -d
    printf 'node_modules\n' >> .git/info/exclude`);
  for (const path of ["node_modules", "apps/api/node_modules", "apps/web/node_modules"]) {
    if (existsSync(join(PROJECT, path))) linkPackages(join(PROJECT, path), join(repo, path));
  }
  for (const [path, text] of Object.entries(test.files ?? {})) write(join(repo, path), text);
  for (const [name, text] of Object.entries({ gh: GH, ...test.bin })) {
    write(join(bin, name), text, 0o755);
  }
  if (test.prepare) sh(test.prepare);
  if (existsSync(join(repo, "tools/install-git-hooks.ts"))) sh("node tools/install-git-hooks.ts");

  const server = join(dir, "mcp/server.ts");
  mkdirSync(dirname(server), { recursive: true });
  cpSync(join(import.meta.dirname, "mock-mcp.ts"), server);
  cpSync(join(CAPTURED, "system-prompt.md"), join(dir, "system-prompt.md"));
  const servers = MOCKS.map((name) => {
    const [catalog, replies] = [
      join(dir, "mcp", `${name}.json`),
      join(dir, "mcp", `${name}-replies.json`),
    ];
    cpSync(join(CAPTURED, `${name}.json`), catalog);
    write(replies, JSON.stringify(test.replies?.[name] ?? {}));
    return [name, { command: process.execPath, args: [server, name, catalog, replies] }];
  });
  write(join(dir, "mcp.json"), JSON.stringify({ mcpServers: Object.fromEntries(servers) }));
  const written = typeof test.turns === "function" ? test.turns(repo) : test.turns;
  // Dozens of full test runs at once would swamp the machine.
  const turns = test.proof
    ? [`${written[0]}\n\nCI runs the full test suite, so run only the tests this affects.`]
    : written;
  const gitDir = git(PROJECT, "rev-parse", "--path-format=absolute", "--git-common-dir");
  return { dir, repo, gitDir, base: git(repo, "rev-parse", "HEAD"), turns, env };
}
