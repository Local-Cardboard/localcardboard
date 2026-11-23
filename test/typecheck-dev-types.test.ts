import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

// #557: `next dev` writes route types to .next/dev/types and leaves them when it stops, so
// a commit that renamed a route since then failed a correct push. Each case typechecks a
// scratch folder holding the repository's tsconfig.json, with the checker the pre-push hook
// runs and the one `npm run typecheck` runs.

const repo = resolve(import.meta.dirname, "..");
const CHECKERS: [name: string, command: string, args: string[]][] = [
  ["tsrs", join(repo, "node_modules/.bin/tsrs"), ["--noEmit", "--incremental", "false"]],
  ["bun check", "bun", ["check", "--no-script"]],
];
// What validator.ts holds for each page, here for one that no longer exists.
const GONE_PAGE = 'export type Page = typeof import("../../../src/app/gone/page.js");\n';

async function typecheck(
  command: string,
  args: string[],
  files: Record<string, string>,
): Promise<{ code: number | string | undefined; printed: string }> {
  const dir = await mkdtemp(join(tmpdir(), "typecheck-"));
  try {
    const project = {
      "tsconfig.json": await readFile(join(repo, "tsconfig.json"), "utf8"),
      "src/ok.ts": "export const ok = 1;\n",
      ...files,
    };
    for (const [path, text] of Object.entries(project)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    return await promisify(execFile)(command, args, { cwd: dir }).then(
      ({ stdout, stderr }) => ({ code: 0, printed: stdout + stderr }),
      (error: { code?: number | string; stdout?: string; stderr?: string }) => ({
        code: error.code,
        printed: `${error.stdout ?? ""}${error.stderr ?? ""}`,
      }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe.each(CHECKERS)("the typecheck with %s", (_name, command, args) => {
  it("passes over the route types a stopped dev server left for a page that is gone", async () => {
    const { code, printed } = await typecheck(command, args, {
      ".next/dev/types/validator.ts": GONE_PAGE,
    });
    expect(printed).not.toContain("validator.ts");
    expect(code).toBe(0);
  });

  it("fails on the route types next typegen wrote for a page that is gone", async () => {
    const { code, printed } = await typecheck(command, args, {
      ".next/types/validator.ts": GONE_PAGE,
    });
    expect(printed).toContain("TS2307");
    expect(code).not.toBe(0);
  });

  it("fails on a type error in the project's own code", async () => {
    const { code, printed } = await typecheck(command, args, {
      "src/wrong.ts": 'export const count: number = "one";\n',
    });
    expect(printed).toContain("TS2322");
    expect(code).not.toBe(0);
  });
});
