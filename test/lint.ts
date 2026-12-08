import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import config from "../oxlint.config";

// Lints each text as if it were that file of the repository, with oxlint.config.ts and
// without the type-aware rules (the lint tests check where rules apply, not types).
// Each case gets a folder of its own that links what the plugins read from the
// repository (its packages) and holds the config as JSON, so one Oxlint run lints every
// case at its own path.

const repo = resolve(import.meta.dirname, "..");
const LINKED = ["node_modules", "package.json", "tsconfig.json", "oxlint-local-rules.mjs"];

// The config as a nested file holds no options: Oxlint reads those from a root config only.
const { options: _rootOnly, ...nested } = config;

export interface Finding {
  rule: string;
  // The message and Oxlint's help line, as the terminal prints them.
  text: string;
}

interface Diagnostic {
  code?: string;
  message: string;
  help?: string;
  filename: string;
}

interface LintCase {
  path: string;
  code: string;
}

const oxlint = join(repo, "node_modules/.bin/oxlint");

async function run(cwd: string, args: string[]): Promise<Diagnostic[]> {
  const { stdout } = await promisify(execFile)(oxlint, ["-f", "json", ...args], { cwd }).catch(
    (error: { stdout?: string; code?: number }) => {
      // Exit 1 means it found something; anything else is a failed run.
      if (error.code === 1 && error.stdout) return { stdout: error.stdout };
      throw error;
    },
  );
  const { diagnostics } = JSON.parse(stdout) as { diagnostics: Diagnostic[] };
  // A diagnostic without a rule is a file Oxlint couldn't parse.
  const unparsed = diagnostics.find((diagnostic) => !diagnostic.code);
  if (unparsed) throw new Error(`${unparsed.filename} didn't parse: ${unparsed.message}`);
  return diagnostics;
}

function findingsFor(diagnostics: Diagnostic[], file: string): Finding[] {
  return diagnostics
    .filter((diagnostic) => diagnostic.filename === file)
    .map((diagnostic) => ({
      rule: diagnostic.code!,
      text: [diagnostic.message, diagnostic.help].filter(Boolean).join(" "),
    }));
}

export async function lintAs(cases: LintCase[]): Promise<Finding[][]> {
  const root = await mkdtemp(join(tmpdir(), "lint-"));
  try {
    await Promise.all(
      cases.map(async ({ path, code }, n) => {
        const dir = join(root, String(n));
        const file = join(dir, path);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, code);
        await writeFile(join(dir, ".oxlintrc.json"), JSON.stringify(nested));
        for (const link of LINKED) {
          if (path === link || path.startsWith(`${link}/`)) continue;
          await mkdir(dirname(join(dir, link)), { recursive: true });
          await symlink(join(repo, link), join(dir, link));
        }
      }),
    );
    const paths = cases.map(({ path }, n) => join(String(n), path));
    const diagnostics = await run(root, paths);
    return paths.map((path) => findingsFor(diagnostics, path));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
