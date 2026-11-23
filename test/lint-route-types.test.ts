import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

// A fresh checkout has no route types: next typegen writes .next/types and next-env.d.ts,
// and git ignores both. Without them PageProps is unknown, so the type-aware rules can't
// see that props.params is a promise (#556). Each case runs package.json's own command in
// a new folder that holds one such page and links the repository's packages and settings.

const repo = resolve(import.meta.dirname, "..");
const LINKED = [
  "node_modules",
  "package.json",
  "tsconfig.json",
  "next.config.ts",
  "oxlint.config.ts",
  "oxlint-local-rules.mjs",
  ".oxfmtrc.jsonc",
  "knip.jsonc",
];
const PAGE = "src/app/zz-repro/[id]/page.tsx";
const FLOATING = `export default function Page(props: PageProps<"/zz-repro/[id]">) {
  props.params.then((params) => console.log(params.id));
  return null;
}
`;
const REPORTED = `${PAGE}:2:3: error typescript(no-floating-promises)`;

// Git reads no .gitignore through a link, so it is a copy. Without it Oxlint walks into
// the linked node_modules.
async function freshCheckout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lint-route-types-"));
  for (const link of LINKED) await symlink(join(repo, link), join(root, link));
  await copyFile(join(repo, ".gitignore"), join(root, ".gitignore"));
  await mkdir(dirname(join(root, PAGE)), { recursive: true });
  await writeFile(join(root, PAGE), FLOATING);
  return root;
}

const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (name.startsWith("GIT_")) delete env[name];
}

async function run(cwd: string, command: string, args: string[]) {
  return promisify(execFile)(command, args, { cwd, env }).then(
    ({ stdout, stderr }) => ({ failed: false, output: stdout + stderr }),
    (error: { stdout: string; stderr: string }) => ({
      failed: true,
      output: error.stdout + error.stderr,
    }),
  );
}

test(
  "npm run lint reports a promise nobody awaits from PageProps",
  { timeout: 30_000 },
  async () => {
    const root = await freshCheckout();
    try {
      const result = await run(root, "npm", ["run", "-s", "lint"]);
      expect(result.output).toContain(REPORTED);
      expect(result.failed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "the pre-commit hook reports a staged promise nobody awaits from PageProps",
  { timeout: 30_000 },
  async () => {
    const root = await freshCheckout();
    try {
      const hooks = JSON.parse(await readFile(join(repo, "package.json"), "utf8"))[
        "simple-git-hooks"
      ];
      await run(root, "git", ["init", "-q", "--template="]);
      await run(root, "git", ["add", PAGE]);
      const result = await run(root, "sh", ["-c", hooks["pre-commit"]]);
      expect(result.output).toContain(REPORTED);
      expect(result.failed).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
