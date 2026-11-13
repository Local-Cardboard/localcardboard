// Lint rules of our own, switched on in eslint.config.mjs. Each has its test in
// test/eslint-<rule>.test.ts, through ESLint's RuleTester.

// #377: on #366 a test that checked only the exit code went on passing after
// the behaviour it guarded had changed. A test whose every expect takes an exit
// code (a value named code, exitCode or status, bare or as a member's last name)
// is flagged, so it checks what was printed too.
const EXIT_CODE_NAMES = new Set(["code", "exitCode", "status"]);

/** test(…), it(…), it.only(…) and the like, or test.each(…)(…). */
function isTest(callee) {
  const named = (node) =>
    node.type === "Identifier" && (node.name === "test" || node.name === "it");
  if (named(callee)) return true;
  if (callee.type === "MemberExpression") return named(callee.object);
  return callee.type === "CallExpression" && isTest(callee.callee);
}

/** expect(code), expect(result.exitCode), expect((await ran()).status). */
function takesExitCode(expectCall) {
  const [value] = expectCall.arguments;
  if (!value) return false;
  if (value.type === "Identifier") return EXIT_CODE_NAMES.has(value.name);
  return (
    value.type === "MemberExpression" &&
    !value.computed &&
    value.property.type === "Identifier" &&
    EXIT_CODE_NAMES.has(value.property.name)
  );
}

const exitCodeOnly = {
  meta: {
    type: "problem",
    docs: { description: "A test that checks only an exit code" },
    messages: {
      exitCodeOnly: "This test checks only an exit code: check what was printed as well.",
    },
    schema: [],
  },
  create(context) {
    // One entry for each test call being walked: its node and the expects in it.
    const open = [];
    const isCallback = (node) =>
      node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";
    return {
      CallExpression(node) {
        if (isTest(node.callee) && node.arguments.some(isCallback))
          open.push({ node, expects: [] });
        else if (node.callee.type === "Identifier" && node.callee.name === "expect")
          open.at(-1)?.expects.push(node);
      },
      "CallExpression:exit"(node) {
        if (open.at(-1)?.node !== node) return;
        const { expects } = open.pop();
        if (expects.length > 0 && expects.every(takesExitCode))
          context.report({ node, messageId: "exitCodeOnly" });
      },
    };
  },
};

const local = { rules: { "exit-code-only": exitCodeOnly } };

export default local;
