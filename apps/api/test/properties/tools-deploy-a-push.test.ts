import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import oxlintConfig from "../../../../oxlint.config";
import webOxlintConfig from "../../../web/oxlint.config";
import { gitFixtureEnv } from "../git-fixture";
import { runs } from "./runs";
import { readRoot, ROOT } from "./tools-deploy-a-selector";

// The real hook runs in throwaway checkouts, with stand-ins that log the tools it starts.

const HOOK = "apps/api/src/tools/pre-push.ts";
const NO_COMMIT = "0".repeat(40);
const TOOLS = ["oxfmt", "oxlint", "bun", "knip", "next"];
const COPIES = 4;

// What each tool takes its version, settings or ignore list from, in any app or package.
const FORMATS = [".gitignore", ".oxfmtrc.jsonc", "package.json", "bun.lock"];
// Lint takes the website's design tokens from DESIGN.md.
const DESIGN = "apps/web/DESIGN.md";
const LINTS = [
  "DESIGN.md",
  ...[".gitignore", "oxlint.config.ts", "tsconfig.json", "package.json", "bun.lock"],
  "tools/lint/oxlint-shared.ts",
  ...oxlintConfig.jsPlugins!.map(String).filter((path) => path.startsWith("./")),
  ...webOxlintConfig
    .jsPlugins!.map(String)
    .filter((path) => path.startsWith("./"))
    .map((path) => `apps/web/${path.slice(2)}`),
].map((path) => path.replace("./", ""));

const FILES = [
  ...new Set([...FORMATS, ...LINTS]),
  ...["apps/api/package.json", "apps/api/tsconfig.json", "apps/web/package.json"],
  ...["apps/web/.gitignore", "packages/contracts/package.json", "packages/contracts/index.ts"],
  ...[DESIGN, "docs/DESIGN.md"],
  ...["docs/api/card-trip.ts", "docs/guide.md", "README.md", "docs/package.json.md"],
  ...["deploy/dev/sync.sh", "deploy/check/flood.mjs", "docs/package.json.mjs", ".nvmrc"],
  ...["apps/api/src/lib/cards.ts", "apps/web/app/page.tsx", "apps/api/drizzle/1/migration.sql"],
];
const isMarkdown = (path: string) => path.endsWith(".md") && path !== DESIGN;

/** Each command of npm run lint, without what keeps it to one app. The hook covers both apps. */
const LINT_STEPS = [
  "next typegen",
  "oxlint --type-aware --max-warnings 0",
  "oxfmt --check .",
  "knip --no-progress",
  "knip --production --no-progress",
];
const lintStep = (tool: string) => LINT_STEPS.find((step) => step.startsWith(`${tool} `))!;

// Keep LINT_STEPS aligned with tools/run-lint.ts.
const runLintSource = readRoot("tools/run-lint.ts");
for (const flag of ["--type-aware", "--max-warnings", "--check", "--no-progress", "--production"]) {
  if (!runLintSource.includes(flag)) {
    throw new Error(`tools/run-lint.ts no longer includes ${flag}`);
  }
}

type Edit = { path: string; kind: "edited" | "deleted" | "moved" | "added" };
type Push = { edits: Edit[]; dirty?: Edit[]; other?: boolean; base?: string; fails?: string };

// Node reads each package.json above the hook, so it stays valid.
const content = (path: string, word: string) =>
  path.endsWith("package.json") ? JSON.stringify({ name: word }) : `${word}\n`;

let dir: string;
const env: NodeJS.ProcessEnv = gitFixtureEnv();
const checkout = (copy: number) => join(dir, `copy-${copy}`);
const git = (copy: number, ...args: string[]) =>
  execFileSync("git", args, { cwd: checkout(copy), env, encoding: "utf8" }).trim();

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "lcb-pre-push-laws-"));
  const first = checkout(0);
  for (const path of FILES) {
    mkdirSync(dirname(join(first, path)), { recursive: true });
    writeFileSync(join(first, path), content(path, "start"));
  }
  mkdirSync(join(first, dirname(HOOK)), { recursive: true });
  copyFileSync(join(ROOT, HOOK), join(first, HOOK));
  mkdirSync(join(first, "tools"), { recursive: true });
  for (const helper of ["tools/check-cache.ts", "tools/ensure-typegen.ts"]) {
    copyFileSync(join(ROOT, helper), join(first, helper));
  }
  mkdirSync(join(first, "node_modules/.bin"), { recursive: true });
  for (const tool of TOOLS) {
    const stub = `#!/bin/sh\necho "${tool} $*" >>"$TOOL_LOG"\n[ "$FAILS" != ${tool} ]\n`;
    writeFileSync(join(first, "node_modules/.bin", tool), stub, { mode: 0o755 });
  }
  git(0, "init", "-q", "-b", "main", "--template=");
  // Not in .gitignore, which the pushes change.
  mkdirSync(join(first, ".git/info"));
  writeFileSync(join(first, ".git/info/exclude"), "node_modules/\n");
  git(0, "add", "-A");
  git(0, "commit", "-qm", "start");
  git(0, "update-ref", "refs/remotes/origin/main", "HEAD");
  for (let copy = 1; copy < COPIES; copy++) cpSync(first, checkout(copy), { recursive: true });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Makes the edits, and says which paths they touch. No two calls write the same text. */
function apply(copy: number, edits: Edit[], when: string) {
  return edits.flatMap(({ path, kind }) => {
    const at = join(checkout(copy), path);
    if (kind === "deleted") {
      rmSync(at);
      return [path];
    }
    // A moved file ends up as a document, which alone would need no type check.
    const to = kind === "moved" ? `docs/agents/${path.replaceAll("/", "-")}.md` : path;
    const target = kind === "added" ? path.replace(/([^/]+)$/, "new-$1") : to;
    mkdirSync(dirname(join(checkout(copy), target)), { recursive: true });
    if (kind === "moved") rmSync(at);
    writeFileSync(join(checkout(copy), target), content(target, `${kind} ${path} ${when}`));
    return kind === "moved" ? [path, target] : [target];
  });
}

async function push(
  copy: number,
  { edits, dirty = [], other, base = NO_COMMIT, fails = "" }: Push,
) {
  // Forced, as the last push can have left an untracked file where main has one.
  git(copy, "checkout", "-q", "-f", "-B", "feature", "main");
  git(copy, "clean", "-fdq");
  const changed = apply(copy, edits, "before the commit");
  git(copy, "add", "-A");
  git(copy, "commit", "-qm", "change");
  const pushed = git(copy, "rev-parse", "HEAD");
  if (other) git(copy, "commit", "-q", "--allow-empty", "-m", "later");
  const present = changed.filter((path) => existsSync(join(checkout(copy), path)));
  const web = git(copy, "ls-files", "--", "apps/web") !== "";
  const left = apply(copy, dirty, "after it");

  const log = join(dir, `tools-${copy}.log`);
  writeFileSync(log, "");
  const path = `${join(checkout(copy), "node_modules/.bin")}:${process.env.PATH}`;
  const hook = spawn(process.execPath, [HOOK, "origin"], {
    cwd: checkout(copy),
    env: { ...env, PATH: path, TOOL_LOG: log, FAILS: fails, LCB_CHECK_FRESH: "1" },
  });
  hook.stdin.end(`refs/heads/feature ${pushed} refs/heads/feature ${base}\n`);
  const [[code], out, err] = await Promise.all([
    once(hook, "close") as Promise<[number]>,
    text(hook.stdout),
    text(hook.stderr),
  ]);
  const started = readFileSync(log, "utf8").split("\n").filter(Boolean).sort();
  return { code, said: out + err, started, changed, present, web, left };
}

const SHARED_CONTRACT = new Set([
  "apps/api/src/lib/contract.ts",
  "apps/api/src/tools/contract-types.ts",
]);

function checkTargets(changed: string[] | "all", web: boolean) {
  if (!web) return { checkApi: true, checkWeb: false };
  if (changed === "all") return { checkApi: true, checkWeb: true };
  let checkApi = false;
  let checkWeb = false;
  for (const path of changed) {
    if (isMarkdown(path)) continue;
    if (SHARED_CONTRACT.has(path)) return { checkApi: true, checkWeb: true };
    if (path.startsWith("apps/web/")) checkWeb = true;
    else if (path.startsWith("apps/api/")) checkApi = true;
    else return { checkApi: true, checkWeb: true };
  }
  return { checkApi, checkWeb };
}

/**
 * The commands a push needs, by what it changed. "all" when what it changed is unknown. The
 * website is checked for as long as any file of it is left.
 */
function commandsFor(changed: string[] | "all", present: string[], web: boolean) {
  const all = changed === "all";
  const names = all ? [] : changed.map((path) => path.replace(/^(?:apps|packages)\/[^/]+\//, ""));
  const code = all || !changed.every(isMarkdown);
  const { checkApi, checkWeb } = code
    ? checkTargets(changed, web)
    : { checkApi: false, checkWeb: false };
  const apiOnly = web && checkApi && !checkWeb;
  const webOnly = checkWeb && !checkApi;
  const commands: string[] = [];
  const some = "--no-error-on-unmatched-pattern";
  if (all || names.some((name) => FORMATS.includes(name))) commands.push(lintStep("oxfmt"));
  else if (present.length > 0) commands.push(["oxfmt --check", some, ...present.sort()].join(" "));

  const scripts = present.filter((path) => /\.[cm]?jsx?$/.test(path)).sort();
  if (all || names.some((name) => LINTS.includes(name) || /\.[cm]?tsx?$/.test(name))) {
    const scope = apiOnly ? " --ignore-pattern apps/web" : webOnly ? " apps/web" : "";
    commands.push(`${lintStep("oxlint")}${scope}`);
  } else if (scripts.length > 0) commands.push([lintStep("oxlint"), some, ...scripts].join(" "));

  if (code) {
    const workspace = apiOnly ? " --workspace !apps/web" : webOnly ? " --workspace apps/web" : "";
    commands.push(`knip --no-progress${workspace}`, `knip --production --no-progress${workspace}`);
    if (checkApi || checkWeb) {
      commands.push(
        "next typegen apps/api",
        "bun check --no-script",
        "bun check --no-script --project apps/api",
      );
    }
    if (checkWeb)
      commands.push("next typegen apps/web", "bun check --no-script --project apps/web");
  }
  return commands.sort();
}

const edit = (paths: string[], kinds: Edit["kind"][] = ["edited", "added", "deleted", "moved"]) =>
  fc.record({ path: fc.constantFrom(...paths), kind: fc.constantFrom(...kinds) });
const edits = (maxLength: number) =>
  fc.uniqueArray(edit(FILES), {
    ...{ minLength: 1, maxLength, selector: ({ path }: Edit) => path },
  });
const abreast = <T>(one: fc.Arbitrary<T>) => fc.array(one, { minLength: 1, maxLength: COPIES });

describe("the pre-push hook", { timeout: 60_000 }, () => {
  async function runsWhatIsNeeded(pushes: Push[]) {
    const all = await Promise.all(pushes.map((one, copy) => push(copy, one)));
    for (const { code, said, started, changed, present, web } of all) {
      const context = `${changed.join(" ")}\n${said}`;
      expect(started, context).toEqual(commandsFor(changed, present, web));
      expect(code, context).toBe(0);
    }
  }

  it("makes each of CI's lint and type checks, on every file when a tool's settings change (#716, #725, #782, #981, #1109)", async () => {
    // Each kind of settings file alone, as when these were missed.
    const single = [
      ...["tools/lint/oxlint-local-rules.mjs", "package.json", "bun.lock", ".gitignore"],
      ...[".oxfmtrc.jsonc", "tsconfig.json", "packages/contracts/package.json"],
      ...["apps/web/.gitignore", "docs/api/card-trip.ts", "docs/package.json.md"],
      ...[DESIGN, "docs/DESIGN.md"],
      ...["docs/package.json.mjs", "apps/api/drizzle/1/migration.sql"],
    ].map((path): Push => ({ edits: [{ path, kind: "edited" }] }));
    const website = FILES.filter((path) => path.startsWith("apps/web/"));
    single.push(
      { edits: [{ path: "apps/web/package.json", kind: "deleted" }] },
      { edits: website.map((path) => ({ path, kind: "deleted" })) },
    );
    for (let k = 0; k < single.length; k += COPIES) {
      await runsWhatIsNeeded(single.slice(k, k + COPIES));
    }
    const pushes = abreast(
      fc.oneof({ arbitrary: edits(1), weight: 2 }, edits(6)).map((edits): Push => ({ edits })),
    );
    await fc.assert(fc.asyncProperty(pushes, runsWhatIsNeeded), runs(2));
  });

  it("stops a push it can't check, and never says how to skip a check (#810, #981)", async () => {
    const pushes = abreast(
      fc.record({
        edits: edits(3),
        dirty: fc.oneof(
          fc.constant<Edit[]>([]),
          fc.uniqueArray(edit([...FILES, "docs/api/card-trip.ts"], ["edited", "added"]), {
            ...{ minLength: 1, maxLength: 5, selector: ({ path }: Edit) => path },
          }),
        ),
        other: fc.oneof({ arbitrary: fc.constant(false), weight: 3 }, fc.constant(true)),
        // A base this checkout has, or one it lacks, so that everything is checked.
        base: fc.constantFrom(NO_COMMIT, NO_COMMIT, "1".repeat(40)),
        fails: fc.constantFrom("", ...TOOLS),
      }),
    );
    const examples: [Push[]][] = [
      [
        [
          { edits: [{ path: "README.md", kind: "edited" }], other: true },
          {
            edits: [{ path: "apps/api/src/lib/cards.ts", kind: "edited" }],
            dirty: [{ path: "docs/api/card-trip.ts", kind: "edited" }],
          },
          {
            edits: [{ path: "docs/api/card-trip.ts", kind: "edited" }],
            dirty: [{ path: "docs/api/card-trip.ts", kind: "edited" }],
            other: true,
          },
          { edits: [{ path: "docs/api/card-trip.ts", kind: "edited" }], fails: "bun" },
        ],
      ],
    ];
    await fc.assert(
      fc.asyncProperty(pushes, async (pushes) => {
        const all = await Promise.all(pushes.map((one, copy) => push(copy, one)));
        for (const [k, { code, said, started, changed, present, web, left }] of all.entries()) {
          const { other, base = NO_COMMIT, fails = "" } = pushes[k]!;
          const needed = commandsFor(base === NO_COMMIT ? changed : "all", present, web);
          const uncommitted = left.filter((path) => !isMarkdown(path));
          const stopped = other || (needed.length > 0 && uncommitted.length > 0);
          const failed = needed.some((command) => command.startsWith(`${fails} `));
          expect(code, said).toBe(stopped || failed ? 1 : 0);
          if (stopped) expect(started, said).toEqual([]);
          if (other) expect(said).toContain("git worktree add");
          else if (stopped) {
            expect(said).toContain("Commit them, then push again.");
            for (const path of uncommitted) expect(said).toContain(`\n  ${path}\n`);
          } else if (failed) expect(said).toMatch(/^FAIL /m);
          expect(said).not.toMatch(/no-?verify|hooksPath|skip|bypass|SKIP/i);
        }
      }),
      { ...runs(3), examples },
    );
  });
});
