// restricted-syntax and restricted-globals port ESLint's rules (Copyright OpenJS Foundation
// and other contributors, <www.openjsf.org>), and ban-ts-comment ports typescript-eslint's
// (Copyright (c) 2019 typescript-eslint and other contributors). Both are under the MIT
// License, whose terms are:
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

// Oxlint checks a rule's options against its schema, and refuses options for a rule
// without one. Each rule here that takes options takes a list of objects.
const listOf = (properties, required = Object.keys(properties)) => ({
  type: "array",
  items: { type: "object", properties, required, additionalProperties: false },
});
const TEXT = { type: "string" };
const TEXTS = { type: "array", items: TEXT };

// What leaves a value as it is: a ?. chain and TypeScript's casts.
const WRAPPERS = new Set(
  "ChainExpression TSAsExpression TSSatisfiesExpression TSNonNullExpression TSTypeAssertion".split(
    " ",
  ),
);

function unwrap(node) {
  while (node && WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

// A key the file spells out: a.b, a["b"], a[`b`], { b }, { "b": c }.
function staticName(node, key) {
  if (!node.computed && key.type === "Identifier") return key.name;
  if (key.type === "Literal") return String(key.value);
  if (key.type === "TemplateLiteral" && key.expressions.length === 0)
    return key.quasis[0].value.cooked;
  return undefined;
}

const memberName = (member) => staticName(member, member.property);
const keyName = (key) => (key.type === "Identifier" ? key.name : String(key.value));

function variableNamed(sourceCode, node, name) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.variables.find((one) => one.name === name);
    if (variable) return variable;
  }
  return undefined;
}

// The const a name is declared with, when it holds one value: const name = value.
function constDefinition(variable) {
  const definition = variable?.defs[0];
  return definition?.type === "Variable" &&
    definition.parent.kind === "const" &&
    definition.node.id.type === "Identifier"
    ? definition
    : undefined;
}

// Calls check(node, text) on each string the file writes: a literal or a template's piece.
// A template's piece is its raw text, or with read "cooked" the text its escapes stand for.
const eachText = (check, read = "raw") => ({
  Literal(node) {
    if (typeof node.value === "string") check(node, node.value);
  },
  TemplateElement(node) {
    const text = node.value[read];
    if (typeof text === "string") check(node, text);
  },
});

const restrictedSyntax = {
  meta: { type: "suggestion", schema: listOf({ selector: TEXT, message: TEXT }) },
  create(context) {
    const visitors = {};
    for (const { selector, message } of context.options) {
      const earlier = visitors[selector];
      visitors[selector] = (node) => {
        earlier?.(node);
        context.report({ node, message });
      };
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
// A name may be a global's member, navigator.sendBeacon, found the same ways.
const TYPE_NODES = new Set(
  "TSTypeReference TSInterfaceHeritage TSClassImplements TSTypeQuery TSQualifiedName".split(" "),
);
const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);

const restrictedGlobals = {
  meta: { type: "suggestion", schema: listOf({ name: TEXT, message: TEXT }) },
  create(context) {
    const { sourceCode } = context;
    const messages = new Map(context.options.map(({ name, message }) => [name, message]));
    // navigator for navigator.sendBeacon: a path that leads on to a restricted name.
    const holders = new Set(
      [...messages.keys()].flatMap((name) =>
        name
          .split(".")
          .slice(0, -1)
          .map((_, n, parts) => parts.slice(0, n + 1).join(".")),
      ),
    );

    // The path a key leads to from path ("" for a global object), when it leads on.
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
        const scope = sourceCode.getScope(node);
        const references = [
          ...scope.variables
            .filter((variable) => variable.defs.length === 0)
            .flatMap((variable) => variable.references),
          ...scope.through,
        ];
        for (const { identifier } of references) {
          if (TYPE_NODES.has(identifier.parent.type)) continue;
          const path = take(identifier, identifier.name, "");
          if (path !== undefined) follow(identifier, path);
        }
      },
    };
  },
};

// A test whose every expect() reads an exit code: expect(code), expect(result.status).
const EXIT_CODE_NAMES = new Set(["code", "exitCode", "status"]);
const isTestName = (node) =>
  node.type === "Identifier" && (node.name === "test" || node.name === "it");
const isTest = (callee) =>
  isTestName(callee) ||
  (callee.type === "MemberExpression" && isTestName(callee.object)) ||
  (callee.type === "CallExpression" && isTest(callee.callee));
const isCallback = (node) =>
  node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression";

function takesExitCode({ arguments: [value] }) {
  if (value?.type === "Identifier") return EXIT_CODE_NAMES.has(value.name);
  return value?.type === "MemberExpression" && EXIT_CODE_NAMES.has(memberName(value));
}

const exitCodeOnly = {
  meta: { type: "problem" },
  create(context) {
    const open = [];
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
          context.report({
            node,
            message: "This test checks only an exit code: check what was printed as well.",
          });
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
    hasSuggestions: true,
    messages: {
      tsIgnoreInsteadOfExpectError:
        'Use "@ts-expect-error" instead of "@ts-ignore", as "@ts-ignore" will do nothing if the following line is error-free.',
      replaceTsIgnoreWithTsExpectError: 'Replace "@ts-ignore" with "@ts-expect-error".',
      tsDirectiveComment: 'Do not use "@ts-{{directive}}" because it alters compilation errors.',
      tsDirectiveCommentRequiresDescription: `Include a description after the "@ts-{{directive}}" directive to explain why the @ts-{{directive}} is necessary. The description must be ${MINIMUM_DESCRIPTION} characters or longer.`,
    },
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

// A table, or a column or filter on one, that only its owning module reads: by the name
// the schema exports it under, by db.query.<name>, or by its name in SQL text.
const SCHEMA_SOURCE = /(?:^|\/)schema(?:\.ts)?$/;
const fromSchema = (node) => node.source && SCHEMA_SOURCE.test(String(node.source.value));

// A path ending in / is a folder, found anywhere in the file's path; any other is a file.
const inPath = (filename, path) =>
  path.endsWith("/")
    ? filename.startsWith(path) || filename.includes(`/${path}`)
    : filename === path || filename.endsWith(`/${path}`);

const dbBoundaries = {
  meta: {
    type: "problem",
    schema: listOf(
      {
        under: TEXTS,
        allowed: TEXTS,
        symbols: TEXTS,
        properties: listOf({ object: TEXT, property: TEXT }),
        sqlPattern: TEXT,
        message: TEXT,
      },
      ["message"],
    ),
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    const active = context.options
      .filter(
        ({ under, allowed }) =>
          (!under || under.some((path) => inPath(filename, path))) &&
          !allowed?.some((path) => inPath(filename, path)),
      )
      .map(({ symbols = [], properties = [], sqlPattern, message }) => ({
        symbols: new Set(symbols),
        properties,
        sql: sqlPattern ? new RegExp(sqlPattern) : undefined,
        message,
      }));
    if (active.length === 0) return {};

    const { sourceCode } = context;
    const report = (node, breaks) => {
      for (const rule of active) if (breaks(rule)) context.report({ node, message: rule.message });
    };
    const reportSymbol = (node, name) => report(node, (rule) => rule.symbols.has(name));
    const reportProperty = (node, table, name) =>
      report(node, (rule) =>
        rule.properties.some(({ object, property }) => object === table && property === name),
      );

    // The variables that hold the whole schema, and those that hold one of its tables.
    const namespaces = new Set();
    const tables = new Map();
    const declared = (node, name) =>
      sourceCode.getDeclaredVariables(node).find((variable) => variable.name === name);
    const resolve = (node) => variableNamed(sourceCode, node, node.name);
    const isNamespace = (node) => node.type === "Identifier" && namespaces.has(resolve(node));
    const tableIn = (node) => {
      if (node.type === "Identifier") return tables.get(resolve(node));
      if (node.type === "MemberExpression" && isNamespace(node.object)) return memberName(node);
      return undefined;
    };

    return {
      ImportDeclaration(node) {
        if (!fromSchema(node)) return;
        for (const specifier of node.specifiers) {
          const variable = declared(specifier, specifier.local.name);
          if (specifier.type === "ImportNamespaceSpecifier") {
            if (variable) namespaces.add(variable);
          } else if (specifier.type === "ImportSpecifier") {
            const name = keyName(specifier.imported);
            reportSymbol(specifier, name);
            if (variable) tables.set(variable, name);
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!fromSchema(node)) return;
        for (const specifier of node.specifiers) reportSymbol(specifier, keyName(specifier.local));
      },
      ExportAllDeclaration(node) {
        if (fromSchema(node)) report(node, (rule) => rule.symbols.size > 0);
      },
      VariableDeclarator(node) {
        const { id, init } = node;
        if (!init) return;
        const namespace = isNamespace(init);
        const table = namespace ? undefined : tableIn(init);
        if (id.type === "Identifier") {
          const variable = declared(node, id.name);
          if (variable && namespace) namespaces.add(variable);
          else if (variable && table) tables.set(variable, table);
          return;
        }
        if (id.type !== "ObjectPattern") return;
        for (const property of id.properties) {
          if (property.type !== "Property" || property.computed) continue;
          const key = keyName(property.key);
          if (table) reportProperty(property, table, key);
          if (!namespace) continue;
          reportSymbol(property, key);
          const { value } = property;
          const variable = value.type === "Identifier" && declared(node, value.name);
          if (variable) tables.set(variable, key);
        }
      },
      MemberExpression(node) {
        const name = memberName(node);
        if (!name) return;
        const query =
          node.object.type === "MemberExpression" && memberName(node.object) === "query";
        if (query || isNamespace(node.object)) reportSymbol(node, name);
        const table = tableIn(node.object);
        if (table) reportProperty(node, table, name);
      },
      ...eachText((node, text) => report(node, (rule) => rule.sql?.test(text))),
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
  const value = unwrap(node);
  if (value.type === "Identifier") return PICTURE_LINKS.has(value.name);
  return value.type === "MemberExpression" && PICTURE_LINKS.has(memberName(value));
}

const scryfallImageLinks = {
  meta: { type: "problem" },
  create(context) {
    const report = (node) => context.report({ node, message: PICTURE_MESSAGE });
    return {
      MemberExpression(node) {
        if (OLD_PICTURE_NAME.test(memberName(node)) && holdsPictureLinks(node.object)) report(node);
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== "ObjectPattern" || !init || !holdsPictureLinks(init)) return;
        for (const property of id.properties)
          if (
            property.type === "Property" &&
            OLD_PICTURE_NAME.test(staticName(property, property.key))
          )
            report(property);
      },
      ...eachText((node, text) => {
        if (OLD_PICTURE_SQL.test(text)) report(node);
      }),
    };
  },
};

// Next writes a NEXT_PUBLIC_ variable into the JavaScript every browser downloads, so
// none holds a credential or the database's address.
const PUBLIC_CREDENTIAL = /^NEXT_PUBLIC_\w*(?:KEY|SECRET|TOKEN|PASSWORD|DATABASE_URL)/;

const publicEnv = {
  meta: { type: "problem" },
  create(context) {
    // { NEXT_PUBLIC_X } is a key and a value at one place: report it once.
    const reported = new Set();
    const check = (node, name) => {
      if (!PUBLIC_CREDENTIAL.test(name) || reported.has(node.range[0])) return;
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
      ...eachText(check, "cooked"),
    };
  },
};

const CACHE_CONTROL_MESSAGE =
  'API responses must set an explicit Cache-Control header (for example { headers: { "Cache-Control": "no-store" } }) on both success and error paths.';
const RESPONSES = new Set(["Response", "NextResponse"]);
const isNamed = (node, names) => node.type === "Identifier" && names.has(node.name);

// new Response(body, init), Response.json(body, init) or NextResponse.json(body, init).
function isResponseCall(node) {
  const { callee } = node;
  if (node.type === "NewExpression") return isNamed(callee, RESPONSES);
  return (
    node.type === "CallExpression" &&
    callee.type === "MemberExpression" &&
    isNamed(callee.object, RESPONSES) &&
    memberName(callee) === "json"
  );
}

const UNREAD = Symbol("unread");
const NO_HEADERS = { type: "ObjectExpression", properties: [] };
const HEADERS = new Set(["Headers"]);

// A response's options, or their headers, as the file shows them: an object written in
// place or kept in a const, or a new Headers() of one. Undefined where the file can't tell,
// such as a parameter, or a const changed after it is made (headers.set(), Object.assign()).
function heldObject(sourceCode, node, seen = new Set()) {
  const value = unwrap(node);
  if (value?.type === "ObjectExpression") return value;
  if (value?.type === "NewExpression" && value.callee.type === "Identifier") {
    if (!isNamed(value.callee, HEADERS)) return undefined;
    const [init] = value.arguments;
    return init ? heldObject(sourceCode, init, seen) : NO_HEADERS;
  }
  if (value?.type !== "Identifier") return undefined;
  const variable = variableNamed(sourceCode, value, value.name);
  const definition = constDefinition(variable);
  if (!definition || seen.has(variable) || variable.references.some(changesThrough))
    return undefined;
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
    !isNamed(parent.callee, HEADERS)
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
  meta: { type: "problem" },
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
      if (!initArg || missesCacheControl(initArg))
        context.report({ node, message: CACHE_CONTROL_MESSAGE });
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
    node = unwrap(node);
    if (node.type === "MemberExpression") node = node.object;
    else if (node.type === "CallExpression") node = node.callee;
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
  const init = constDefinition(variable)?.node.init;
  return Boolean(init) && fromZod(sourceCode, init, new Set(seen).add(variable));
}

const noBarePipe = {
  meta: { type: "problem" },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression" || memberName(callee) !== "pipe") return;
        if (!fromZod(context.sourceCode, callee.object))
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
    "restricted-globals": restrictedGlobals,
    "restricted-syntax": restrictedSyntax,
    "scryfall-image-links": scryfallImageLinks,
  },
};

export default local;
