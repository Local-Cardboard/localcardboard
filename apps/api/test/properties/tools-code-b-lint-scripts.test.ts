import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitFixtureEnv, worktreeRoot } from "../git-fixture";
import { runs } from "./runs";

const ROOT = worktreeRoot(join(import.meta.dirname, "../.."));
const APPS = ["apps/api", "apps/web"];
const { scripts, "lint-staged": staged } = JSON.parse(
  readFileSync(join(ROOT, "package.json"), "utf8"),
) as { scripts: Record<string, string>; "lint-staged": Record<string, string> };

let dir: string;
let checkout: string;
let log: string;

function write(path: string, text: string) {
  mkdirSync(dirname(join(checkout, path)), { recursive: true });
  writeFileSync(join(checkout, path), text, { mode: 0o755 });
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "lcb-lint-scripts-")));
  checkout = join(dir, "checkout");
  log = join(dir, "log");
  // Stand-ins that write down when they start and end. next typegen takes a moment, so a
  // check that doesn't wait for it starts before it ends, and fails for the app in FAILS.
  const standIn = (name: string) => `#!/bin/sh
echo "start ${name} $*" >> "${log}"
code=0
case "${name} $*" in
  "next typegen $FAILS" | "$FAILS") code=1 ;;
esac
${name === "next" ? "/bin/sleep 0.02" : ""}
echo "end ${name} $* = $code" >> "${log}"
exit $code
`;
  for (const name of ["next", "oxlint", "oxfmt", "knip", "lint-staged"])
    write(`node_modules/.bin/${name}`, standIn(name));
  for (const name of ["bun", "node"]) write(`node_modules/stand-ins/${name}`, standIn(name));
  for (const name of [
    ...["typescript/package.json", "@types/react/index.d.ts", "@types/node/index.d.ts"],
    ...["@next/swc-test/package.json", "@next/swc-test/next-swc.node"],
  ])
    write(`node_modules/${name}`, "");
  cpSync(join(ROOT, "tools/git-hooks"), join(checkout, "tools/git-hooks"), { recursive: true });
  const prePush = "apps/api/src/tools/pre-push.ts";
  write(prePush, readFileSync(join(ROOT, prePush), "utf8"));
  write("apps/web/package.json", "{}");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Run {
  status: number | null;
  output: string;
  lines: string[];
}

function run(command: string, args: string[], fails: string, input = ""): Run {
  rmSync(log, { force: true });
  const bins = ["node_modules/.bin", "node_modules/stand-ins"].map((path) => join(checkout, path));
  const { status, stdout, stderr } = spawnSync(command, args, {
    ...{ cwd: checkout, input, encoding: "utf8" },
    env: { ...gitFixtureEnv(), FAILS: fails, PATH: [...bins, process.env.PATH].join(":") },
  });
  const lines = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
  return { status, output: `${stdout}${stderr}`, lines };
}

/** Types come first: each app's are written, and well, before the linter that reads them. */
function expectTypesFirst(
  { status, output, lines }: Run,
  linter: string,
  apps: string[],
  fails: string,
) {
  const lint = lines.findIndex((line) => line.startsWith(`start ${linter}`));
  const what = `${lines.join("\n")}\n${output}`;
  if (apps.includes(fails)) {
    expect(lint, what).toBe(-1);
    expect(status, what).not.toBe(0);
    return;
  }
  expect(status, what).toBe(0);
  expect(lint, what).toBeGreaterThan(-1);
  const made = lines.slice(0, lint).filter((line) => line.startsWith("end next typegen"));
  expect(made.toSorted(), what).toEqual(apps.map((app) => `end next typegen ${app} = 0`));
}

const SLOW = { timeout: 60_000 };

describe("a page's route types, which the lint rules about promises need", SLOW, () => {
  // Bug: without them PageProps was any, so an unhandled promise in a page passed (#569).
  // Every script, and every app whose types may fail.
  it.each([
    ["lint", ["apps/api"]],
    ["web:lint", ["apps/web"]],
  ])("are made before npm run %s lints, which stops if that fails", (script, apps) => {
    // bun runs the linters side by side from package.json, so it is no stand-in here.
    rmSync(join(checkout, "node_modules/stand-ins/bun"));
    write("package.json", JSON.stringify({ scripts }));
    for (const fails of ["none", ...APPS])
      expectTypesFirst(
        run("/bin/sh", ["-c", scripts[script]!], fails),
        "oxlint --type-aware",
        apps,
        fails,
      );
  });

  // The whole commands, so that dropping a check or one of its options fails here.
  it.each([
    [
      "lint",
      [
        "knip --no-progress --workspace !apps/web",
        "knip --production --no-progress --workspace !apps/web",
        "next typegen apps/api",
        "oxfmt --check . !apps/web/**",
        "oxlint --type-aware --max-warnings 0 --threads=4 --ignore-pattern apps/web",
      ],
    ],
    [
      "web:lint",
      [
        "knip --no-progress --workspace apps/web",
        "knip --production --no-progress --workspace apps/web",
        "next typegen apps/web",
        "node apps/web/scripts/ds-validate.ts",
        "oxfmt --check apps/web",
        "oxlint --type-aware --max-warnings 0 --threads=4 apps/web",
      ],
    ],
  ])("npm run %s fails when any one check does", (script, checks) => {
    rmSync(join(checkout, "node_modules/stand-ins/bun"));
    write("package.json", JSON.stringify({ scripts }));
    const lint = (fails: string) => run("/bin/sh", ["-c", scripts[script]!], fails);
    const { status, output, lines } = lint("none");
    expect(status, output).toBe(0);
    const started = lines.filter((line) => line.startsWith("start "));
    expect(started.toSorted()).toEqual(checks.map((check) => `start ${check}`));
    for (const check of checks) expect(lint(check).status, check).not.toBe(0);
  });

  it.each([true, false])("are made before a commit is linted, with a website: %s", (web) => {
    expect(Object.values(staged).join()).toContain("oxlint --type-aware");
    if (!web) rmSync(join(checkout, "apps/web"), { recursive: true });
    for (const fails of ["none", ...APPS])
      expectTypesFirst(
        run("/bin/sh", ["tools/git-hooks/pre-commit"], fails),
        "lint-staged",
        web ? APPS : ["apps/api"],
        fails,
      );
  });

  it("are made before a push is linted, whichever files it changes", () => {
    // Runs the real pre-push.ts, so node is no stand-in here.
    rmSync(join(checkout, "node_modules/stand-ins/node"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: checkout, env: gitFixtureEnv(), encoding: "utf8" }).trim();
    write(".gitignore", "node_modules/\n");
    git("init", "-q", "--template=");
    git("add", "-A");
    git("commit", "-qm", "start");
    const start = git("rev-parse", "HEAD");
    const LINTED = [
      ...["apps/api/src/app/new/page.tsx", "apps/web/app/page.tsx", "apps/web/lib/cards.mts"],
      ...[
        "tools/new.mjs",
        "apps/api/src/lib/cards.ts",
        "oxlint.config.ts",
        "apps/web/tsconfig.json",
      ],
    ];
    const UNLINTED = ["README.md", "apps/web/app/theme.css", "docs/new.md"];
    const expectedAppsFor = (paths: string[]) => {
      let api = false;
      let web = false;
      for (const path of paths) {
        if (/\.md$/i.test(path)) continue;
        if (path.startsWith("apps/web/")) web = true;
        else if (path.startsWith("apps/api/")) api = true;
        else return APPS;
      }
      // Web-only pushes also run API typegen + typecheck because API proof tests import apps/web.
      return web ? APPS : api ? ["apps/api"] : [];
    };
    fc.assert(
      fc.property(
        fc.subarray(LINTED, { minLength: 1, maxLength: 3 }),
        fc.subarray(UNLINTED),
        fc.constantFrom("none", "none", ...APPS),
        (linted, others, fails) => {
          const allPaths = [...linted, ...others];
          for (const path of allPaths) write(path, `new ${path}\n`);
          git("add", "-A");
          git("commit", "-qm", "change");
          const refs = `refs/heads/new ${git("rev-parse", "HEAD")} refs/heads/new ${start}\n`;
          try {
            const pushed = run("/bin/sh", ["tools/git-hooks/pre-push", "origin"], fails, refs);
            expectTypesFirst(pushed, "oxlint --type-aware", expectedAppsFor(allPaths), fails);
          } finally {
            git("reset", "-q", "--hard", start);
          }
        },
      ),
      {
        ...runs(4),
        examples: [
          [["apps/web/app/page.tsx"], [], "none"],
          [["apps/api/src/app/new/page.tsx"], ["README.md"], "apps/web"],
          [["apps/api/src/app/new/page.tsx"], ["README.md"], "apps/api"],
          [["apps/web/app/page.tsx"], ["README.md"], "apps/web"],
          [["oxlint.config.ts"], [], "apps/web"],
        ],
      },
    );
  });
});
