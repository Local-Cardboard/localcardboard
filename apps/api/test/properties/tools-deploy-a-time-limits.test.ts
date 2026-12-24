import { globSync, readFileSync } from "node:fs";
import * as ts from "typescript/ast";
import { API } from "typescript/sync";
import { describe, expect, it } from "vitest";

const VITEST_DEFAULT_MS = 5_000;
// On a busy CI runner, one start of a TypeScript tool took up to 1.1 s.
const ENOUGH_MS = 25_000;

const STARTERS = new Set(["exec", "execFile", "execFileSync", "execSync", "spawn", "spawnSync"]);
const TESTS = new Set(["describe", "it", "test"]);

interface Found {
  title: string;
  limit: number;
  starts: number;
}

/** The function a call is of: `it` for `it.each(…)(…)`. */
function calledName(node: ts.Node): string {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node) || ts.isCallExpression(node))
    return calledName(node.expression);
  return ts.isTaggedTemplateExpression(node) ? calledName(node.tag) : "";
}

const isFunction = (node: ts.Node) => ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** The limit a describe or test sets, as its last argument or in its options. */
function ownLimit(call: ts.CallExpression): number | undefined {
  for (const argument of call.arguments) {
    if (ts.isNumericLiteral(argument)) return Number(argument.text);
    if (!ts.isObjectLiteralExpression(argument)) continue;
    for (const property of argument.properties) {
      if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
      const { name, initializer } = property;
      if (name.text === "timeout" && ts.isNumericLiteral(initializer))
        return Number(initializer.text);
    }
  }
  return undefined;
}

/** Each test of a file, its time limit and how often it starts Node with tsx, helpers included. */
function testsOf(parser: API, file: string): Found[] {
  const text = readFileSync(file, "utf8");
  using parsed = parser.createSourceFile(file, text);
  const helpers = new Map<string, ts.Node>();
  const tests: { call: ts.CallExpression; limit: number; body: ts.Node }[] = [];

  function collect(node: ts.Node, limit: number) {
    if (ts.isFunctionDeclaration(node) && node.name) helpers.set(node.name.text, node);
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      helpers.set(node.name.text, node.initializer);
    if (ts.isCallExpression(node) && TESTS.has(calledName(node.expression))) {
      const body = node.arguments.find(isFunction);
      if (body) {
        const own = ownLimit(node) ?? limit;
        if (calledName(node.expression) !== "describe")
          tests.push({ call: node, limit: own, body });
        else body.forEachChild((child) => collect(child, own));
        return;
      }
    }
    node.forEachChild((child) => collect(child, limit));
  }
  collect(parsed.sourceFile, VITEST_DEFAULT_MS);

  const counted = new Map<ts.Node, number>();
  function starts(node: ts.Node): number {
    const known = counted.get(node);
    if (known !== undefined) return known;
    counted.set(node, 0);
    let sum = 0;
    if (ts.isCallExpression(node)) {
      const name = calledName(node.expression);
      const helper = helpers.get(name);
      if (STARTERS.has(name)) sum += /["']tsx["']/.test(text.slice(node.pos, node.end)) ? 1 : 0;
      else if (helper) sum += starts(helper);
    }
    node.forEachChild((child) => {
      sum += starts(child);
    });
    // A loop runs its body more than once, as far as anyone can tell here.
    if (ts.isForOfStatement(node) || ts.isForStatement(node) || ts.isWhileStatement(node)) sum *= 2;
    counted.set(node, sum);
    return sum;
  }
  return tests.map(({ call, limit, body }) => {
    const title = text.slice(call.arguments[0]!.pos, call.arguments[0]!.end).trim();
    return { title: `${file}: ${title}`, limit, starts: starts(body) };
  });
}

// Property tests are left out: how long each may take depends on its number of runs.
describe("a test that starts a TypeScript tool more than once", () => {
  it("has the time a busy CI runner takes for that (LCB-352, #1020)", () => {
    using parser = new API();
    const files = globSync("test/*.test.ts").filter((file) =>
      readFileSync(file, "utf8").includes("node:child_process"),
    );
    const slow = files.flatMap((file) => testsOf(parser, file)).filter(({ starts }) => starts > 1);
    // The tests this rule is from, which no change to the walk may lose.
    expect(slow.filter(({ title }) => title.includes("dev-drift.test.ts")).length).toBeGreaterThan(
      5,
    );
    expect(slow.filter(({ limit }) => limit < ENOUGH_MS)).toEqual([]);
  });
});
