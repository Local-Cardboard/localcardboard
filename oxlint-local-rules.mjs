// Lint rules of our own, switched on in oxlint.config.ts as Oxlint JS plugin rules.
// Each has its test in test/lint-<rule>.test.ts.

// ESLint's no-restricted-syntax, which Oxlint doesn't have (decision 92): each option
// is a selector and the message to report on a node it matches.
const restrictedSyntax = {
  meta: {
    type: "suggestion",
    docs: { description: "Syntax this repository keeps out, by selector" },
    schema: {
      type: "array",
      items: {
        type: "object",
        properties: { selector: { type: "string" }, message: { type: "string" } },
        required: ["selector", "message"],
        additionalProperties: false,
      },
    },
  },
  create(context) {
    const visitors = {};
    for (const { selector, message } of context.options) {
      const report = (node) => context.report({ node, message });
      const earlier = visitors[selector];
      visitors[selector] = earlier
        ? (node) => {
            earlier(node);
            report(node);
          }
        : report;
    }
    return visitors;
  },
};

// ESLint's no-restricted-globals as ESLint 10 has it: a name in a type (typeof fetch)
// is not a use. Oxlint's own rule reports it there too (decision 92).
const TYPE_NODES = new Set([
  "TSTypeReference",
  "TSInterfaceHeritage",
  "TSClassImplements",
  "TSTypeQuery",
  "TSQualifiedName",
]);

const restrictedGlobals = {
  meta: {
    type: "suggestion",
    docs: { description: "Globals this repository keeps out, outside types" },
    schema: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, message: { type: "string" } },
        required: ["name", "message"],
        additionalProperties: false,
      },
    },
  },
  create(context) {
    const messages = new Map(context.options.map(({ name, message }) => [name, message]));
    const report = (reference) => {
      const { identifier } = reference;
      if (!messages.has(identifier.name) || TYPE_NODES.has(identifier.parent.type)) return;
      context.report({
        node: identifier,
        message: `Unexpected use of '${identifier.name}'. ${messages.get(identifier.name)}`,
      });
    };
    return {
      Program(node) {
        const scope = context.sourceCode.getScope(node);
        // A global the environment declares, and one declared nowhere.
        for (const variable of scope.variables)
          if (variable.defs.length === 0) variable.references.forEach(report);
        scope.through.forEach(report);
      },
    };
  },
};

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

const local = {
  meta: { name: "local" },
  rules: {
    "exit-code-only": exitCodeOnly,
    "restricted-globals": restrictedGlobals,
    "restricted-syntax": restrictedSyntax,
  },
};

export default local;
