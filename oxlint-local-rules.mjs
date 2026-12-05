// Five of them port other projects' rules, their messages and tables included:
// restricted-syntax and restricted-globals from ESLint (Copyright OpenJS Foundation and
// other contributors, <www.openjsf.org>), react-no-deprecated and react-class-display-name
// from eslint-plugin-react (Copyright (c) 2014 Yannick Croissant), and ban-ts-comment from
// typescript-eslint (Copyright (c) 2019 typescript-eslint and other contributors). All
// three are under the MIT License, whose terms are:
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import { createRequire } from "node:module";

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
// is not a use. Oxlint's own rule reports it there too (decision 95). With ESLint's
// checkGlobalObject always on, it reports the name taken from a global object too, and
// unlike ESLint's it follows a chain of any global objects (globalThis.window.fetch),
// sees through a TypeScript wrapper or a ?. chain, reads destructuring, and follows a
// const that keeps a global object and a ?:, ?? or || whose every side is the same one.
// A name may be a global's member, navigator.sendBeacon, found the same ways. In a
// module that starts with "use client", which runs in the browser, it allows a call to
// the bare name with one of our own routes, fetch("/api/suggest") (decision 155).
const TYPE_NODES = new Set([
  "TSTypeReference",
  "TSInterfaceHeritage",
  "TSClassImplements",
  "TSTypeQuery",
  "TSQualifiedName",
]);
const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);
const WRAPPERS = new Set([
  "ChainExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);
// A path on this site. A second slash or a backslash would start another host
// (//api.scryfall.com), and the browser drops a tab or newline before reading it.
const OWN_ROUTE = /^\/[^/\\]/;
const DROPPED = /[\t\n\r]/g;

function staticName(node, key) {
  if (!node.computed && key.type === "Identifier") return key.name;
  if (key.type === "Literal") return String(key.value);
  if (key.type === "TemplateLiteral" && key.expressions.length === 0)
    return key.quasis[0].value.cooked;
  return undefined;
}

function callsOwnRoute(identifier) {
  const { parent } = identifier;
  if (parent.type !== "CallExpression" || parent.callee !== identifier) return false;
  const [address] = parent.arguments;
  const text =
    address?.type === "Literal"
      ? address.value
      : address?.type === "TemplateLiteral"
        ? address.quasis[0].value.cooked
        : undefined;
  return typeof text === "string" && OWN_ROUTE.test(text.replace(DROPPED, ""));
}

const restrictedGlobals = {
  meta: {
    type: "suggestion",
    docs: {
      description: "Globals and their members this repository keeps out of src, outside types",
    },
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
    const { sourceCode } = context;
    const messages = new Map(context.options.map(({ name, message }) => [name, message]));
    const holders = new Set(
      [...messages.keys()].flatMap((name) =>
        name
          .split(".")
          .slice(0, -1)
          .map((_, n, parts) => parts.slice(0, n + 1).join(".")),
      ),
    );

    const take = (key, name, path) => {
      if (name === undefined || name.includes(".")) return undefined;
      const taken = path === "" ? (GLOBAL_OBJECTS.has(name) ? "" : name) : `${path}.${name}`;
      if (messages.has(taken)) {
        context.report({
          node: key,
          message: `Unexpected use of '${taken}'. ${messages.get(taken)}`,
        });
        return undefined;
      }
      return taken === "" || holders.has(taken) ? taken : undefined;
    };
    const choices = new Map();
    const follow = (node, path) => {
      const { parent } = node;
      if (WRAPPERS.has(parent.type)) {
        follow(parent, path);
      } else if (parent.type === "MemberExpression" && parent.object === node) {
        const taken = take(parent.property, staticName(parent, parent.property), path);
        if (taken !== undefined) follow(parent, taken);
      } else if (
        (parent.type === "ConditionalExpression" && parent.test !== node) ||
        (parent.type === "LogicalExpression" && ["??", "||"].includes(parent.operator))
      ) {
        if (!choices.has(parent)) choices.set(parent, path);
        else if (choices.get(parent) === path) follow(parent, path);
      } else if (parent.type === "VariableDeclarator" && parent.init === node) {
        give(parent.id, path);
      } else if (
        ["AssignmentExpression", "AssignmentPattern"].includes(parent.type) &&
        parent.right === node &&
        parent.left.type === "ObjectPattern"
      ) {
        give(parent.left, path);
      }
    };
    const followed = new Set();
    const give = (target, path) => {
      if (target.type === "AssignmentPattern") {
        give(target.left, path);
      } else if (target.type === "ObjectPattern") {
        for (const property of target.properties) {
          if (property.type !== "Property") continue;
          const taken = take(property.key, staticName(property, property.key), path);
          if (taken !== undefined) give(property.value, taken);
        }
      } else if (target.type === "Identifier") {
        const variable = sourceCode.getScope(target).set.get(target.name);
        if (variable?.defs[0]?.parent?.kind !== "const" || followed.has(variable)) return;
        followed.add(variable);
        for (const reference of variable.references)
          if (reference.isRead()) follow(reference.identifier, path);
      }
    };

    return {
      Program(node) {
        const browser = node.body.some((statement) => statement.directive === "use client");
        const scope = sourceCode.getScope(node);
        const references = [
          ...scope.variables
            .filter((variable) => variable.defs.length === 0)
            .flatMap((variable) => variable.references),
          ...scope.through,
        ];
        for (const { identifier } of references) {
          if (TYPE_NODES.has(identifier.parent.type)) continue;
          if (browser && callsOwnRoute(identifier)) continue;
          const path = take(identifier, identifier.name, "");
          if (path !== undefined) follow(identifier, path);
        }
      },
    };
  },
};

const EXIT_CODE_NAMES = new Set(["code", "exitCode", "status"]);

function isTest(callee) {
  const named = (node) =>
    node.type === "Identifier" && (node.name === "test" || node.name === "it");
  if (named(callee)) return true;
  if (callee.type === "MemberExpression") return named(callee.object);
  return callee.type === "CallExpression" && isTest(callee.callee);
}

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

// typescript-eslint's ban-ts-comment with its default options. Oxlint's own checks
// TypeScript files only and differs from it on two cases (decision 95). The patterns
// are TypeScript's own, as typescript-eslint copies them.
const PRAGMA = /^\/\/\/?\s*@ts-(?<directive>check|nocheck)(?<description>.*)$/;
const LINE_DIRECTIVE = /^\/*\s*@ts-(?<directive>expect-error|ignore)(?<description>.*)/;
const BLOCK_DIRECTIVE = /^\s*(?:\/|\*)*\s*@ts-(?<directive>expect-error|ignore)(?<description>.*)/;
const MINIMUM_DESCRIPTION = 3;
const graphemes = new Intl.Segmenter();

function directiveIn(comment) {
  if (comment.type === "Line")
    return (PRAGMA.exec(`//${comment.value}`) ?? LINE_DIRECTIVE.exec(comment.value))?.groups;
  return BLOCK_DIRECTIVE.exec(comment.value.split(/\r\n|[\r\n\u2028\u2029]/).at(-1))?.groups;
}

const banTsComment = {
  meta: {
    type: "problem",
    docs: { description: "A @ts- comment that hides TypeScript's errors" },
    hasSuggestions: true,
    messages: {
      tsIgnoreInsteadOfExpectError:
        'Use "@ts-expect-error" instead of "@ts-ignore", as "@ts-ignore" will do nothing if the following line is error-free.',
      replaceTsIgnoreWithTsExpectError: 'Replace "@ts-ignore" with "@ts-expect-error".',
      tsDirectiveComment: 'Do not use "@ts-{{directive}}" because it alters compilation errors.',
      tsDirectiveCommentRequiresDescription: `Include a description after the "@ts-{{directive}}" directive to explain why the @ts-{{directive}} is necessary. The description must be ${MINIMUM_DESCRIPTION} characters or longer.`,
    },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        const firstLine = program.body[0]?.loc.start.line;
        for (const comment of context.sourceCode.getAllComments()) {
          const found = directiveIn(comment);
          if (!found) continue;
          const { directive, description } = found;
          if (directive === "ignore") {
            const fixed = comment.value.replace("@ts-ignore", "@ts-expect-error");
            context.report({
              node: comment,
              messageId: "tsIgnoreInsteadOfExpectError",
              suggest: [
                {
                  messageId: "replaceTsIgnoreWithTsExpectError",
                  fix: (fixer) =>
                    fixer.replaceText(
                      comment,
                      comment.type === "Line" ? `//${fixed}` : `/*${fixed}*/`,
                    ),
                },
              ],
            });
          } else if (directive === "nocheck") {
            // TypeScript reads @ts-nocheck only above the first statement.
            if (firstLine === undefined || comment.loc.start.line < firstLine)
              context.report({
                node: comment,
                messageId: "tsDirectiveComment",
                data: { directive },
              });
          } else if (
            directive === "expect-error" &&
            [...graphemes.segment(description.trim())].length < MINIMUM_DESCRIPTION
          ) {
            context.report({
              node: comment,
              messageId: "tsDirectiveCommentRequiresDescription",
              data: { directive },
            });
          }
        }
      },
    };
  },
};

const REACT_VERSION = createRequire(import.meta.url)("react/package.json").version;
const atLeast = (version) => {
  const [have, want] = [REACT_VERSION, version].map((v) => v.split(/[.-]/, 3).map(Number));
  const at = have.findIndex((part, n) => part !== want[n]);
  return at === -1 || have[at] > want[at];
};
const LIFECYCLE_DOCS = (name) =>
  `https://reactjs.org/docs/react-component.html#unsafe_${name.toLowerCase()}. Use https://github.com/reactjs/react-codemod#rename-unsafe-lifecycles to automatically update your components.`;
const CREATE_ROOT = "https://reactjs.org/link/switch-to-createroot";
const DEPRECATED = Object.entries({
  "React.renderComponent": ["0.12.0", "React.render"],
  "React.renderComponentToString": ["0.12.0", "React.renderToString"],
  "React.renderComponentToStaticMarkup": ["0.12.0", "React.renderToStaticMarkup"],
  "React.isValidComponent": ["0.12.0", "React.isValidElement"],
  "React.PropTypes.component": ["0.12.0", "React.PropTypes.element"],
  "React.PropTypes.renderable": ["0.12.0", "React.PropTypes.node"],
  "React.isValidClass": ["0.12.0"],
  "this.transferPropsTo": ["0.12.0", "spread operator ({...})"],
  "React.addons.classSet": ["0.13.0", "the npm module classnames"],
  "React.addons.cloneWithProps": ["0.13.0", "React.cloneElement"],
  "React.render": ["0.14.0", "ReactDOM.render"],
  "React.unmountComponentAtNode": ["0.14.0", "ReactDOM.unmountComponentAtNode"],
  "React.findDOMNode": ["0.14.0", "ReactDOM.findDOMNode"],
  "React.renderToString": ["0.14.0", "ReactDOMServer.renderToString"],
  "React.renderToStaticMarkup": ["0.14.0", "ReactDOMServer.renderToStaticMarkup"],
  "React.addons.LinkedStateMixin": ["15.0.0"],
  "ReactPerf.printDOM": ["15.0.0", "ReactPerf.printOperations"],
  "Perf.printDOM": ["15.0.0", "Perf.printOperations"],
  "ReactPerf.getMeasurementsSummaryMap": ["15.0.0", "ReactPerf.getWasted"],
  "Perf.getMeasurementsSummaryMap": ["15.0.0", "Perf.getWasted"],
  "React.createClass": ["15.5.0", "the npm module create-react-class"],
  "React.addons.TestUtils": ["15.5.0", "ReactDOM.TestUtils"],
  "React.PropTypes": ["15.5.0", "the npm module prop-types"],
  "React.DOM": ["15.6.0", "the npm module react-dom-factories"],
  ...Object.fromEntries(
    ["componentWillMount", "componentWillReceiveProps", "componentWillUpdate"].map((name) => [
      name,
      ["16.9.0", `UNSAFE_${name}`, LIFECYCLE_DOCS(name)],
    ]),
  ),
  "ReactDOM.render": ["18.0.0", "createRoot", CREATE_ROOT],
  "ReactDOM.hydrate": ["18.0.0", "hydrateRoot", CREATE_ROOT],
  "ReactDOM.unmountComponentAtNode": ["18.0.0", "root.unmount", CREATE_ROOT],
  "ReactDOMServer.renderToNodeStream": [
    "18.0.0",
    "renderToPipeableStream",
    "https://reactjs.org/docs/react-dom-server.html#rendertonodestream",
  ],
});
const DEPRECATED_NOW = new Map(DEPRECATED.filter(([, [since]]) => atLeast(since)));
const LAST_NAMES = new Set([...DEPRECATED_NOW.keys()].map((name) => name.split(".").at(-1)));
const MODULES = {
  react: ["React"],
  "react-addons-perf": ["ReactPerf", "Perf"],
  "react-dom": ["ReactDOM"],
  "react-dom/server": ["ReactDOMServer"],
};

function reactModuleName(init) {
  for (const [module, names] of Object.entries(MODULES)) {
    if (init.arguments?.[0]?.value === module) return names[0];
    const name = names.find((one) => one === init.name);
    if (name) return name;
  }
  return undefined;
}

const COMPONENT_CLASS = /^(Pure)?Component$/;

/**
 * A class that extends Component or PureComponent, or an object passed to
 * createReactClass. The plugin's other test, a JSDoc @extends React.Component, needs
 * ESLint's getJSDocComment, which ESLint 10 dropped, so it never matched here.
 */
function isComponent(node) {
  if (node.type === "ObjectExpression") {
    const callee = node.parent.callee;
    if (callee?.type === "MemberExpression")
      return callee.object.name === "React" && callee.property.name === "createReactClass";
    return callee?.type === "Identifier" && callee.name === "createReactClass";
  }
  const { superClass } = node;
  if (superClass?.type === "MemberExpression")
    return superClass.object.name === "React" && COMPONENT_CLASS.test(superClass.property.name);
  return superClass?.type === "Identifier" && COMPONENT_CLASS.test(superClass.name);
}

const reactNoDeprecated = {
  meta: {
    type: "suggestion",
    docs: { description: "A React API that the installed React deprecates" },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;
    const check = (name, node) => {
      const deprecated = DEPRECATED_NOW.get(name);
      if (!deprecated) return;
      const [since, instead, more] = deprecated;
      const use = instead ? `, use ${instead} instead` : "";
      const see = more ? `, see ${more}` : "";
      context.report({ node, message: `${name} is deprecated since React ${since}${use}${see}` });
    };
    const checkMethods = (node) => {
      if (!isComponent(node)) return;
      for (const member of node.type === "ObjectExpression" ? node.properties : node.body.body)
        if (member.key) check(member.key.name, member.key);
    };
    return {
      MemberExpression(node) {
        if (!node.computed && LAST_NAMES.has(node.property.name))
          check(sourceCode.getText(node), node);
      },
      ImportDeclaration(node) {
        const name = MODULES[node.source.value]?.[0];
        if (!name) return;
        for (const specifier of node.specifiers)
          if (specifier.imported?.type === "Identifier")
            check(`${name}.${specifier.imported.name}`, specifier);
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || !node.init) return;
        const name = reactModuleName(node.init);
        const required =
          node.init.callee?.name === "require" &&
          MODULES[node.init.arguments?.[0]?.value] !== undefined;
        if (!name && !required) return;
        for (const property of node.id.properties)
          if (property.type !== "RestElement" && property.key?.name)
            check(`${name ?? "React"}.${property.key.name}`, property);
      },
      ClassDeclaration: checkMethods,
      ClassExpression: checkMethods,
      ObjectExpression: checkMethods,
    };
  },
};

const isDisplayName = (key) =>
  (key.type === "Identifier" && key.name === "displayName") ||
  (key.type === "Literal" && key.value === "displayName");

function enclosingComponentClass(node) {
  for (let up = node.parent; up; up = up.parent)
    if ((up.type === "ClassDeclaration" || up.type === "ClassExpression") && isComponent(up))
      return up;
  return undefined;
}

function variableNamed(sourceCode, node, name) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.variables.find((one) => one.name === name);
    if (variable) return variable;
  }
  return undefined;
}

function namedBy(sourceCode, member) {
  const path = [];
  for (let step = member; step; step = step.object) {
    if (step.property?.type === "Identifier") path.unshift(step.property.name);
    if (step.object?.type === "Identifier") path.unshift(step.object.name);
  }
  const holder = path.slice(0, -1).join(".");
  const variable = path.length > 0 && variableNamed(sourceCode, member, path.shift());
  if (!variable) return undefined;
  const first = variable.references
    .map(({ identifier }) =>
      identifier.parent.type === "MemberExpression" ? identifier.parent : identifier,
    )
    .find((use) => sourceCode.getText(use) === holder);
  let value =
    first?.type === "MemberExpression"
      ? first.parent.right
      : first?.parent.type === "VariableDeclarator" && first.parent.init?.type !== "Identifier"
        ? first.parent.init
        : undefined;
  if (!value) {
    const def = variable.defs.find(({ type }) =>
      ["ClassName", "FunctionName", "Variable"].includes(type),
    );
    value = def?.node.init ?? def?.node;
    for (const key of value ? path : []) {
      if (!value.properties) continue;
      value = value.properties.find((property) => property.key?.name === key)?.value;
      if (!value) return undefined;
    }
  }
  return value?.type === "TSAsExpression" ? value.expression : value;
}

const reactClassDisplayName = {
  meta: {
    type: "suggestion",
    docs: { description: "A class component without a name or a displayName" },
    messages: { noDisplayName: "Component definition is missing display name" },
    schema: [],
  },
  create(context) {
    const unnamed = [];
    const named = new Set();
    const check = (node) => {
      if (!node.id && isComponent(node)) unnamed.push(node);
    };
    return {
      ClassDeclaration: check,
      ClassExpression: check,
      MethodDefinition(node) {
        if (isDisplayName(node.key)) named.add(enclosingComponentClass(node));
      },
      PropertyDefinition(node) {
        if (node.key.name === "displayName") named.add(enclosingComponentClass(node));
      },
      MemberExpression(node) {
        if (isDisplayName(node.property)) named.add(namedBy(context.sourceCode, node));
      },
      "Program:exit"() {
        for (const node of unnamed)
          if (!named.has(node)) context.report({ node, messageId: "noDisplayName" });
      },
    };
  },
};

const SCHEMA_SOURCE = /(?:^|\/)schema(?:\.ts)?$/;

function matchesFilePath(filename, target) {
  return filename === target || filename.endsWith(`/${target}`);
}

function matchesPrefix(filename, prefix) {
  return filename.startsWith(prefix) || filename.includes(`/${prefix}`);
}

function matchesAllowed(filename, path) {
  return path.endsWith("/") ? matchesPrefix(filename, path) : matchesFilePath(filename, path);
}

function propertyName(node) {
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (
    node.computed &&
    node.property.type === "Literal" &&
    typeof node.property.value === "string"
  ) {
    return node.property.value;
  }
  return undefined;
}

function exportedName(node) {
  return node.type === "Identifier" ? node.name : String(node.value);
}

const dbBoundaries = {
  meta: {
    type: "problem",
    docs: { description: "Database tables and filters that belong to a single module" },
    schema: {
      type: "array",
      items: {
        type: "object",
        properties: {
          under: { type: "array", items: { type: "string" } },
          allowed: { type: "array", items: { type: "string" } },
          symbols: { type: "array", items: { type: "string" } },
          properties: {
            type: "array",
            items: {
              type: "object",
              properties: { object: { type: "string" }, property: { type: "string" } },
              required: ["object", "property"],
              additionalProperties: false,
            },
          },
          sqlPattern: { type: "string" },
          message: { type: "string" },
        },
        required: ["message"],
        additionalProperties: false,
      },
    },
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    const active = context.options
      .filter((rule) => {
        if (rule.under && !rule.under.some((prefix) => matchesPrefix(filename, prefix))) {
          return false;
        }
        if (rule.allowed?.some((path) => matchesAllowed(filename, path))) return false;
        return true;
      })
      .map((rule) => ({
        symbols: new Set(rule.symbols ?? []),
        properties: rule.properties ?? [],
        sqlRegex: rule.sqlPattern ? new RegExp(rule.sqlPattern) : undefined,
        message: rule.message,
      }));
    if (active.length === 0) return {};

    const { sourceCode } = context;
    const schemaNamespaces = new Set();
    const schemaBindings = new Map();

    const declaredVariable = (node, name) =>
      sourceCode.getDeclaredVariables(node).find((variable) => variable.name === name);

    const resolveVariable = (idNode) => variableNamed(sourceCode, idNode, idNode.name);

    const isSchemaNamespace = (node) =>
      node.type === "Identifier" && schemaNamespaces.has(resolveVariable(node));

    const resolveBoundSchemaName = (node) => {
      if (node.type === "Identifier") return schemaBindings.get(resolveVariable(node));
      if (node.type === "MemberExpression" && isSchemaNamespace(node.object)) {
        return propertyName(node);
      }
      return undefined;
    };

    const reportSymbol = (node, name) => {
      for (const rule of active) {
        if (rule.symbols.has(name)) context.report({ node, message: rule.message });
      }
    };

    const reportProperty = (node, target, prop) => {
      for (const rule of active) {
        if (
          rule.properties.some(({ object, property }) => object === target && property === prop)
        ) {
          context.report({ node, message: rule.message });
        }
      }
    };

    const checkText = (node, text) => {
      if (typeof text !== "string") return;
      for (const rule of active) {
        if (rule.sqlRegex?.test(text)) context.report({ node, message: rule.message });
      }
    };

    return {
      ImportDeclaration(node) {
        if (!SCHEMA_SOURCE.test(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          const variable = declaredVariable(specifier, specifier.local.name);
          if (specifier.type === "ImportNamespaceSpecifier") {
            if (variable) schemaNamespaces.add(variable);
          } else if (specifier.type === "ImportSpecifier") {
            const imported = exportedName(specifier.imported);
            reportSymbol(specifier, imported);
            if (variable) schemaBindings.set(variable, imported);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!node.source || !SCHEMA_SOURCE.test(String(node.source.value))) return;
        for (const specifier of node.specifiers) {
          reportSymbol(specifier, exportedName(specifier.local));
        }
      },
      ExportAllDeclaration(node) {
        if (!SCHEMA_SOURCE.test(String(node.source.value))) return;
        for (const rule of active) {
          if (rule.symbols.size > 0) context.report({ node, message: rule.message });
        }
      },
      VariableDeclarator(node) {
        if (!node.init) return;
        if (node.id.type === "ObjectPattern") {
          if (isSchemaNamespace(node.init)) {
            for (const property of node.id.properties) {
              if (property.type !== "Property" || property.computed) continue;
              const key = exportedName(property.key);
              reportSymbol(property, key);
              if (property.value.type === "Identifier") {
                const variable = declaredVariable(node, property.value.name);
                if (variable) schemaBindings.set(variable, key);
              }
            }
            return;
          }
          const target = resolveBoundSchemaName(node.init);
          if (target) {
            for (const property of node.id.properties) {
              if (property.type !== "Property" || property.computed) continue;
              reportProperty(property, target, exportedName(property.key));
            }
          }
          return;
        }
        if (node.id.type === "Identifier") {
          const variable = declaredVariable(node, node.id.name);
          if (!variable) return;
          if (isSchemaNamespace(node.init)) {
            schemaNamespaces.add(variable);
            return;
          }
          const bound = resolveBoundSchemaName(node.init);
          if (bound) schemaBindings.set(variable, bound);
        }
      },
      MemberExpression(node) {
        const prop = propertyName(node);
        if (!prop) return;
        const isDbQuery =
          node.object.type === "MemberExpression" && propertyName(node.object) === "query";
        if (isSchemaNamespace(node.object) || isDbQuery) {
          reportSymbol(node, prop);
        }
        const target = resolveBoundSchemaName(node.object);
        if (target) reportProperty(node, target, prop);
      },
      Literal(node) {
        checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.raw);
      },
    };
  },
};

// Scryfall's January 2027 image change takes away the small, large, border_crop and
// art_crop JPEGs, renames normal, and stops PNG hotlinks.
// Reported in SQL text (image_uris->>'normal', a {image_uris,large} path or a JSON path)
// and where code reads a picture links object (image_uris.normal, { png } = imageUris).
const OLD_PICTURE = "(?:small|normal|large|png|border_crop|art_crop)";
const OLD_PICTURE_NAME = new RegExp(`^${OLD_PICTURE}$`);
const OLD_PICTURE_SQL = new RegExp(String.raw`image_uris'?\s*(?:->>?\s*'|,\s*|\.)${OLD_PICTURE}\b`);
const PICTURE_LINKS = new Set(["image_uris", "imageUris"]);
const PICTURE_MESSAGE =
  "Show a card picture from Scryfall's WebP links, thumb, grid or display (pictureLinks in src/lib/scryfall/shapes.ts): its January 2027 image change takes away small, normal, large, png, border_crop and art_crop.";

function holdsPictureLinks(node) {
  while (WRAPPERS.has(node.type)) node = node.expression;
  if (node.type === "Identifier") return PICTURE_LINKS.has(node.name);
  return node.type === "MemberExpression" && PICTURE_LINKS.has(propertyName(node));
}

const scryfallImageLinks = {
  meta: {
    type: "problem",
    docs: { description: "A picture link Scryfall's January 2027 image change takes away" },
    schema: [],
  },
  create(context) {
    const report = (node) => context.report({ node, message: PICTURE_MESSAGE });
    const checkText = (node, text) => {
      if (typeof text === "string" && OLD_PICTURE_SQL.test(text)) report(node);
    };
    return {
      MemberExpression(node) {
        if (OLD_PICTURE_NAME.test(propertyName(node)) && holdsPictureLinks(node.object)) {
          report(node);
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || !node.init || !holdsPictureLinks(node.init)) return;
        for (const property of node.id.properties) {
          if (property.type !== "Property") continue;
          if (OLD_PICTURE_NAME.test(staticName(property, property.key))) report(property);
        }
      },
      Literal(node) {
        checkText(node, node.value);
      },
      TemplateElement(node) {
        checkText(node, node.value.raw);
      },
    };
  },
};

// Next writes a NEXT_PUBLIC_ variable into the JavaScript every browser downloads, so
// none holds a credential or the database's address.
const PUBLIC_CREDENTIAL = /^NEXT_PUBLIC_\w*(?:KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL)/;

const publicEnv = {
  meta: {
    type: "problem",
    docs: { description: "A credential in a variable Next sends to the browser" },
    schema: [],
  },
  create(context) {
    const reported = new Set();
    const check = (node, name) => {
      if (typeof name !== "string" || !PUBLIC_CREDENTIAL.test(name)) return;
      if (reported.has(node.range[0])) return;
      reported.add(node.range[0]);
      context.report({
        node,
        message: `${name} is written into the JavaScript every browser downloads, as is every NEXT_PUBLIC_ variable. Keep a key, secret, token, password or the database's address in a server-only variable, without the prefix.`,
      });
    };
    return {
      Identifier(node) {
        check(node, node.name);
      },
      Literal(node) {
        check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked);
      },
    };
  },
};

const CACHE_CONTROL_MESSAGE =
  'API responses must set an explicit Cache-Control header (for example { headers: { "Cache-Control": "no-store" } }) on both success and error paths.';

function unwrapNode(node) {
  let current = node;
  while (current && WRAPPERS.has(current.type)) current = current.expression;
  return current;
}

const RESPONSES = new Set(["Response", "NextResponse"]);

function isResponseCall(node) {
  const { callee } = node;
  if (node.type === "NewExpression")
    return callee.type === "Identifier" && RESPONSES.has(callee.name);
  return (
    node.type === "CallExpression" &&
    callee.type === "MemberExpression" &&
    callee.object.type === "Identifier" &&
    RESPONSES.has(callee.object.name) &&
    propertyName(callee) === "json"
  );
}

const UNREAD = Symbol("unread");
const NO_HEADERS = { type: "ObjectExpression", properties: [] };

// A response's options, or their headers, as the file shows them: an object written in
// place or kept in a const, or a new Headers() of one. Undefined where the file can't tell,
// such as a parameter, or a const changed after it is made (headers.set(), Object.assign()).
function heldObject(sourceCode, node, seen = new Set()) {
  const value = unwrapNode(node);
  if (value?.type === "ObjectExpression") return value;
  if (value?.type === "NewExpression" && value.callee.type === "Identifier") {
    if (value.callee.name !== "Headers") return undefined;
    const [init] = value.arguments;
    return init ? heldObject(sourceCode, init, seen) : NO_HEADERS;
  }
  if (value?.type !== "Identifier") return undefined;
  const variable = variableNamed(sourceCode, value, value.name);
  const definition = variable?.defs[0];
  if (
    definition?.type !== "Variable" ||
    definition.parent.kind !== "const" ||
    definition.node.id.type !== "Identifier" ||
    seen.has(variable) ||
    variable.references.some(changesThrough)
  ) {
    return undefined;
  }
  return heldObject(sourceCode, definition.node.init, new Set(seen).add(variable));
}

function changesThrough({ identifier }) {
  let node = identifier;
  while (WRAPPERS.has(node.parent.type)) node = node.parent;
  const { parent } = node;
  if (parent.type === "MemberExpression") return parent.object === node;
  return (
    (parent.type === "CallExpression" || parent.type === "NewExpression") &&
    parent.arguments.includes(node) &&
    !isResponseCall(parent) &&
    !(parent.callee.type === "Identifier" && parent.callee.name === "Headers")
  );
}

// The value an object ends up giving the named property, a spread's included. Undefined
// when it gives none, and UNREAD when a spread the file can't read may give it.
function givenValue(sourceCode, object, named, seen = new Set()) {
  if (seen.has(object)) return UNREAD;
  const inside = new Set(seen).add(object);
  let given;
  for (const property of object.properties) {
    if (property.type === "SpreadElement") {
      const spread = heldObject(sourceCode, property.argument);
      const value = spread ? givenValue(sourceCode, spread, named, inside) : UNREAD;
      if (value !== undefined) given = value;
    } else if (property.type === "Property") {
      const name = staticName(property, property.key);
      if (name !== undefined && named(name)) given = property.value;
    }
  }
  return given;
}

const apiResponseCacheControl = {
  meta: {
    type: "problem",
    docs: { description: "Require an explicit Cache-Control header on API JSON/Response returns" },
    schema: [],
  },
  create(context) {
    const { sourceCode } = context;
    // True only where the file shows the options, and they give no Cache-Control.
    const missesCacheControl = (initArg) => {
      const init = heldObject(sourceCode, initArg);
      if (!init) return false;
      const headersValue = givenValue(sourceCode, init, (name) => name === "headers");
      if (headersValue === undefined) return true;
      const headers = headersValue !== UNREAD && heldObject(sourceCode, headersValue);
      const isCacheControl = (name) => name.toLowerCase() === "cache-control";
      return Boolean(headers) && givenValue(sourceCode, headers, isCacheControl) === undefined;
    };

    const check = (node) => {
      if (!isResponseCall(node)) return;
      const initArg = node.arguments[1];
      if (!initArg || missesCacheControl(initArg)) {
        context.report({ node, message: CACHE_CONTROL_MESSAGE });
      }
    };
    return { CallExpression: check, NewExpression: check };
  },
};

// A stream joined with .pipe() leaves the source stream's errors unheard, so an unreadable
// download stopped the process instead of failing the run (#787). Zod's .pipe() is allowed
// when its chain starts at zod's import, under any name, or at a const in this file that
// does. The rule reads one file and no types, so it can't see what a parameter, a
// function's result or another module's export holds. It refuses those, and its message
// says how to keep a .pipe() that isn't a stream.
const PIPE_MESSAGE =
  "Join streams with pipeline (node:stream/promises): .pipe() leaves a source stream's error unheard, so a bad download crashes the run instead of failing it. If this isn't a stream, put `// oxlint-disable-next-line local/no-bare-pipe -- <what it is>` above it.";
const ZOD = /^zod(?:\/|$)/;

function chainRoot(node) {
  for (;;) {
    if (node.type === "MemberExpression") node = node.object;
    else if (node.type === "CallExpression") node = node.callee;
    else if (WRAPPERS.has(node.type)) node = node.expression;
    else return node;
  }
}

function fromZod(sourceCode, node, seen = new Set()) {
  const root = chainRoot(node);
  if (root.type !== "Identifier") return false;
  const variable = variableNamed(sourceCode, root, root.name);
  const definition = variable?.defs[0];
  if (!definition || seen.has(variable)) return false;
  if (definition.type === "ImportBinding") return ZOD.test(definition.parent.source.value);
  return (
    definition.type === "Variable" &&
    definition.parent.kind === "const" &&
    definition.node.id.type === "Identifier" &&
    Boolean(definition.node.init) &&
    fromZod(sourceCode, definition.node.init, new Set(seen).add(variable))
  );
}

const noBarePipe = {
  meta: {
    type: "problem",
    docs: { description: "A stream joined with .pipe() instead of pipeline" },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression") return;
        if (staticName(callee, callee.property) !== "pipe") return;
        if (fromZod(context.sourceCode, callee.object)) return;
        context.report({ node, message: PIPE_MESSAGE });
      },
    };
  },
};

const local = {
  meta: { name: "local" },
  rules: {
    "api-response-cache-control": apiResponseCacheControl,
    "ban-ts-comment": banTsComment,
    "db-boundaries": dbBoundaries,
    "exit-code-only": exitCodeOnly,
    "no-bare-pipe": noBarePipe,
    "public-env": publicEnv,
    "react-class-display-name": reactClassDisplayName,
    "react-no-deprecated": reactNoDeprecated,
    "restricted-globals": restrictedGlobals,
    "restricted-syntax": restrictedSyntax,
    "scryfall-image-links": scryfallImageLinks,
  },
};

export default local;
