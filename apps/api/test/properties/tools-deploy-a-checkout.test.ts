import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { text } from "node:stream/consumers";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "../git-fixture";
import { runs } from "./runs";
import { ROOT } from "./tools-deploy-a-selector";

// The tools that look at a developer's checkout, run in throwaway ones.

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-checkout-laws-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const gitEnv = gitFixtureEnv();
const git = (cwd: string, args: string[], input = "") =>
  execFileSync("git", args, { cwd, env: gitEnv, input, encoding: "utf8", stdio: "pipe" }).trim();

function write(root: string, files: Record<string, string>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}
function commitAll(root: string) {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-qm", "change"]);
  return git(root, ["rev-parse", "HEAD"]);
}

// Names that Git quotes, that a shell would split, or that end a list early.
const name = fc.oneof(
  fc.stringMatching(/^[a-z]{1,5}$/),
  fc.constantFrom("two words", "é", 'a"b', "new\nline", "back\\slash", "-dash", "'", "日", "tab\t"),
);

describe("npm run dev:drift", { timeout: 60_000 }, () => {
  // One process runs the tool again and again, as loading it takes ten times as long.
  const DRIVER = `
import { createInterface } from "node:readline";
const print = (line) => process.stdout.write(line + "\\n");
let said;
console.log = console.error = (line) => said.push(line);
let run = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const { cwd, args } = JSON.parse(line);
  said = [];
  process.chdir(cwd);
  process.argv = [process.argv[0], "dev-drift.ts", ...args];
  await import(process.env.TOOL + "?run=" + ++run);
  print(JSON.stringify({ code: process.exitCode, said: said.join("\\n") }));
}
process.exitCode = 0;`;

  let tool: ReturnType<typeof startTool>;
  function startTool() {
    const bin = join(dir, "bin");
    const calls = join(dir, "calls");
    writeFileSync(calls, "");
    mkdirSync(bin);
    for (const name of ["npm", "systemctl"]) {
      const stub = `#!/bin/sh\necho "${name} $*" >>"$CALLS"\n`;
      writeFileSync(join(bin, name), stub, { mode: 0o755 });
    }
    // Says that both services run from the folder the tool is in, and passes on all but an install.
    const show = `#!/bin/sh\n[ "$2" != show ] || exec pwd\necho "systemctl $*" >>"$CALLS"\n`;
    writeFileSync(join(bin, "systemctl"), show, { mode: 0o755 });
    const driver = join(dir, "driver.mjs");
    writeFileSync(driver, DRIVER);
    const child = spawn(process.execPath, ["--import", "tsx", driver], {
      env: {
        ...gitEnv,
        ...{ CALLS: calls, PATH: `${bin}:${process.env.PATH}`, LCB_SEARCH_SOCKET: "" },
        // No database is there, so the tool stops at the migrations, before any build.
        DATABASE_URL: "postgresql://localhost/none?host=/nonexistent",
        TOOL: pathToFileURL("src/tools/dev-drift.ts").href,
      },
    });
    const broken = text(child.stderr);
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function drift(cwd: string, ...args: string[]) {
      child.stdin.write(`${JSON.stringify({ cwd, args })}\n`);
      const line = await lines.next();
      if (line.done) throw new Error(`The tool's process stopped: ${await broken}`);
      return JSON.parse(line.value) as { code: number; said: string };
    }
    async function stop() {
      child.stdin.end();
      if (child.exitCode === null) await once(child, "exit");
    }
    return { drift, stop, calls: () => readFileSync(calls, "utf8").split("\n").filter(Boolean) };
  }
  beforeAll(() => {
    tool = startTool();
  });
  afterAll(() => tool.stop());

  // The tool knows the API's folder by this file.
  const API = { "src/tools/lcb-verify.sh": "", "package.json": "{}" };
  const nested = (files: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(files).map(([path, content]) => [`apps/api/${path}`, content]),
    );

  it("lists every untracked file of the repository, and names each wrong package once (#1107, #1109)", async () => {
    const folder = fc.constantFrom(
      "",
      "apps/",
      "apps/api/",
      "apps/api/src/",
      "apps/web/",
      "docs/a b/",
    );
    const untracked = fc.uniqueArray(
      fc.tuple(folder, name, fc.constantFrom("", ".ts", ".log")).map((parts) => parts.join("")),
      { minLength: 1, maxLength: 12 },
    );
    // The version each manifest wants, if it lists the package, and those installed.
    const version = fc.constantFrom("1.0.0", "2.0.0");
    const wanted = fc.record({ version, kind: fc.constantFrom("dependencies", "devDependencies") });
    const installed = fc.option(version, { freq: 2, nil: undefined });
    const packages = fc.uniqueArray(
      fc.record({
        name: fc.constantFrom("a", "b", "c", "d", "e", "@s/a", "@s/b", "@t/a"),
        root: fc.option(wanted, { nil: undefined }),
        api: fc.option(wanted, { nil: undefined }),
        installed,
        beside: installed,
      }),
      { minLength: 1, maxLength: 8, selector: ({ name }) => name },
    );
    // The bugs as they were: a file beside apps/api, and a package that both manifests list.
    const wants = { version: "1.0.0", kind: "dependencies" } as const;
    const twice = {
      name: "a" as const,
      root: wants,
      api: wants,
      installed: undefined,
      beside: undefined,
    };
    const hoisted = { ...twice, name: "b" as const, root: undefined, installed: "1.0.0" as const };
    const beside = { ...hoisted, name: "c" as const, beside: "2.0.0" as const };
    let run = 0;
    const ran: string[] = [];
    await fc.assert(
      fc.asyncProperty(fc.boolean(), untracked, packages, async (inApps, files, packages) => {
        const root = join(dir, `listed-${++run}`);
        const api = inApps ? join(root, "apps/api") : root;
        const manifest = (side: "root" | "api") => {
          const wants = packages.filter((each) => each[side]);
          const only = (kind: string) =>
            Object.fromEntries(
              wants
                .filter((each) => each[side]!.kind === kind)
                .map((each) => [each.name, each[side]!.version]),
            );
          return {
            dependencies: only("dependencies"),
            devDependencies: only("devDependencies"),
          };
        };
        const workspaces = {
          "": manifest("root"),
          ...(inApps ? { "apps/api": manifest("api") } : {}),
        };
        const ignored = ".gitignore:node_modules/ *.log apps/api/src/off".split(":");
        write(root, {
          [ignored[0]!]: ignored[1]!.replaceAll(" ", "\n"),
          "bun.lock": JSON.stringify({ workspaces }),
          ...(inApps ? { "package.json": "{}", ...nested(API) } : API),
        });
        git(root, ["init", "-q", "-b", "main", "--template="]);
        commitAll(root);
        git(root, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
        write(root, Object.fromEntries(files.map((file) => [file, "mine"])));
        for (const { name, installed, beside } of packages) {
          const at = (version: string) => ({
            [`node_modules/${name}/package.json`]: JSON.stringify({ name, version }),
          });
          if (installed) write(root, at(installed));
          if (beside && inApps) write(api, at(beside));
        }

        const { code, said } = await tool.drift(api, "--no-fetch");
        expect(code, said).toBe(1);
        const listed = [...said.matchAll(/^Untracked: (".*")$/gm)].map(
          ([, file]) => JSON.parse(file!) as string,
        );
        const kept = new Set(["package.json", "bun.lock", ".gitignore"]);
        const own = files.filter((file) => !file.endsWith(".log") && !kept.has(file));
        expect(listed.sort()).toEqual(own.sort());

        const wrong = packages.flatMap(({ name, root, api, installed, beside }) => {
          const fromApi = inApps ? (beside ?? installed) : installed;
          const off =
            (root && installed !== root.version) || (inApps && api && fromApi !== api.version);
          return off ? [name] : [];
        });
        const named = /^Dependencies: missing or mismatched: (.*)$/m.exec(said)?.[1];
        expect((named?.split(", ") ?? []).sort(), said).toEqual(wrong.sort());
        ran.push(...wrong);
      }),
      { ...runs(7), examples: [[true, ["docs/a b/new.ts"], [twice, hoisted, beside]]] },
    );
    expect(ran.length).toBeGreaterThan(0);
  });

  it("changes a checkout only from the folder that is the API at both ends of a move (#1109)", async () => {
    const places = { root: "", apps: "apps/api" };
    const FLAGS = [["--no-fetch"], ["--fix"]];
    // Folders that each place could be mistaken for: every one holds what a build would need.
    const leftovers = {
      "apps/web/package.json": "{}",
      "src/old.ts": "",
      "bun.lock": '{"workspaces":{"":{}}}',
    };
    for (const [before, after] of [
      ["root", "root"],
      ["apps", "apps"],
      ["root", "apps"],
      ["apps", "root"],
    ] as const) {
      const origin = join(dir, `${before}-to-${after}`);
      const root = `${origin}-checkout`;
      const files = (at: keyof typeof places) => (at === "root" ? API : nested(API));
      mkdirSync(origin);
      git(origin, ["init", "-q", "-b", "main", "--template="]);
      write(origin, { ...files(before), ...leftovers, "docs/tracked": "" });
      const old = commitAll(origin);
      git(dir, ["clone", "-q", "--template=", origin, root]);
      if (before !== after) git(origin, ["rm", "-rq", ...Object.keys(files(before))]);
      write(origin, { ...files(after), ...leftovers, "docs/tracked": "newer" });
      const main = commitAll(origin);
      mkdirSync(join(root, "apps/api"), { recursive: true });

      for (const folder of ["", "apps/api", "apps/web"]) {
        for (const flags of FLAGS) {
          const context = `${before} to ${after}, in ${folder || "the root"}, ${flags.join(" ")}`;
          const { code, said } = await tool.drift(join(root, folder), ...flags);
          expect(code, context).toBe(1);
          const allowed = folder === places[before] && folder === places[after];
          const moves = allowed && flags.includes("--fix");
          expect(
            { head: git(root, ["rev-parse", "HEAD"]), edits: git(root, ["status", "--porcelain"]) },
            `${context}\n${said}`,
          ).toEqual({ head: moves ? main : old, edits: "" });
          if (folder !== places[before]) expect(said, context).toContain("Use the API directory");
          if (moves) git(root, ["reset", "-q", "--hard", old]);
        }
      }
    }
    expect(tool.calls()).toEqual([]);
  });
});

describe("the ignore list", { timeout: 60_000 }, () => {
  it("keeps agents' worktrees and test reports out of Git, and reports out of the format check (#58, #79)", () => {
    const root = join(dir, "ignored");
    mkdirSync(root);
    for (const file of [".gitignore", ".oxfmtrc.jsonc"])
      copyFileSync(join(ROOT, file), join(root, file));
    git(root, ["init", "-q", "-b", "main", "--template="]);
    commitAll(root);
    const part = fc.oneof(
      name,
      fc.constantFrom(".git", ".env", "package.json", "src", "results.json", ".vitest", "a.ts"),
    );
    const inside = fc
      .tuple(
        fc.constantFrom(".claude/worktrees", ".vitest"),
        fc.array(part, { minLength: 1, maxLength: 5 }),
      )
      .map(([top, parts]) => [top, ...parts].join("/"));
    fc.assert(
      fc.property(fc.array(inside, { minLength: 10, maxLength: 30 }), (paths) => {
        // It exits with 1 if it ignores none of them.
        const check = {
          cwd: root,
          env: gitEnv,
          input: paths.join("\0"),
          encoding: "utf8",
        } as const;
        const { stdout } = spawnSync("git", ["check-ignore", "-z", "--stdin"], check);
        expect(new Set(stdout.split("\0").filter(Boolean))).toEqual(new Set(paths));
      }),
      runs(20),
    );
    // Reports no formatter would write, and a whole copy of a repository.
    write(root, {
      ".vitest/results.json": '{"numTotalTests":1,\n\n"testResults":[ ]}',
      ".vitest/deep/er/a.ts": "const  a=1",
      ".claude/worktrees/agent-1/package.json": "{}",
      ".claude/worktrees/agent-1/.git": "gitdir: elsewhere",
      ".claude/worktrees/agent-1/src/a.ts": "export const a = 1;\n",
      ".claude/kept.json": "{}\n",
    });
    expect(git(root, ["status", "--porcelain", "--untracked-files=all"])).toBe(
      "?? .claude/kept.json",
    );
    const checked = execFileSync(join(ROOT, "node_modules/.bin/oxfmt"), ["--check", "."], {
      ...{ cwd: root, encoding: "utf8", stdio: "pipe" },
    });
    expect(checked).toContain("All matched files use the correct format.");
  });
});
