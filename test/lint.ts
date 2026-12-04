import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import config from "../oxlint.config";

// Lints each text as if it were that file of the repository, with oxlint.config.ts and
// without the type-aware rules (the lint tests check where rules apply, not types).
// Each case gets a folder of its own that links what the plugins read from the
// repository (its packages, the Tailwind theme) and holds the config
// as JSON, so one Oxlint run lints every case at its own path. outtrue finds the
// primitives folder and the theme from the run's working folder, so the root links them too.
// A case marked fromItsFolder is linted in a run of its own, started in its folder.

const repo = resolve(import.meta.dirname, "..");
const LINKED = [
  "node_modules",
  "package.json",
  "tsconfig.json",
  "oxlint-local-rules.mjs",
  "oxlint-design-rules.mjs",
  "src/app/globals.css",
  "src/components/ui",
];
const FROM_RUN_FOLDER = ["src/app/globals.css", "src/components/ui"];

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
  // Lint from the case's own folder, as `npm run lint` runs from the repository's. outtrue's
  // rules for a primitive's own file and for the import layers (classname-passthrough,
  // one-way-imports) read a file's path from the run's working folder, so in the shared run,
  // one folder up, they pass over every case.
  fromItsFolder?: boolean;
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
    for (const link of FROM_RUN_FOLDER) {
      await mkdir(dirname(join(root, link)), { recursive: true });
      await symlink(join(repo, link), join(root, link));
    }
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
    const shared = cases.flatMap(({ path, fromItsFolder }, n) =>
      fromItsFolder ? [] : [join(String(n), path)],
    );
    const [together, ...alone] = await Promise.all([
      shared.length > 0 ? run(root, shared) : [],
      // One thread each: these runs start side by side.
      ...cases.map(({ path, fromItsFolder }, n) =>
        fromItsFolder ? run(join(root, String(n)), ["--threads=1", path]) : [],
      ),
    ]);
    return cases.map(({ path, fromItsFolder }, n) =>
      fromItsFolder
        ? findingsFor(alone[n] ?? [], path)
        : findingsFor(together ?? [], join(String(n), path)),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
