import ts from "typescript";

// A repository path or code name a doc writes in backticks, and where.
export type DocReference =
  | { kind: "path"; file: string; line: number; raw: string; path: string }
  | { kind: "symbol"; file: string; line: number; raw: string; name: string };

export interface Repository {
  // A file or folder at this path, from the top of the repository.
  has(path: string): boolean;
  // A code file declares this name at its top level.
  declares(name: string): boolean;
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

const CODE_SPAN = /(`+)(.+?)(?<!`)\1(?!`)/g;
const FENCED_BLOCK = /^ *```[\s\S]*?^ *```/gm;
const SENTENCE_END = /[.!?](?=\s)/g;
const ADR_STATUS = /^---\nstatus: (.+)\n/;
// An ADR's Why and Changes record how it got where it is, so they name files and code
// since deleted, as decision 93's Why names video-capture.test.ts.
const ADR_HISTORY = /^\*\*(?:Why|Changes):\*\*/m;

export function isCodeFile(path: string): boolean {
  return CODE_EXTENSIONS.some((extension) => path.endsWith(extension));
}

// The paths and code names a doc states as current: all of a doc outside docs/adr, and
// of an ADR only an accepted one's decision. Fenced code blocks are left out.
export function docReferences(file: string, text: string): DocReference[] {
  return currentPart(file, text)
    .replace(FENCED_BLOCK, (block) => block.replace(/[^\n]/g, " "))
    .split("\n")
    .flatMap((line, index) => lineReferences(file, index + 1, line));
}

function currentPart(file: string, text: string): string {
  if (!file.startsWith("docs/adr/")) return text;
  if (ADR_STATUS.exec(text)?.[1] !== "accepted") return "";
  return text.split(ADR_HISTORY)[0]!;
}

function asPath(raw: string): string {
  return raw.replace(/:\d+$/, "").replace(/\/$/, "");
}

// A line is one paragraph, list item or table row. A bare code name is a reference only in
// a sentence that names a code file, as "`setsOf` in `src/db/search/set-lookup.ts`" does:
// elsewhere a camelCase word is as likely a browser's, a library's or a config file's.
// Written as a call with nothing in its brackets, it is one anywhere.
function lineReferences(file: string, line: number, text: string): DocReference[] {
  const masked = text.replace(CODE_SPAN, (span) => "x".repeat(span.length));
  const ends = [...masked.matchAll(SENTENCE_END)].map(({ index }) => index);
  const spans = [...text.matchAll(CODE_SPAN)].map((match) => ({
    raw: match[2]!.trim(),
    sentence: ends.filter((end) => end < match.index).length,
  }));
  const besideCode = new Set(
    spans
      .filter(({ raw }) => REPO_PATH.test(raw) && isCodeFile(asPath(raw)))
      .map(({ sentence }) => sentence),
  );
  return spans.flatMap(({ raw, sentence }): DocReference[] => {
    if (REPO_PATH.test(raw)) return [{ kind: "path", file, line, raw, path: asPath(raw) }];
    const [, name, after] = CODE_NAME.exec(raw) ?? [];
    if (!name || !CODE_SHAPED.test(name)) return [];
    if (after !== "()" && !besideCode.has(sentence)) return [];
    return [{ kind: "symbol", file, line, raw, name }];
  });
}

// A path may leave off a code file's extension: "either `src/tools/prove-search-text`
// file (`.mjs` or `.ts`)".
export function isMissing(reference: DocReference, repository: Repository): boolean {
  if (reference.kind === "symbol") return !repository.declares(reference.name);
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
