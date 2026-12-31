// The Git hooks every worktree shares: which checkout's version runs, what it needs first, which
// checks it starts, and what a commit or push can get past.
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitFixtureEnv } from "../git-fixture";
import { runs } from "./runs";
import { bash, eachCase, REPO, repoFile, write } from "./tools-deploy-b-scripts";

const HOOKS = ["pre-commit", "pre-push"] as const;
const RUNNERS = ["npx", "npm", "bunx", "bun", "pnpm", "yarn"];
const RUNS = ["node_modules/.bin/next", "node_modules/.bin/lint-staged"];
// Without one of these, next typegen installs packages or downloads its compiler.
const TYPES = [
  "node_modules/typescript/package.json",
  "node_modules/@types/react/index.d.ts",
  "node_modules/@types/node/index.d.ts",
  "node_modules/@next/swc-linux-x64-gnu/package.json",
  "node_modules/@next/swc-linux-x64-gnu/next-swc.linux-x64-gnu.node",
];
const NEEDS = { "pre-commit": [...RUNS, ...TYPES], "pre-push": TYPES };

let dir: string;
let installed: string;
let path: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "lcb-hooks-")));
  // The installed copies, outside every checkout.
  installed = join(dir, "installed");
  cpSync(join(REPO, "tools/git-hooks"), installed, { recursive: true });
  // Each stand-in names itself in the case's list of calls. A package runner also leaves the file
  // the real one left.
  for (const runner of RUNNERS) {
    write(
      join(dir, "bin", runner),
      `#!/bin/sh\necho "${runner} $*" >>"$CALLED"\n: >package-lock.json\n`,
    );
  }
  write(
    join(dir, "bin/node"),
    `#!/bin/sh\necho "node $*" >>"$CALLED"\ncase $1 in *pre-push.ts) cat ;; esac\n[ "$1" != "$FAILS" ]\n`,
  );
  path = `${join(dir, "bin")}:${process.env.PATH}`;
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function install(folder: string, files: readonly string[]) {
  for (const file of files) {
    const tool = basename(file);
    write(
      join(folder, file),
      `#!/bin/sh\necho "${tool} $*" >>"$CALLED"\n[ "${tool}\${2:+ $2}" != "$FAILS" ]\n`,
    );
  }
}
const calls = (folder: string) =>
  existsSync(`${folder}.called`)
    ? readFileSync(`${folder}.called`, "utf8").trimEnd().split(/ *\n/)
    : [];
const setup = (folder: string, fails = "nothing") =>
  `export PATH="${path}" CALLED="${folder}.called" FAILS="${fails}"`;
const filesIn = (folder: string) => readdirSync(folder, { recursive: true }).toSorted();

function subsets<T>(all: readonly T[]): T[][] {
  return all.reduce<T[][]>((sets, one) => [...sets, ...sets.map((set) => [...set, one])], [[]]);
}

describe("a Git hook in a checkout with packages missing", () => {
  // The commit hook once ran npx, which downloaded the newest next (LCB-348), and next typegen
  // can install the packages it lacks (#1166).
  it.each(HOOKS)(
    "stops the %s before running or writing anything, whichever are missing",
    async (hook) => {
      const needs = NEEDS[hook];
      const cases = subsets(needs);
      const before = new Map<string, unknown>();
      const results = await eachCase(
        dir,
        cases,
        `sh "${installed}/${hook}" origin url <<<'refs/heads/a ${"a".repeat(40)} refs/heads/a ${"0".repeat(40)}'`,
        (folder, present) => {
          write(join(folder, "apps/api/src/tools/pre-push.ts"), "");
          install(folder, present);
          before.set(folder, filesIn(folder));
          return setup(folder);
        },
      );
      expect(results).toHaveLength(2 ** needs.length);
      for (const { one: present, folder, status, err } of results) {
        const missing = needs.filter((file) => !present.includes(file));
        expect({ status, missing, err }).toMatchObject({ status: missing.length > 0 ? 1 : 0 });
        expect(filesIn(folder)).toEqual(before.get(folder));
        if (missing.length === 0) continue;
        expect(calls(folder), `without ${missing.join(", ")}`).toEqual([]);
        const [, named, command] = /: (\S+) is missing\. Run (.+)\n$/.exec(err) ?? [];
        expect(command).toBe("bun install --frozen-lockfile");
        const pattern = new RegExp(`^${named!.replaceAll(".", "\\.").replaceAll("*", ".*")}$`);
        expect(
          missing.some((file) => pattern.test(file)),
          named,
        ).toBe(true);
      }
    },
    300_000,
  );
});

describe("the pre-commit hook", () => {
  // A commit of Markdown alone once checked no guide (#357), an unformatted file could be
  // committed (#78), and npm asked its registry about itself during a commit (LCB-380).
  it("runs each step once for any staged change and lets only a guide warning through", async () => {
    const repo = join(dir, "staged.git");
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, env: gitFixtureEnv(), encoding: "utf8" }).trim();
    git("init", "-q", "--bare", repo);
    const blob = git("--git-dir", repo, "hash-object", "-w", "/dev/null");
    const names = [
      "a.md",
      "docs/b.md",
      "apps/api/c.ts",
      "apps/web/w.tsx",
      "packages/p.ts",
      "d.css",
      "e.json",
    ];
    const FAILS = ["nothing", "next api", "next web", "lint-staged", "guides"] as const;
    const update = (lines: string[]) => {
      const quoted = lines.map((line) => `'${line}'`).join(" ");
      return `printf '%s\\n' ${quoted} | git update-index --index-info`;
    };
    const guidesIn = (api: string, own: boolean) =>
      `${own ? `${api}/src/` : ""}tools/check-guides.ts`;
    const entry = (name: string, mode = "100644") => `${mode} ${blob}\t${name}`;
    const variantPath = (prefix: string, name: string) =>
      name.includes("/") ? name.replace(/\/([^/]+)$/, `/${prefix}-$1`) : `${prefix}/${name}`;
    const isJsTs = (name: string) => /\.(?:[cm]?[jt]s|[jt]sx)$/.test(name);
    const env = `export GIT_DIR="${repo}" GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a`;
    const made = await bash(
      `${env}; git read-tree --empty; ${update(names.map((name) => entry(name)))}; git update-ref HEAD $(git commit-tree -m start $(git write-tree))`,
      { env: { PATH: process.env.PATH, HOME: dir }, cwd: dir },
    );
    expect(made).toEqual({ status: 0, out: "" });

    const staged = fc
      .record({
        kind: fc.constantFrom("changes", "deletes", "renames", "adds"),
        names: fc.oneof(
          fc.constantFrom<string[][]>(["a.md"], ["docs/b.md"], ["a.md", "docs/b.md"]),
          fc.subarray(names, { minLength: 1 }),
        ),
      })
      .map(({ kind, names: touched }) => ({ kind, touched }));
    const each = fc.record({
      api: fc.constantFrom<string[]>("apps/api", "."),
      web: fc.boolean(),
      ownGuides: fc.boolean(),
      fails: fc.constantFrom(...FAILS),
      staged,
    });
    const usual = { api: "apps/api", web: true, ownGuides: false, fails: FAILS[0] };
    await fc.assert(
      fc.asyncProperty(fc.array(each, { minLength: 15, maxLength: 15 }), async (cases) => {
        const results = await eachCase(
          dir,
          cases,
          `sh "${installed}/pre-commit"`,
          (folder, { api, web, ownGuides, fails, staged: { kind, touched } }) => {
            const guides = guidesIn(api, ownGuides);
            install(folder, NEEDS["pre-commit"]);
            write(join(folder, api, "src/tools/pre-push.ts"), "");
            write(join(folder, guides), "");
            if (web) write(join(folder, "apps/web/package.json"), "{}");
            const lines = touched.flatMap((name) => {
              if (kind === "changes") return [entry(name, "100755")];
              if (kind === "adds") return [entry(variantPath("new", name))];
              const gone = `0 ${"0".repeat(40)}\t${name}`;
              return kind === "deletes" ? [gone] : [gone, entry(variantPath("moved", name))];
            });
            const failing: Record<string, string> = {
              "next api": `next ${api}`,
              "next web": "next apps/web",
              guides,
            };
            return `${env} GIT_INDEX_FILE="${folder}.index"; git read-tree HEAD
              ${update(lines)}
              ${setup(folder, failing[fails] ?? fails)}`;
          },
        );
        for (const { one, folder, status, err } of results) {
          const {
            api,
            web,
            ownGuides,
            fails,
            staged: { kind, touched },
          } = one;
          const activePaths =
            kind === "deletes"
              ? []
              : touched.map((name) =>
                  kind === "changes" ? name : variantPath(kind === "adds" ? "new" : "moved", name),
                );
          const needWeb = web && activePaths.some((p) => isJsTs(p) && p.startsWith("apps/web/"));
          const needApi = activePaths.some(
            (p) =>
              isJsTs(p) &&
              (p.startsWith("apps/api/") || (api === "." && !p.startsWith("apps/web/"))),
          );
          const typegen = [
            ...(needApi ? [{ name: "next api", call: `next typegen ${api}` }] : []),
            ...(needWeb ? [{ name: "next web", call: "next typegen apps/web" }] : []),
          ];
          const typegenFailed = typegen.some(({ name }) => name === fails);
          const recorded = calls(folder);
          expect(recorded.slice(0, typegen.length).sort(), JSON.stringify(one)).toEqual(
            typegen.map(({ call }) => call).sort(),
          );
          const rest = typegenFailed
            ? []
            : fails === "lint-staged"
              ? ["lint-staged"]
              : ["lint-staged", `node ${guidesIn(api, ownGuides)}`];
          expect(recorded.slice(typegen.length), JSON.stringify(one)).toEqual(rest);
          const stopped = typegenFailed || fails === "lint-staged";
          expect({ one, status }).toMatchObject({ status: stopped ? 1 : 0 });
          expect(err.includes("Guide check failed")).toBe(!stopped && fails === "guides");
        }
      }),
      {
        ...runs(3),
        examples: [
          [
            [
              { ...usual, staged: { kind: "changes", touched: ["a.md"] } },
              { ...usual, staged: { kind: "deletes", touched: ["docs/b.md"] } },
              { ...usual, staged: { kind: "changes", touched: ["packages/p.ts"] } },
              { ...usual, api: ".", staged: { kind: "changes", touched: ["packages/p.ts"] } },
              {
                ...usual,
                fails: "lint-staged",
                staged: { kind: "changes", touched: ["apps/api/c.ts"] },
              },
              {
                ...usual,
                fails: "next web",
                staged: { kind: "changes", touched: ["apps/web/w.tsx"] },
              },
              {
                ...usual,
                staged: { kind: "changes", touched: ["apps/api/c.ts", "apps/web/w.tsx"] },
              },
              {
                ...usual,
                fails: "next api",
                staged: { kind: "changes", touched: ["apps/api/c.ts", "apps/web/w.tsx"] },
              },
              { ...usual, fails: "guides", staged: { kind: "deletes", touched: ["a.md"] } },
            ],
          ],
        ],
        endOnFailure: true,
      },
    );
  }, 300_000);

  // #78 committed a file that its own lint run had not read.
  it("passes exactly when the staged text of every file is clean, whatever else is on disk", async () => {
    const TEXTS = {
      clean: "export const shop = 1;\n",
      unformatted: "export const   shop = 1",
      wrong: "debugger;\nexport const shop = 1;\n",
    };
    const text = fc.constantFrom(...(Object.keys(TEXTS) as (keyof typeof TEXTS)[]));
    const file = fc.record({
      staged: fc.oneof({ weight: 2, arbitrary: fc.constant("clean" as const) }, text),
      unstaged: fc.option(text),
    });
    const commit = fc.array(file, { minLength: 1, maxLength: 3 });
    const env = { ...gitFixtureEnv(), PATH: process.env.PATH };
    const { "lint-staged": lintStaged } = JSON.parse(repoFile("package.json"));
    let made = 0;
    async function check(
      files: { staged: keyof typeof TEXTS; unstaged: keyof typeof TEXTS | null }[],
    ) {
      const repo = join(dir, `commit-${made++}`);
      write(
        join(repo, "package.json"),
        JSON.stringify({ private: true, "lint-staged": lintStaged }),
      );
      write(join(repo, ".oxlintrc.json"), JSON.stringify({ rules: { "no-debugger": "error" } }));
      write(join(repo, ".gitignore"), "*\n!*.ts\n");
      const bin = join(repo, "node_modules/.bin");
      install(repo, [...RUNS.slice(0, 1), ...TYPES]);
      for (const tool of ["lint-staged", "oxfmt", "oxlint", "tsrs-lint"]) {
        symlinkSync(join(REPO, "node_modules/.bin", tool), join(bin, tool));
      }
      // Oxlint finds tsrs-lint, which reads types, in .bin or on the PATH, and TypeScript in the checkout.
      write(join(repo, "tsconfig.json"), JSON.stringify({ compilerOptions: { strict: true } }));
      write(join(repo, "apps/api/src/tools/pre-push.ts"), "");
      write(join(repo, "tools/check-guides.ts"), "");
      const commands = ["git init -q", "git commit -q --allow-empty -m start"];
      for (const [i, { staged, unstaged }] of files.entries()) {
        write(join(repo, `${i}.staged`), TEXTS[staged]);
        commands.push(`cp ${i}.staged ${i}.ts; git add ${i}.ts`);
        if (unstaged) {
          write(join(repo, `${i}.unstaged`), TEXTS[unstaged]);
          commands.push(`cp ${i}.unstaged ${i}.ts`);
        }
      }
      const state = "git ls-files -s; cat *.ts";
      const result = await bash(
        `set -e; ${commands.join("\n")}
          (${state}) >before
          status=0; CALLED=called FAILS=nothing sh "${installed}/pre-commit" >log 2>&1 || status=$?
          (${state}) >after; cmp before after || status=changed
          echo $status; cat log`,
        {
          env: { ...env, PATH: `${dirname(process.execPath)}:${env.PATH}` },
          cwd: repo,
        },
      );
      const clean = files.every(({ staged }) => staged === "clean");
      const [status] = result.out.split("\n");
      expect({ files, status, out: result.out }).toMatchObject({ status: clean ? "0" : "1" });
    }
    await fc.assert(
      fc.asyncProperty(fc.tuple(commit, commit, commit), async (commits) => {
        const results = await Promise.allSettled(commits.map(check));
        for (const result of results) if (result.status === "rejected") throw result.reason;
      }),
      {
        ...runs(1),
        examples: [
          [
            [
              [{ staged: "unformatted", unstaged: "clean" }],
              [{ staged: "clean", unstaged: "wrong" }],
              [
                { staged: "clean", unstaged: null },
                { staged: "wrong", unstaged: null },
              ],
            ],
          ],
        ],
        endOnFailure: true,
      },
    );
  }, 300_000);
});

describe("the pre-push hook", () => {
  // In a checkout with the other layout, the shared hook once printed that nothing was checked
  // and let the push go (#1096).
  it("lets a push through unchecked only if it deletes every ref it names", async () => {
    const zero = "0".repeat(40);
    const ref = fc.constantFrom<string[]>(
      `(delete) ${zero} refs/heads/old ${"a".repeat(40)}`,
      `refs/heads/new ${"b".repeat(40)} refs/heads/new ${zero}`,
      `refs/heads/a ${"c".repeat(40)} refs/heads/a ${"a".repeat(40)}`,
      `refs/tags/delete ${"c".repeat(40)} refs/tags/delete ${zero}`,
    );
    const deletion = fc.constant<string>(`(delete) ${zero} refs/tags/v1 ${"d".repeat(40)}`);
    const push = fc.record({
      layouts: fc.subarray(["apps/api", "."]),
      own: fc.boolean(),
      refs: fc.oneof(
        { weight: 3, arbitrary: fc.array(ref, { maxLength: 5 }) },
        { weight: 1, arbitrary: fc.array(deletion, { maxLength: 3 }) },
      ),
      verdict: fc.constantFrom("nothing", "fails"),
    });
    const seen = { unchecked: 0, checked: 0, refused: 0 };
    const update = `refs/heads/a ${"c".repeat(40)} refs/heads/a ${"a".repeat(40)}`;
    await fc.assert(
      fc.asyncProperty(fc.array(push, { minLength: 20, maxLength: 20 }), async (cases) => {
        const results = await eachCase(
          dir,
          cases,
          `sh "${installed}/pre-push" origin 'a url' <"$PWD.refs"`,
          (folder, { layouts, own, refs, verdict }) => {
            install(folder, TYPES);
            for (const api of layouts) write(join(folder, api, "src/tools/pre-push.ts"), "");
            if (own)
              cpSync(join(installed, "pre-push"), join(folder, "tools/git-hooks/pre-push"), {
                recursive: true,
              });
            write(`${folder}.refs`, refs.map((line) => `${line}\n`).join(""));
            const script = `${layouts[0]}/src/tools/pre-push.ts`;
            return setup(folder, verdict === "fails" ? script : verdict);
          },
        );
        for (const { one, folder, status, out } of results) {
          const { layouts, refs, verdict } = one;
          const deletes = refs.every((line) => line.startsWith("(delete)"));
          const checked = calls(folder);
          if (deletes) {
            expect({ one, status, checked }).toMatchObject({ status: 0, checked: [] });
            seen.unchecked++;
          } else if (layouts.length === 0) {
            expect({ one, status, checked }).toMatchObject({ status: 1, checked: [] });
            seen.refused++;
          } else {
            const wanted = [`node ${layouts[0]}/src/tools/pre-push.ts origin a url`];
            expect({ one, status, checked }).toMatchObject({
              status: verdict === "fails" ? 1 : 0,
              checked: wanted,
            });
            expect(out).toBe(refs.map((line) => `${line}\n`).join(""));
            seen.checked++;
          }
        }
      }),
      {
        ...runs(3),
        examples: [[[{ layouts: [], own: false, refs: [update], verdict: "nothing" }]]],
      },
    );
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  }, 300_000);
});

describe("the installed hooks", () => {
  // After a merge changed a hook, the shared copy kept running the old one (#377).
  it("run the calling checkout's own version, with Git's arguments and input", () => {
    const checkout = join(dir, "own-version");
    const text = fc
      .string({ unit: "binary", maxLength: 12 })
      .map((word) => word.replaceAll("\0", ""));
    fc.assert(
      fc.property(
        fc.constantFrom(...HOOKS),
        fc.nat({ max: 255 }),
        text.map((word) => word.replaceAll("'", "")),
        fc.array(text, { maxLength: 4 }),
        fc.oneof(text, fc.constant("a b c d\ne f g h\n")),
        (hook, status, says, args, input) => {
          write(
            join(checkout, "tools/git-hooks", hook),
            `printf '%s\\n' '${says}' "$#" "$@"; cat; exit ${status}`,
          );
          const ran = spawnSync("sh", [join(installed, hook), ...args], {
            cwd: checkout,
            input,
            encoding: "utf8",
          });
          const wanted = [says, args.length, ...args].map((line) => `${line}\n`).join("") + input;
          expect(ran).toMatchObject({ status, stdout: Buffer.from(wanted).toString(), stderr: "" });
        },
      ),
      runs(50),
    );
  }, 300_000);

  // An install at an old commit once replaced the hooks that newer worktrees ran (#1166).
  it("stay out of reach of older commits' installs, in any order of installs", async () => {
    const env: NodeJS.ProcessEnv = { ...gitFixtureEnv(), HOME: dir };
    // Every version of a hook starts by handing over to the checkout's own.
    const handoff = (hook: string) => {
      const text = repoFile(`tools/git-hooks/${hook}`);
      return `${text.slice(0, text.indexOf("\n", text.indexOf("exec sh")))}\n`;
    };
    // simple-git-hooks writes to the folder this lookup names, or else to .git/hooks.
    const older = (at: number) => `folder=$(git config --local core.hooksPath) ||
        folder=$(git rev-parse --path-format=absolute --git-common-dir)/hooks
      mkdir -p "$folder" 2>/dev/null && for hook in ${HOOKS.join(" ")}; do
        printf '#!/bin/sh\\n# SKIP_SIMPLE_GIT_HOOKS\\necho "older install ${at}"\\n' >"$folder/$hook"
        chmod +x "$folder/$hook"
      done || true`;
    const worktrees = 3;
    const plan = fc.record({
      first: fc.constantFrom("unset", "a folder", "/dev/null"),
      installs: fc
        .array(fc.record({ worktree: fc.nat({ max: worktrees - 1 }), older: fc.boolean() }), {
          minLength: 1,
          maxLength: 5,
        })
        .filter((installs) => installs.some(({ older: old }) => !old)),
    });
    let made = 0;
    async function check({
      first,
      installs,
    }: typeof plan extends fc.Arbitrary<infer T> ? T : never) {
      const root = join(dir, `installs-${made++}`);
      const repo = join(root, "0");
      write(join(repo, "a"), "");
      const hooksPath = first === "a folder" ? join(root, "own-hooks") : first;
      const commands = ["git init -q --template= .; git add a; git commit -qm start"];
      if (first !== "unset") commands.push(`git config core.hooksPath "${hooksPath}"`);
      for (let i = 1; i < worktrees; i++) commands.push(`git worktree add -q --detach ../${i}`);
      const newer = new Set<number>();
      for (const [at, { worktree, older: old }] of installs.entries()) {
        const checkout = join(root, String(worktree));
        commands.push(`cd "${checkout}"`);
        // Moving to an older commit and back changes the files, not the shared folder.
        if (old) commands.push("rm -rf tools", older(at));
        else {
          commands.push(`mkdir -p tools; cp -R "${join(dir, "newer")}/." tools
            for hook in ${HOOKS.join(" ")}; do echo "echo 'worktree ${worktree}'" >>tools/git-hooks/$hook; done
            node tools/install-git-hooks.ts 2>/dev/null`);
        }
        if (old) newer.delete(worktree);
        else newer.add(worktree);
      }
      for (const worktree of newer) {
        commands.push(`cd "${join(root, String(worktree))}"
          git commit -q --allow-empty -m next 2>&1
          git push -q "${root}/remote.git" HEAD:refs/heads/w${worktree} 2>&1`);
      }
      const { status, out } = await bash(
        `set -e; git init -q --bare "${root}/remote.git"\n${commands.join("\n")}`,
        { env, cwd: repo },
      );
      const wanted = [...newer].flatMap((worktree) => [
        `worktree ${worktree}`,
        `worktree ${worktree}`,
      ]);
      expect({ first, installs, status, out: out.split("\n").filter(Boolean) }).toMatchObject({
        status: 0,
        out: wanted,
      });
    }
    cpSync(join(REPO, "tools/install-git-hooks.ts"), join(dir, "newer/install-git-hooks.ts"), {
      recursive: true,
    });
    for (const hook of HOOKS) write(join(dir, "newer/git-hooks", hook), handoff(hook));
    await fc.assert(
      fc.asyncProperty(fc.tuple(plan, plan, plan), async (plans) => {
        const results = await Promise.allSettled(plans.map(check));
        for (const result of results) if (result.status === "rejected") throw result.reason;
      }),
      {
        ...runs(2),
        examples: [
          [
            [
              {
                first: "unset",
                installs: [
                  { worktree: 1, older: false },
                  { worktree: 2, older: true },
                ],
              },
              {
                first: "a folder",
                installs: [
                  { worktree: 0, older: true },
                  { worktree: 1, older: false },
                ],
              },
              {
                first: "/dev/null",
                installs: [
                  { worktree: 0, older: false },
                  { worktree: 1, older: true },
                ],
              },
            ],
          ],
        ],
        endOnFailure: true,
      },
    );
  }, 300_000);
});
