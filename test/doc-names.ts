import ts from "typescript";
import { locatedCommandWords, readsStdin, shellLine, unwrap } from "../.claude/hooks/call.mjs";
import { adrSection } from "./adr-format";

// A repository path, code name or `npm run` script a doc writes in backticks, and where.
// When prose attributes a symbol to a file ("`foo` in `src/x.ts`", "`foo` from `src/x.ts`",
// "`foo` (`src/x.ts`)"), `inFile` pins the check to that file.
export type DocReference =
  | { kind: "path"; file: string; line: number; raw: string; path: string }
  | {
      kind: "symbol";
      file: string;
      line: number;
      raw: string;
      name: string;
      inFile?: string;
    }
  | { kind: "script"; file: string; line: number; raw: string; name: string };

export interface Repository {
  // A file or folder at this path, from the top of the repository.
  has(path: string): boolean;
  // Any code file declares this name at its top level (or reads it as an env var).
  declares(name: string): boolean;
  // This specific code file declares the name (or reads it as an env var).
  declaresIn(path: string, name: string): boolean;
  // package.json has a script of this name.
  hasScript(name: string): boolean;
}

const CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js"];

// One file or folder from the top of the repository, maybe with a :line: no glob, no
// <placeholder>, no command around it.
const REPO_PATH = /^(?:src|test|docs|drizzle|\.claude|\.github|data)\/[^\s*?<>{}]*$/;
// A name, maybe called or given type arguments: setsOf, searchSetData(), WordSpec<T>.
const CODE_NAME = /^([A-Za-z_$][\w$]*)(\(.*\)|<.*>)?$/;
// camelCase, PascalCase of two words or more, and CONSTANT_CASE. A lone word (search,
// Read, built) is as likely prose, a search word or SQL.
const CODE_SHAPED =
  /^(?:[a-z][a-z0-9]*[A-Z]|[A-Z][a-z0-9]+[A-Z])[A-Za-z0-9]*$|^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

// The script `npm run` runs, past npm's flags (-s, --silent, --), where npm starts a command
// anywhere in a span, as in `$V run deck-any -- npm run -s deck`.
const NPM_RUN = /(?<=^|[\s;|&(])npm run (?:-[^\s;|&()]* )*([^\s'"`;|&()-][^\s'"`;|&()]*)/g;
// A quoted string is one argument, as `git log --grep='npm run x'` searches for one, unless
// it is the command `sh -c` runs.
const QUOTED = /(\b(?:ba)?sh -c )?(['"])(.*?)\2/g;
// A script written as a pattern, as `npm run import:*` and `npm run <name>` are.
const SCRIPT_PATTERN = /[<*]/;

const CODE_SPAN = /(`+)(.+?)(?<!`)\1(?!`)/g;
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const LIST_MARKER = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/;
const QUOTE_PREFIX = /^ {0,3}>[ \t]?/;
const SHELL_PLACEHOLDER = /(?<!<)<([A-Za-z][\w:/-]*(?: [A-Za-z][\w:/-]*)*)>/g;
const SHELL_LANGUAGES = new Set(["", "sh", "shell", "bash", "dash", "ksh", "zsh"]);
const NPM_OPTIONS_WITH_VALUE = new Set([
  "--cache",
  "--globalconfig",
  "--include",
  "--location",
  "--loglevel",
  "--omit",
  "--prefix",
  "--registry",
  "--script-shell",
  "--tag",
  "--userconfig",
  "--workspace",
  "-C",
  "-L",
  "-w",
]);
const SENTENCE_END = /[.!?](?=\s)/g;
export function isCodeFile(path: string): boolean {
  return CODE_EXTENSIONS.some((extension) => path.endsWith(extension));
}

// Rejected options can name removed code. Leave the source lines in place for diagnostics.
export function docReferences(file: string, text: string): DocReference[] {
  const isAdr = file.startsWith("docs/adr/");
  const lines = text.split(/\r?\n/);
  const references: DocReference[] = [];
  let section: string | undefined;
  let inComment = false;
  let fence:
    | {
        marker: string;
        firstLine: number;
        quotes: number;
        indent: number;
        body: string[] | undefined;
      }
    | undefined;
  const finishFence = () => {
    if (fence?.body) {
      const scripts = fencedScripts(file, fence.firstLine, fence.body.join("\n"));
      const unique = new Map(scripts.map((script) => [`${script.line}:${script.raw}`, script]));
      references.push(...unique.values());
    }
    fence = undefined;
  };
  for (const [index, original] of lines.entries()) {
    let line = original;
    let quotes = 0;
    while (quotes < (fence?.quotes ?? Infinity) && QUOTE_PREFIX.test(line)) {
      line = line.replace(QUOTE_PREFIX, "");
      quotes++;
    }
    if (fence && fence.quotes > quotes) finishFence();
    const listPrefix = fence ? "" : (LIST_MARKER.exec(line)?.[0] ?? "");
    const fenceLine = line.slice(listPrefix.length);
    const [, marker, info = ""] = FENCE.exec(fenceLine) ?? [];
    const leadingSpace = /^[ \t]*/.exec(line)?.[0].length ?? 0;
    if (fence) {
      if (inComment && line.includes("-->")) {
        inComment = false;
        finishFence();
      } else if (
        marker?.startsWith(fence.marker) &&
        !info.trim() &&
        leadingSpace <= fence.indent + 3
      ) {
        finishFence();
      } else {
        fence.body?.push(line.slice(Math.min(fence.indent, leadingSpace)));
      }
    } else if (marker && !(marker.startsWith("`") && info.includes("`"))) {
      const language = info.trim().split(/\s/, 1)[0]?.toLowerCase() ?? "";
      const body = !isAdr && !inComment && SHELL_LANGUAGES.has(language) ? [] : undefined;
      const indent = listPrefix.length + fenceLine.length - fenceLine.trimStart().length;
      fence = { marker, firstLine: index + 2, quotes, indent, body };
    } else {
      for (const [boundary] of line.replace(CODE_SPAN, "").matchAll(/<!--|-->/g)) {
        inComment = boundary === "<!--";
      }
      if (isAdr) section = adrSection(original) ?? section;
      if (section !== "considered options")
        references.push(...lineReferences(file, index + 1, original));
    }
  }
  finishFence();
  return references;
}

function asPath(raw: string): string {
  return raw.replace(/:\d+$/, "").replace(/\/$/, "");
}

// Connectors between a code name (or a short list of code names) and the file it lives in.
const FILE_LINK = /^(?:\s*\(\s*|\s+(?:(?:is|are|lives|live)\s+)?(?:in|from)\s+)$/;
const NAME_LIST_SEP = /^(?:\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+)$/;

// A line is one paragraph, list item or table row. A bare code name is a reference only in
// a sentence that names a code file, as "`setsOf` in `src/db/search/set-lookup.ts`" does:
// elsewhere a camelCase word is as likely a browser's, a library's or a config file's.
// Written as a call with nothing in its brackets, it is one anywhere.
// When prose directly attributes a name (or list of names) to a file (`in`, `from`, or
// parenthetical `(<file>)`), the check pins that name to that file.
function lineReferences(file: string, line: number, text: string): DocReference[] {
  const masked = text.replace(CODE_SPAN, (span) => "x".repeat(span.length));
  const ends = [...masked.matchAll(SENTENCE_END)].map(({ index }) => index);
  const spans = [...text.matchAll(CODE_SPAN)].map((match) => ({
    raw: match[2]!.trim(),
    start: match.index,
    end: match.index + match[0].length,
    sentence: ends.filter((end) => end < match.index).length,
  }));
  const besideCode = new Set(
    spans
      .filter(({ raw }) => REPO_PATH.test(raw) && isCodeFile(asPath(raw)))
      .map(({ sentence }) => sentence),
  );
  // Map each symbol span index to its directly attributed code file, walking back across
  // "`a`, `b` and `c` (`src/file.ts`)" lists.
  const attributedFile = new Map<number, string>();
  for (let i = 1; i < spans.length; i++) {
    const target = spans[i]!;
    if (!REPO_PATH.test(target.raw)) continue;
    const targetPath = asPath(target.raw);
    if (!isCodeFile(targetPath)) continue;
    const prev = spans[i - 1]!;
    const between = text.slice(prev.end, target.start);
    if (!FILE_LINK.test(between)) continue;
    let cursor = i - 1;
    while (cursor >= 0) {
      const candidate = spans[cursor]!;
      const [, name] = CODE_NAME.exec(candidate.raw) ?? [];
      if (!name || !CODE_SHAPED.test(name)) break;
      attributedFile.set(cursor, targetPath);
      if (cursor === 0) break;
      const sep = text.slice(spans[cursor - 1]!.end, candidate.start);
      if (!NAME_LIST_SEP.test(sep)) break;
      cursor--;
    }
  }
  return spans.flatMap(({ raw, sentence }, index): DocReference[] => {
    const scripts = scriptReferences(file, line, raw);
    if (scripts.length > 0) return scripts;
    if (REPO_PATH.test(raw)) return [{ kind: "path", file, line, raw, path: asPath(raw) }];
    const [, name, after] = CODE_NAME.exec(raw) ?? [];
    if (!name || !CODE_SHAPED.test(name)) return [];
    if (after !== "()" && !besideCode.has(sentence)) return [];
    const inFile = attributedFile.get(index);
    return [{ kind: "symbol", file, line, raw, name, ...(inFile && { inFile }) }];
  });
}

function scriptReferences(file: string, line: number, raw: string): DocReference[] {
  const commands = raw.replace(QUOTED, (_, shell: string | undefined, _quote, inner: string) =>
    shell ? shell + inner : "",
  );
  return [...commands.matchAll(NPM_RUN)].flatMap(([command, name]): DocReference[] =>
    SCRIPT_PATTERN.test(name!) ? [] : [{ kind: "script", file, line, raw: command, name: name! }],
  );
}

function fencedScripts(file: string, firstLine: number, source: string): DocReference[] {
  // Shell syntax treats `<script>` as redirections, which can hide the placeholder in argv.
  const shell = source.replace(SHELL_PLACEHOLDER, (placeholder, name: string) =>
    /\bnpm[ \t]+run\b/.test(name) ? placeholder : `*${name.replaceAll(" ", "-")}*`,
  );
  return locatedCommandWords(shell).flatMap(({ lines, endLines, words, stdin }): DocReference[] => {
    let start = words[0] === "$" ? 1 : 0;
    while (words[start] === "time" || words[start] === "!") start++;
    let run = unwrap(words.slice(start));
    const program = run.words[0];
    if (
      (program === "$V" || program?.endsWith("/lcb-verify.sh") || program === "lcb-verify.sh") &&
      run.words[1] === "run"
    ) {
      run = unwrap(run.words.slice(run.words[3] === "--" ? 4 : 3));
    }
    const command = run.words;
    const programIndex = words.length - command.length;
    const programLine = words[programIndex] === command[0] ? lines[programIndex] : undefined;
    const nested = run.line ?? shellLine(command);
    if (nested !== undefined) {
      const nestedIndex = words.indexOf(
        nested,
        run.line === undefined ? Math.max(0, programIndex) + 1 : 0,
      );
      const nestedStart = firstLine + (lines[nestedIndex] ?? programLine ?? lines[0] ?? 1) - 1;
      const nestedEnd = endLines[nestedIndex];
      return fencedScripts(file, nestedStart, nested).map((ref) =>
        nestedEnd === undefined
          ? ref
          : { ...ref, line: Math.min(ref.line, firstLine + nestedEnd - 1) },
      );
    }
    if (stdin && readsStdin(command)) {
      return fencedScripts(file, firstLine + stdin.line - 1, stdin.body);
    }
    if (command[0] !== "npm") return [];

    const verb = npmOperand(command, 1);
    if (command[verb] !== "run" && command[verb] !== "run-script") return [];
    const scriptIndex = npmOperand(command, verb + 1);
    const name = command[scriptIndex];
    if (!name || name === "{}" || SCRIPT_PATTERN.test(name) || /[$…]|\.\.\./.test(name)) return [];
    const raw = command.slice(0, scriptIndex + 1).join(" ");
    const line = firstLine + (programLine ?? lines[0] ?? 1) - 1;
    return [{ kind: "script", file, line, raw, name }];
  });
}

function npmOperand(words: string[], start: number): number {
  let index = start;
  for (let option = words[index]; option?.startsWith("-"); option = words[index]) {
    if (option === "--") return index + 1;
    const colorValue =
      option === "--color" && /^(?:always|true|false)$/.test(words[index + 1] ?? "");
    index += NPM_OPTIONS_WITH_VALUE.has(option) || colorValue ? 2 : 1;
  }
  return index;
}

// A path may leave off a code file's extension: "either `src/tools/prove-search-text`
// file (`.mjs` or `.ts`)".
export function isMissing(reference: DocReference, repository: Repository): boolean {
  if (reference.kind === "script") return !repository.hasScript(reference.name);
  if (reference.kind === "symbol") {
    if (reference.inFile) {
      return !["", ...CODE_EXTENSIONS].some((extension) =>
        repository.declaresIn(reference.inFile! + extension, reference.name),
      );
    }
    return !repository.declares(reference.name);
  }
  const { path } = reference;
  return !["", ...CODE_EXTENSIONS].some((extension) => repository.has(path + extension));
}

// Exported or not: a doc cites a module's own helpers too, as `readNumber` in
// src/lib/search/stats.ts, and environment variables read from `process.env` or `env`,
// as `VERSION_BUMP_BASE` in test/version-bump.test.ts.
export function topLevelNames(file: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const declared = sourceFile.statements.flatMap((statement) => {
    if (ts.isVariableStatement(statement)) {
      return statement.declarationList.declarations.flatMap(({ name }) =>
        ts.isIdentifier(name) ? [name.text] : [],
      );
    }
    if (ts.isExportDeclaration(statement)) {
      const clause = statement.exportClause;
      return clause && ts.isNamedExports(clause)
        ? clause.elements.map(({ name }) => name.text)
        : [];
    }
    if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement)
    ) {
      return statement.name ? [statement.name.text] : [];
    }
    return [];
  });
  const envVars: string[] = [];
  const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
  const isEnvObject = (node: ts.Expression): boolean =>
    (ts.isIdentifier(node) && node.text === "env") ||
    (ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "process" &&
      node.name.text === "env");
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && isEnvObject(node.expression)) {
      if (ENV_NAME.test(node.name.text)) envVars.push(node.name.text);
    } else if (
      ts.isElementAccessExpression(node) &&
      isEnvObject(node.expression) &&
      ts.isStringLiteral(node.argumentExpression) &&
      ENV_NAME.test(node.argumentExpression.text)
    ) {
      envVars.push(node.argumentExpression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...declared, ...envVars];
}
