import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import ts from "typescript";

// NUL-separated, so git leaves a name such as café.ts unquoted. A file deleted but not yet
// staged is still listed, and lstat leaves it out (LCB-226).
export const repoFiles = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((path) => path && lstatSync(path, { throwIfNoEntry: false })?.isFile());

const texts = new Map<string, string>();

export function readRepoFile(path: string): string {
  let text = texts.get(path);
  if (text === undefined) {
    text = readFileSync(path, "utf8");
    texts.set(path, text);
  }
  return text;
}

interface Literal {
  text: string;
  isStrictlyComparedToIdentifier: boolean;
}

interface Scan {
  names: Set<string>;
  literals: Literal[];
}

const scans = new Map<string, { source: string; scan: Scan }>();

export function scan(path: string, source: string): Scan {
  const cached = scans.get(path);
  if (cached?.source === source) return cached.scan;
  const found: Scan = { names: new Set(), literals: [] };
  const visit = (node: ts.Node, parent?: ts.Node): void => {
    if (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) found.names.add(node.text);
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      found.literals.push({
        text: node.text,
        isStrictlyComparedToIdentifier:
          parent !== undefined &&
          ts.isBinaryExpression(parent) &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
          ts.isIdentifier(parent.left === node ? parent.right : parent.left),
      });
    }
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  scans.set(path, { source, scan: found });
  return found;
}
