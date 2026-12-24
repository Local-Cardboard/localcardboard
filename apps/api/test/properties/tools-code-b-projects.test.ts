import { execFile, execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitFixtureEnv, worktreeRoot } from "../git-fixture";
import { runs } from "./runs";

const ROOT = worktreeRoot(join(import.meta.dirname, "../.."));
const PROJECTS = [".", "apps/api", "apps/web"];

let scratch: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "lcb-projects-")));
  const settings = ["package.json", ".gitignore", ".oxfmtrc.jsonc", "oxlint.config.ts"];
  for (const file of [...settings, ...PROJECTS.map((path) => join(path, "tsconfig.json"))]) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(scratch, file));
  }
  symlinkSync(join(ROOT, "node_modules"), join(scratch, "node_modules"));
});

afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function write(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(scratch, path)), { recursive: true });
    writeFileSync(join(scratch, path), text);
  }
}

/** Runs a check as npm run does. A check that finds something wrong exits with a code. */
function check(cwd: string, command: string, ...args: string[]) {
  return new Promise<{ code: unknown; stdout: string }>((resolve) => {
    const bin = command === "bun" ? "bun" : join(ROOT, "node_modules/.bin", command);
    const options = { cwd, maxBuffer: 64 * 1024 * 1024 };
    execFile(bin, args, options, (error, stdout) => resolve({ code: error?.code ?? 0, stdout }));
  });
}

/** The files each TypeScript project includes, as paths from the root. */
async function included(root: string): Promise<Map<string, string[]>> {
  const listed = PROJECTS.map(async (project): Promise<[string, string[]]> => {
    const { stdout } = await check(root, "tsc", "-p", project, "--showConfig");
    const { files = [] } = JSON.parse(stdout) as { files?: string[] };
    return [project, files.map((file) => posix.join(project, file))];
  });
  return new Map(await Promise.all(listed));
}

const owner = (path: string) => PROJECTS.find((project) => path.startsWith(`${project}/`)) ?? ".";
const owned = (paths: string[]) =>
  PROJECTS.map((project) => [project, paths.filter((path) => owner(path) === project).sort()]);
const among = (projects: Map<string, string[]>, paths: string[]) =>
  [...projects].map(([project, files]) => [
    project,
    files.filter((file) => paths.includes(file)).sort(),
  ]);

describe("the TypeScript project of a file", { timeout: 60_000 }, () => {
  // Bug: .mts files were in no project, so nothing checked their types (#460).
  it("is the one that owns its folder, for every tracked file", async () => {
    const list = ["ls-files", "-z", "*.ts", "*.tsx", "*.mts", "*.cts"];
    const tracked = execFileSync("git", list, { cwd: ROOT, env: gitFixtureEnv(), encoding: "utf8" })
      .split("\0")
      .filter((path) => path && existsSync(join(ROOT, path)));
    expect(tracked.length).toBeGreaterThan(100);
    expect(among(await included(ROOT), tracked)).toEqual(owned(tracked));
  });

  it("is the one that owns its folder, for any file somebody may add", async () => {
    const start = fc.constantFrom(
      ...["", "tools", "docs/api", "packages/contracts", "packages/new/src", "deploy"],
      ...["apps/api", "apps/api/src/app/api/new", "apps/api/test", "apps/web", "apps/web/lib"],
      "apps/new",
    );
    const folder = fc.constantFrom("deep", "[id]", "(shop)", "x.y", "_own", "test", "a b");
    const ending = fc.constantFrom("ts", "tsx", "mts", "cts", "d.mts", "d.ts", "test.ts");
    const path = fc
      .tuple(start, fc.array(folder, { maxLength: 3 }), ending)
      .map(([from, folders, end]) => [from, ...folders, `new.${end}`].filter(Boolean).join("/"));
    // TypeScript passes over a folder that starts with a dot. The root project names those
    // that hold code of ours. .claude links to .agents.
    const dotted = fc
      .tuple(
        fc.constantFrom(".github", ".agents/skills/new"),
        fc.array(folder, { maxLength: 2 }),
        fc.constantFrom("ts", "mts", "cts"),
      )
      .map(([from, folders, end]) => [from, ...folders, `new.${end}`].join("/"));
    const file = fc.oneof({ weight: 5, arbitrary: path }, { weight: 1, arbitrary: dotted });
    // TypeScript refuses to list a project with no files.
    write(Object.fromEntries(PROJECTS.map((project) => [join(project, "always.ts"), ""])));
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(file, { minLength: 25, maxLength: 40 }), async (made) => {
        // Each gets a name of its own, as TypeScript skips a.d.ts beside a.ts.
        const paths = made.map((one, n) => one.replace(/new(?=\.[^/]+$)/, `new${n}`));
        write(Object.fromEntries(paths.map((one) => [one, "export {};\n"])));
        const found = among(await included(scratch), paths);
        for (const one of paths) rmSync(join(scratch, one));
        expect(found).toEqual(owned(paths));
      }),
      { ...runs(4), endOnFailure: true },
    );
  });
});

const CONTENT = {
  valid: "export const fine = 1;\n",
  syntax: "export const = ;\n",
  "missing page": 'import "../../app/gone/page.js";\nexport {};\n',
  "clashing global":
    "declare global {\n  interface Window {\n    cards: number;\n  }\n}\nexport {};\n",
  "wrong type": 'export const cards: number = "three";\n',
};
type Content = keyof typeof CONTENT;
const content = fc.constantFrom(...(Object.keys(CONTENT) as Content[]));

describe("route types a stopped dev server left behind", { timeout: 60_000 }, () => {
  const FILES = {
    "src/ok.ts": "declare global {\n  interface Window {\n    cards: string;\n  }\n}\nexport {};\n",
    ".next/types/validator.ts": "export {};\n",
  };
  // As npm run typecheck and the pre-push hook run it.
  const typecheck = (app: string) =>
    check(join(scratch, app), "bun", "check", "--no-script", "--no-pretty");
  const errorFiles = ({ code, stdout }: Awaited<ReturnType<typeof check>>) => ({
    code,
    files: [
      ...new Set([...stdout.matchAll(/^(\S+)\(\d+,\d+\): error/gm)].map(([, file]) => file)),
    ].sort(),
  });

  // Bug: .next/dev still named a page that had moved, so a correct commit failed (#567).
  it("change nothing in the typecheck, while the same files from next typegen still count", async () => {
    const file = fc.tuple(
      fc.constantFrom("", "types", "types/app", "server/app/deep", "cache"),
      fc.constantFrom("ts", "d.ts", "tsx"),
      content,
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("apps/api", "apps/web"),
        fc.array(file, { minLength: 1, maxLength: 5 }),
        async (app, files) => {
          const under = (folder: string) =>
            Object.fromEntries(
              files.map(([deep, end, kind], n) => [
                posix.join(app, folder, deep, `left${n}.${end}`),
                CONTENT[kind],
              ]),
            );
          write(
            Object.fromEntries(
              Object.entries(FILES).map(([path, text]) => [join(app, path), text]),
            ),
          );
          write(under(".next/dev"));
          const left = errorFiles(await typecheck(app));
          rmSync(join(scratch, app, ".next/dev"), { recursive: true });
          expect(left).toEqual({ code: 0, files: [] });

          write(under(".next/types"));
          const made = errorFiles(await typecheck(app));
          rmSync(join(scratch, app), { recursive: true });
          mkdirSync(join(scratch, app));
          copyFileSync(join(ROOT, app, "tsconfig.json"), join(scratch, app, "tsconfig.json"));
          // Next writes .ts files there. Of a .d.ts file only the syntax counts (skipLibCheck).
          // With a syntax error anywhere, TypeScript reports no others.
          const named = files.flatMap(([deep, end, kind], n) =>
            end === "tsx"
              ? []
              : [{ end, kind, path: posix.join(".next/types", deep, `left${n}.${end}`) }],
          );
          const broken = named.filter(({ kind }) => kind === "syntax");
          const typed = named.filter(
            ({ end, kind }) => end === "ts" && (kind === "missing page" || kind === "wrong type"),
          );
          const wrong = (broken.length > 0 ? broken : typed).map(({ path }) => path);
          expect(made.files).toEqual(expect.arrayContaining(wrong));
          if (wrong.length > 0) expect(made.code).toBe(1);
        },
      ),
      {
        ...runs(8),
        examples: [
          ["apps/api", [["types", "ts", "missing page"]]],
          ["apps/web", [["types", "ts", "missing page"]]],
        ],
      },
    );
  });
});

describe("the root's checks", { timeout: 60_000 }, () => {
  // Bug: they read every agent worktree's copy of the repository too (#58).
  it("say the same with any files in an agent's worktree as with none", async () => {
    // One of the root's own files for each check to find, so none passes by reading nothing.
    write({
      "tools/lint.ts": "var old = 1;\nexport { old };\n",
      "tools/format.ts": "export   const a = 1\n",
      "tools/type.ts": CONTENT["wrong type"],
    });
    cpRules();
    const checks = async () => {
      const [lint, format, types] = await Promise.all([
        check(scratch, "oxlint", "--format", "unix"),
        check(scratch, "oxfmt", "--check", "."),
        check(scratch, "bun", "check", "--no-script", "--no-pretty"),
      ]);
      const plain = ({ code, stdout }: Awaited<ReturnType<typeof check>>) => ({
        code,
        // Times and thread counts differ from run to run.
        lines: stdout
          .replaceAll(/\(?\[?\b[\d.]+ ?m?s\b\]?\)?|using \d+ threads/g, "")
          .split("\n")
          .sort(),
      });
      return { lint: plain(lint), format: plain(format), types: plain(types) };
    };
    const alone = await checks();
    expect(JSON.stringify(alone.lint)).toContain("tools/lint.ts");
    expect(JSON.stringify(alone.format)).toContain("tools/format.ts");
    expect(JSON.stringify(alone.types)).toContain("tools/type.ts");

    const BAD = {
      ts: ["var old = 1;\nexport   { old }\n", CONTENT["wrong type"], CONTENT.syntax],
      tsx: ["var old = <p>1</p>;\nexport   { old }\n"],
      mts: ["var old: string = 1;\nexport   { old }\n"],
      mjs: ["var old = 1;\nexport   { old }\n"],
      json: ['{"a":1,   "b":[1,2]}\n', "{ not json"],
      jsonl: ['{"a":1}\n{"a"  :2}\n'],
      css: ["a{color:red}\n"],
    };
    const file = fc
      .tuple(
        fc.constantFrom("agent", "wf_1-2", "a.b"),
        fc.constantFrom("", "apps/api/src", "apps/web/app", "tools", ".github", "test/fixtures"),
        fc
          .constantFrom(...(Object.keys(BAD) as (keyof typeof BAD)[]))
          .chain((end) => fc.tuple(fc.constant(end), fc.constantFrom(...BAD[end]))),
      )
      .map(([name, folder, [end, text]]) => ({ folder: posix.join(name, folder), end, text }));
    await fc.assert(
      fc.asyncProperty(fc.array(file, { minLength: 5, maxLength: 20 }), async (some) => {
        // Always one that every check would report.
        const files = [{ folder: "agent/tools", end: "ts", text: BAD.mts[0]! }, ...some];
        write(
          Object.fromEntries(
            files.map(({ folder, end, text }, n) => [
              `.claude/worktrees/${folder}/copy${n}.${end}`,
              text,
            ]),
          ),
        );
        const beside = await checks();
        rmSync(join(scratch, ".claude"), { recursive: true });
        expect(beside).toEqual(alone);
      }),
      { ...runs(1), endOnFailure: true },
    );
  });

  // The lint rules that oxlint.config.ts loads.
  function cpRules() {
    for (const folder of ["tools/lint", "apps/web/scripts"]) {
      mkdirSync(dirname(join(scratch, folder)), { recursive: true });
      symlinkSync(join(ROOT, folder), join(scratch, folder));
    }
  }
});
