import { execFile } from "node:child_process";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";

// A fresh checkout has no route types: next typegen writes .next/types and next-env.d.ts,
// and git ignores both. Without them PageProps is unknown, so the type-aware rules can't
// see that props.params is a promise (#556).

const repo = resolve(import.meta.dirname, "..");
const LINKED = [
  "node_modules",
  "package.json",
  "next.config.ts",
  "oxlint.config.ts",
  "oxlint-local-rules.mjs",
  "oxlint-design-rules.mjs",
  ".oxfmtrc.jsonc",
  "knip.jsonc",
  // Without it Oxlint lints the linked node_modules too.
  ".gitignore",
];
const PAGE = "src/app/zz-repro/[id]/page.tsx";
const FLOATING = `export default function Page(props: PageProps<"/zz-repro/[id]">) {
  props.params.then((params) => console.log(params.id));
  return null;
}
`;

async function freshCheckout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "lint-route-types-"));
  for (const link of LINKED) await symlink(join(repo, link), join(root, link));
  await copyFile(join(repo, "tsconfig.json"), join(root, "tsconfig.json"));
  await mkdir(dirname(join(root, PAGE)), { recursive: true });
  await writeFile(join(root, PAGE), FLOATING);
  return root;
}

const exec = promisify(execFile);
const env = { ...process.env };
for (const name of Object.keys(env)) {
  if (name.startsWith("GIT_")) delete env[name];
}

async function run(cwd: string, command: string, args: string[]) {
  return exec(command, args, { cwd, env }).then(
    ({ stdout, stderr }) => ({ failed: false, output: stdout + stderr }),
    (error: { stdout: string; stderr: string }) => ({
      failed: true,
      output: error.stdout + error.stderr,
    }),
  );
}

// Oxlint picks its output format from the environment (an AI agent, GitHub Actions or a
// terminal), and each one names the rule and where it fired.
function expectReported({ failed, output }: { failed: boolean; output: string }) {
  expect(output).toContain("typescript(no-floating-promises)");
  expect(output).toContain(`${PAGE}:2:3`);
  expect(failed).toBe(true);
}

test("the fresh checkout has its own copy of tsconfig.json", async () => {
  const root = await freshCheckout();
  try {
    const copy = join(root, "tsconfig.json");
    const original = join(repo, "tsconfig.json");
    expect((await lstat(copy)).isSymbolicLink()).toBe(false);
    const [copied, source] = await Promise.all([stat(copy), stat(original)]);
    expect([copied.dev, copied.ino]).not.toEqual([source.dev, source.ino]);
    expect(await readFile(copy, "utf8")).toBe(await readFile(original, "utf8"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test(
  "npm run lint reports a promise nobody awaits from PageProps",
  { timeout: 15_000 },
  async () => {
    const root = await freshCheckout();
    try {
      expectReported(await run(root, "npm", ["run", "-s", "lint"]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "the pre-commit hook reports a staged promise nobody awaits from PageProps",
  { timeout: 15_000 },
  async () => {
    const root = await freshCheckout();
    try {
      const hooks = JSON.parse(await readFile(join(repo, "package.json"), "utf8"))[
        "simple-git-hooks"
      ];
      await exec("git", ["init", "-q", "--template="], { cwd: root, env });
      await exec("git", ["add", PAGE], { cwd: root, env });
      expectReported(await run(root, "sh", ["-c", hooks["pre-commit"]]));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
