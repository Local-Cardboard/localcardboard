import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type DocReference,
  docReferences,
  isCodeFile,
  isMissing,
  type Repository,
  topLevelNames,
} from "./doc-names";

// The docs name files and code in backticks, and a file moved or a function renamed
// leaves the doc pointing at nothing, without anything else failing.

const exampleFiles: Record<string, string[]> = {
  "src/lib/http-client.ts": ["createHttpClient"],
  "src/tools/prove-search-text.ts": ["searchSetData"],
  "test/test-database.ts": ["chooseTestDatabase"],
};

const exampleScripts = ["deck", "search", "import:scryfall"];

const example: Repository = {
  has: (path) => path === "src/lib" || path in exampleFiles,
  declares: (name) => Object.values(exampleFiles).some((names) => names.includes(name)),
  declaresIn: (path, name) => exampleFiles[path]?.includes(name) ?? false,
  hasScript: (name) => exampleScripts.includes(name),
};

function cited(text: string, file = "docs/agents/example.md"): string[] {
  return docReferences(file, text).map(({ raw }) => raw);
}

function missing(text: string, file = "docs/agents/example.md"): string[] {
  return docReferences(file, text)
    .filter((reference) => isMissing(reference, example))
    .map(({ raw }) => raw);
}

function adr(...sections: string[]): string {
  return ["# A decision", ...sections].join("\n\n") + "\n";
}

describe("a doc's names", () => {
  it("finds a path the repository lacks, with its line", () => {
    const text = "# Example\n\nReads `src/lib/http-client.ts`, not `src/lib/does-not-exist.ts`.";
    expect(
      docReferences("docs/agents/example.md", text).filter((reference) =>
        isMissing(reference, example),
      ),
    ).toEqual([
      {
        kind: "path",
        file: "docs/agents/example.md",
        line: 3,
        raw: "src/lib/does-not-exist.ts",
        path: "src/lib/does-not-exist.ts",
      },
    ]);
  });

  it("reads a folder, a :line and a code file without its extension as the path they name", () => {
    expect(
      missing("`src/lib/`, `src/lib/http-client.ts:52`, `src/tools/prove-search-text`"),
    ).toEqual([]);
    expect(missing("`src/lib/http-client` and `src/lib/gone/`")).toEqual(["src/lib/gone/"]);
  });

  it("finds a code name no code file declares", () => {
    expect(missing("Tests call `searchSetData()` and `nonExistentRepoHelper()`.")).toEqual([
      "nonExistentRepoHelper()",
    ]);
    expect(
      missing("`createHttpClient` and `missingHelper` (`src/lib/http-client.ts`) fetch."),
    ).toEqual(["missingHelper"]);
    expect(missing("`createHttpClient` lives in `test/test-database.ts`.")).toEqual([
      "createHttpClient",
    ]);
    expect(missing("`createHttpClient` (`test/test-database.ts`)")).toEqual(["createHttpClient"]);
    expect(missing("`searchSetData()` from `test/test-database.ts`")).toEqual(["searchSetData()"]);
    expect(
      missing("`createHttpClient` and `chooseTestDatabase` (`src/lib/http-client.ts`)"),
    ).toEqual(["chooseTestDatabase"]);
    expect(missing("`createHttpClient`; `test/test-database.ts` checks it.")).toEqual([]);
  });

  it("reads a bare name as code only in a sentence that names a code file", () => {
    expect(cited("`useEffect` runs after `getBoundingClientRect` measures.")).toEqual([]);
    expect(cited("`fetchJson` is in `src/lib/http-client.ts`. `PageProps` isn't.")).toEqual([
      "fetchJson",
      "src/lib/http-client.ts",
    ]);
    expect(cited("`autoMemoryEnabled` in `.claude/settings.json`")).toEqual([
      ".claude/settings.json",
    ]);
    expect(
      cited("`readsAnswer` prints `Did you mean? Search: x` (`src/lib/http-client.ts`)"),
    ).toEqual(["readsAnswer", "src/lib/http-client.ts"]);
  });

  it("takes camelCase, PascalCase of two words or more and CONSTANT_CASE as code names", () => {
    const shaped = "`cardKey`, `WordGroup`, `LEADING_NUMBER`, `WordSpec<T>` and `readDate(text)`";
    const unshaped =
      "`search`, `Read<T>`, `pg_trgm`, `copy.finish`, `vi.stubGlobal`, `COALESCE(x, y)`";
    expect(cited(`${shaped} (\`src/lib/http-client.ts\`)`)).toEqual([
      "cardKey",
      "WordGroup",
      "LEADING_NUMBER",
      "WordSpec<T>",
      "readDate(text)",
      "src/lib/http-client.ts",
    ]);
    expect(cited(`${unshaped} (\`src/lib/http-client.ts\`)`)).toEqual(["src/lib/http-client.ts"]);
  });

  it("leaves out globs, placeholders and commands", () => {
    expect(
      cited(
        "`src/imports/*.ts`, `test/search-<group>.test.ts`, `src/{a,b}.ts`, `src/a?.ts`, `src/tools/pre-push.ts --no-verify`",
      ),
    ).toEqual([]);
  });

  it("finds an npm script package.json lacks, with its line", () => {
    const text = "# Example\n\nRun `npm run search`, not `npm run motion:frames`.";
    expect(
      docReferences("docs/agents/example.md", text).filter((reference) =>
        isMissing(reference, example),
      ),
    ).toEqual([
      {
        kind: "script",
        file: "docs/agents/example.md",
        line: 3,
        raw: "npm run motion:frames",
        name: "motion:frames",
      },
    ]);
  });

  it("reads the script past npm's -s and before its arguments, anywhere in a span", () => {
    const text =
      "`npm run -s deck`, `npm run search -- --every-word`, `$V run x -- npm run -s import:scryfall -- --check`";
    expect(cited(text)).toEqual([
      "npm run -s deck",
      "npm run search",
      "npm run -s import:scryfall",
    ]);
    expect(missing(text)).toEqual([]);
    expect(missing("`npm run -s test:docs -- --all` and `env X=1 npm run pr:ready`")).toEqual([
      "npm run -s test:docs",
      "npm run pr:ready",
    ]);
  });

  it("reads npm run only where npm starts a command", () => {
    expect(cited("`foo-npm run bar`, `bin/npm run bar` and `(cd x;npm run deck)`")).toEqual([
      "npm run deck",
    ]);
  });

  it("reads a quoted string as an argument, unless sh -c runs it", () => {
    expect(
      cited(`\`git log --oneline --grep='npm run motion:frames'\` and \`grep "npm run x" docs\``),
    ).toEqual([]);
    expect(
      cited(`\`sh -c 'setsid npm run -s deck & wait'\`, \`bash -c "npm run search"\``),
    ).toEqual(["npm run -s deck", "npm run search"]);
  });

  it("reads no script from npm's flags alone", () => {
    expect(cited("`npm run -s`, `npm run --silent` and `npm run --`")).toEqual([]);
    expect(missing("`npm run --silent lint` and `npm run -- deck`")).toEqual([
      "npm run --silent lint",
    ]);
  });

  it("leaves out a script written as a pattern, and npm run with none", () => {
    expect(cited("`npm run import:*`, `npm run <name>`, `npm run -s <script> -- <flags>`")).toEqual(
      [],
    );
    expect(cited("Scripts go through `npm run` and `npx`.")).toEqual([]);
  });

  it("finds a missing script in a fenced command, with its file and line", () => {
    const file = ".claude/skills/example/SKILL.md";
    const text = [
      "# Example",
      "",
      "```sh",
      "npm run search",
      "$V run test -- env -u DATABASE_URL npm run -s motion:frames -- --check",
      "```",
    ].join("\n");
    expect(docReferences(file, text).filter((reference) => isMissing(reference, example))).toEqual([
      {
        kind: "script",
        file,
        line: 5,
        raw: "npm run -s motion:frames",
        name: "motion:frames",
      },
    ]);
  });

  it("checks shell commands inside fences and skips placeholders and illustrative text", () => {
    const text = [
      "~~~bash",
      "npm run <name> -- args",
      "npm run --prefix . <script> -- --flag argument",
      "npm run import:*",
      "npm run import:...",
      "npm run …",
      "npm run $SCRIPT",
      "# npm run motion:frames",
      "echo npm run motion:frames",
      "printf '%s\\n' 'A command example:",
      "npm run motion:frames'",
      "cat <<'EXAMPLE'",
      "npm run motion:frames",
      "EXAMPLE",
      "npm \\",
      "  run deck",
      `sh -c 'npm run -s search'`,
      "~~~",
      "",
      "````markdown",
      "```sh",
      "npm run motion:frames",
      "```",
      "````",
    ].join("\n");
    expect(cited(text)).toEqual(["npm run deck", "npm run -s search"]);
    expect(missing(text)).toEqual([]);
  });

  it("keeps fenced scripts out of ADRs", () => {
    const text = adr("```sh\nnpm run motion:frames\n```", "Inline `npm run pr:ready`.");
    expect(cited(text, "docs/adr/0999-example.md")).toEqual(["npm run pr:ready"]);
  });

  it("reads fenced script names past npm options and the run-script alias", () => {
    const text = [
      "```bash",
      "npm run --prefix web deck",
      "npm run -w pkg deck",
      "npm run --workspace=web deck",
      "npm run --include optional deck",
      "npm run --include dev motion:frames",
      "npm --loglevel silent run motion:frames",
      "npm -s run motion:frames",
      "npm run-script motion:frames",
      "```",
    ].join("\n");
    expect(missing(text)).toEqual([
      "npm run --include dev motion:frames",
      "npm --loglevel silent run motion:frames",
      "npm -s run motion:frames",
      "npm run-script motion:frames",
    ]);
  });

  it("locates scripts after a shell prompt or in a shell's heredoc", () => {
    const text = [
      "```bash",
      "$ npm run first:removed",
      "bash <<'SCRIPT'",
      "  npm run second:removed",
      "SCRIPT",
      "env \\",
      "  npm run third:removed",
      "sh -c \\",
      "  'npm run fourth:removed'",
      "sh -c $'echo hi\\nnpm run fifth:removed'",
      "$V run label npm run sixth:removed",
      "./lcb-verify.sh run label -- npm run seventh:removed",
      "flock /tmp/example.lock -c 'npm run eighth:removed'",
      "```",
    ].join("\n");
    expect(
      docReferences("docs/agents/example.md", text).map(({ line, raw }) => [line, raw]),
    ).toEqual([
      [2, "npm run first:removed"],
      [4, "npm run second:removed"],
      [7, "npm run third:removed"],
      [9, "npm run fourth:removed"],
      [10, "npm run fifth:removed"],
      [11, "npm run sixth:removed"],
      [12, "npm run seventh:removed"],
      [13, "npm run eighth:removed"],
    ]);
  });

  it("keeps placeholders distinct from shell redirections", () => {
    const text = [
      "```sh",
      "$V run <label> -- env -u DATABASE_URL npm run -s first:removed",
      "DATABASE_URL=postgresql:///<db> npm run second:removed",
      "timeout <seconds> npm run third:removed",
      "npm run </dev/null>/dev/null fourth:removed",
      "npm run -s import:<source> -- --check",
      "npm run \\",
      "  <name> -- argument",
      "```",
    ].join("\n");
    expect(missing(text)).toEqual([
      "npm run -s first:removed",
      "npm run second:removed",
      "npm run third:removed",
      "npm run fourth:removed",
    ]);
  });

  it("checks quoted fences and skips fences inside HTML comments", () => {
    const text = [
      "<!--",
      "```sh",
      "npm run commented:removed",
      "```",
      "-->",
      "> ```sh",
      "> npm run quoted:removed",
      "> ```",
    ].join("\n");
    expect(
      docReferences("docs/agents/example.md", text).map(({ line, raw }) => [line, raw]),
    ).toEqual([[7, "npm run quoted:removed"]]);
  });

  it("checks list fences without swallowing the inline references below them", () => {
    const text = [
      "- ```sh",
      "  cat <<'EXAMPLE'",
      "  npm run printed:removed",
      "  EXAMPLE",
      "  npm run first:removed",
      "  ```",
      "",
      "Inline `npm run second:removed`.",
    ].join("\n");
    expect(missing(text)).toEqual(["npm run first:removed", "npm run second:removed"]);
    expect(missing(text, "docs/adr/0999-example.md")).toEqual(["npm run second:removed"]);
  });

  it("keeps checking after a truncated shell example", () => {
    const text = ["```bash", "echo $'truncated\\", "```", "", "`npm run removed`"].join("\n");
    expect(missing(text)).toEqual(["npm run removed"]);
  });

  it("reads commands after literal fence markers, redirects, and wrapper placeholders", () => {
    const text = [
      "```sh",
      "cat <<'DOC'",
      "    ```",
      "DOC",
      "npm run -C . first:removed",
      "<input.txt npm run second:removed> out.txt",
      "npm run <deck.txt>/dev/null third:removed",
      "FILE=<path/to/file> npm run fourth:removed",
      "timeout <n>s npm run fifth:removed",
      "bash <<< 'npm run sixth:removed'",
      "$ time npm run seventh:removed",
      "(npm run import:<source>); npm run test:<group>-only",
      "printf '%s\\n' deck | xargs -I {} npm run {}",
      "```",
      "`npm run inline:removed`",
    ].join("\n");
    expect(missing(text)).toEqual([
      "npm run -C . first:removed",
      "npm run second:removed",
      "npm run third:removed",
      "npm run fourth:removed",
      "npm run fifth:removed",
      "npm run sixth:removed",
      "npm run seventh:removed",
      "npm run inline:removed",
    ]);
  });

  it("leaves fenced paths and symbols out of the check", () => {
    const text = [
      "```sh",
      "cat `src/lib/gone.ts` # `nonExistentRepoHelper()`",
      "```",
      "",
      "`src/lib/also-gone.ts`",
    ].join("\n");
    expect(docReferences("docs/agents/example.md", text)).toEqual([
      {
        kind: "path",
        file: "docs/agents/example.md",
        line: 5,
        raw: "src/lib/also-gone.ts",
        path: "src/lib/also-gone.ts",
      },
    ]);
  });

  it("reads an ADR's decision and Consequences, not its Considered Options", () => {
    const text = adr(
      "`src/lib/http-client.ts` fetches, with `npm run search`.",
      "## Considered Options",
      "- `src/lib/gone.ts`, dropped with `npm run motion:frames`.",
      "## Consequences",
      "`src/lib/also-gone.ts` and `npm run pr:ready` must exist.",
    );
    expect(missing(text, "docs/adr/0999-example.md")).toEqual([
      "src/lib/also-gone.ts",
      "npm run pr:ready",
    ]);
    expect(missing(text)).toEqual([
      "src/lib/gone.ts",
      "npm run motion:frames",
      "src/lib/also-gone.ts",
      "npm run pr:ready",
    ]);
    const optionsLast = adr(
      "Stays.",
      "## Consequences",
      "A cost.",
      "## Considered Options",
      "- `src/lib/gone.ts`",
    );
    expect(cited(optionsLast, "docs/adr/0999-example.md")).toEqual([]);
  });

  it("keeps the line numbers after an ADR's Considered Options", () => {
    const text = adr(
      "Stays.",
      "**Considered Options:**",
      "- `src/lib/gone.ts`",
      "## Consequences",
      "`src/lib/also-gone.ts`",
    );
    expect(docReferences("docs/adr/0999-example.md", text)).toEqual([
      {
        kind: "path",
        file: "docs/adr/0999-example.md",
        line: 11,
        raw: "src/lib/also-gone.ts",
        path: "src/lib/also-gone.ts",
      },
    ]);
  });
});

describe("a code file's top-level names", () => {
  it("are what it declares outside any function or class, exported or not", () => {
    const source = [
      'import { join } from "node:path";',
      "export function createHttpClient() { const inner = join(); return inner; }",
      "function readNumber() {}",
      "const isValues = {}, LEADING_NUMBER = 1;",
      "export type Read<T> = T;",
      "interface WordSpec {}",
      "export class Stager { stage() {} }",
      "enum Kind { Shown }",
      'export { readNumber as readAnyLength } from "./stats";',
      'const base = process.env.VERSION_BUMP_BASE ?? env.DATABASE_URL ?? process.env["PR_BODY"];',
    ].join("\n");
    expect(topLevelNames("src/example.ts", source)).toEqual([
      "createHttpClient",
      "readNumber",
      "isValues",
      "LEADING_NUMBER",
      "Read",
      "WordSpec",
      "Stager",
      "Kind",
      "readAnyLength",
      "base",
      "VERSION_BUMP_BASE",
      "DATABASE_URL",
      "PR_BODY",
    ]);
  });
});

function filesUnder(path: string): string[] {
  if (!existsSync(path)) return [];
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path).flatMap((name) => filesUnder(join(path, name)));
}

describe("the docs' names", () => {
  // Vendor skills. ui-sdk's, from @ui-sdk/react: its docs/*.md paths live under
  // node_modules. Interfaces' two, written for outtrue: their paths are examples for any
  // project.
  const vendorSkills = [
    ".claude/skills/ui-sdk/",
    ".claude/skills/better-design-system/",
    ".claude/skills/setup-design-system/",
  ];
  const docs = [
    "AGENTS.md",
    "DESIGN.md",
    "docs/architecture.md",
    "src/components/INDEX.md",
    ...filesUnder("docs/agents"),
    ...filesUnder("docs/adr"),
    ...filesUnder(".claude/skills").filter(
      (path) => !vendorSkills.some((vendor) => path.startsWith(vendor)),
    ),
  ].filter((path) => path.endsWith(".md") && existsSync(path));
  const references = docs.flatMap((path) => docReferences(path, readFileSync(path, "utf8")));
  const declaredByFile = new Map(
    ["src", "test", ".claude/hooks"]
      .flatMap(filesUnder)
      .filter(isCodeFile)
      .map((path) => [path, new Set(topLevelNames(path, readFileSync(path, "utf8")))]),
  );
  const declared = new Set([...declaredByFile.values()].flatMap((names) => [...names]));
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8")) as {
    scripts: Record<string, string>;
  };
  const repository: Repository = {
    has: existsSync,
    declares: (name) => declared.has(name),
    declaresIn: (path, name) => declaredByFile.get(path)?.has(name) ?? false,
    hasScript: (name) => Object.hasOwn(scripts, name),
  };
  const where = ({ file, line, raw }: DocReference) => `${file}:${line}: ${raw}`;

  it("are all in the repository", () => {
    expect(references.filter((reference) => isMissing(reference, repository)).map(where)).toEqual(
      [],
    );
  });

  // Each from a doc still in the repository; AGENTS.md always is.
  it("are read from each kind of doc, paths, code names and scripts", () => {
    const read = references.map(({ file, raw }) => `${file}: ${raw}`);
    const fromKeptDocs = (expected: string[]) =>
      expected.filter((reference) => {
        const file = reference.slice(0, reference.indexOf(": "));
        return file === "AGENTS.md" || docs.includes(file);
      });
    expect(read).toEqual(
      expect.arrayContaining(
        fromKeptDocs([
          "AGENTS.md: npm run typecheck",
          "docs/agents/data-sources.md: src/lib/http-client/index.ts",
          "docs/agents/scryfall.md: npm run scryfall:get",
          "DESIGN.md: src/app/globals.css",
          "docs/architecture.md: src/db/stock.ts",
          "src/components/INDEX.md: src/components/ui/button.tsx",
          "src/components/INDEX.md: ButtonBase",
          "docs/agents/commands.md: npm run typecheck",
          "docs/agents/domain.md: test/decision-references.test.ts",
          "docs/agents/search-words.md: stockSummaryOfShown",
          "docs/agents/search-words.md: searchSetData()",
          "docs/agents/search-words.md: npm run -s scryfall:search",
          ".claude/skills/modern-web-guidance/SKILL.md: npm run -s web:guidance",
          ".claude/skills/verify-localcardboard/SKILL.md: src/db/search/command.ts",
          ".claude/skills/verify-localcardboard/features/deck.md: npm run -s deck",
        ]),
      ),
    );
    if (docs.some((path) => path.startsWith("docs/adr/"))) {
      expect(read.some((reference) => reference.startsWith("docs/adr/"))).toBe(true);
    }
  });
});
