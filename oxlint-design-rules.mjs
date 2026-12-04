// Design-system rules outtrue lacks (decision 130), switched on in oxlint.config.ts as the
// `design-gaps` Oxlint JS plugin. Four close a gap @shadcn/lint covered before outtrue took
// its place: an arbitrary value outtrue's no-raw-values lets through, a class Tailwind can't
// generate, a <style> element, and a className on a design-system component the linter can't
// read. The fifth holds search palette text to its type roles.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { __unstable__loadDesignSystem } from "@tailwindcss/node";

// Where classes are written: the className attribute and the calls that join classes.
const CLASS_FUNCTIONS = new Set(["cn", "clsx", "cva", "twMerge"]);
// Imports whose components are the design system's (outtrue's primitives setting).
const PRIMITIVE_SOURCES = [/^@\/components\/ui\//, /^@ui-sdk\/react\//];
// Classes that mark an element for Tailwind's variants and generate no CSS of their own.
const MARKERS = /^(?:group|peer)(?:\/[\w-]+)?$|^dark$/;

// The theme, read from the run's working folder as outtrue reads it. Its imports
// (tailwindcss, the Radix scales) resolve from where the file really is.
const THEME = resolve("src/app/globals.css");
const tailwind = existsSync(THEME)
  ? await __unstable__loadDesignSystem(readFileSync(THEME, "utf8"), {
      base: dirname(realpathSync(THEME)),
    })
  : null;

// outtrue's no-raw-values reports these (a px or rem length, a colour), so they are left to it.
const COLOR =
  /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\(.+\))$/i;
const COLOR_INSIDE =
  /(?<!url\()#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/i;
const LENGTH = /^-?\d*\.?\d+(?:px|rem)$/;
const ARBITRARY_PROPERTY = /^\[([a-z-]+):(.+)\]$/;
const VARIABLE_ALONE = /^var\(--[^()]+\)$/;
// A step of a colour scale, which only src/app/globals.css reads (DESIGN.md, "Colour").
const SCALE_STEP = /--(?:sand|green|amber|red|black|white|broadwater)-a?\d{1,2}\b/;

// Walks a Tailwind token while ignoring quoted strings and backslash escapes inside brackets
// or parentheses, so `before:content-['(']` and `data-[label='a]']:text-sm` keep their real
// delimiters balanced. Calls `onColon` at depth 0 for `:`, and `onPart` for each outer
// `[...]` or `(...)` span.
function scanToken(token, { onColon, onPart }) {
  const stack = [];
  let quote = "";
  let partStart = 0;
  for (let i = 0; i < token.length; i++) {
    const char = token[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (stack.length > 0 && (char === "'" || char === '"')) {
      quote = char;
      continue;
    }
    if (char === "[" || char === "(") {
      if (stack.length === 0) partStart = i;
      stack.push(char === "[" ? "]" : ")");
    } else if (stack.length > 0 && char === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) onPart?.(partStart, i);
    } else if (char === ":" && stack.length === 0) {
      onColon?.(i);
    }
  }
}

// The utility a class applies, after its variants (`hover:`, `data-[state=open]:`) and
// without the important mark.
function utilityOf(token) {
  let start = 0;
  scanToken(token, {
    onColon(i) {
      start = i + 1;
    },
  });
  return token.slice(start).replace(/^!|!$/g, "");
}

// A utility's arbitrary parts: its value in brackets (w-[13px]) or in Tailwind 4's shorthand
// for a custom property (w-(--panel) is w-[var(--panel)], text-(length:--size) with a type
// hint), and its modifier in either (bg-card/[0.37], bg-card/(--alpha)). A part keeps the
// parentheses inside it, as a fallback's (bg-(--panel,var(--card))).
function arbitraryParts(utility) {
  const parts = [];
  scanToken(utility, {
    onPart(start, end) {
      parts.push({
        value: utility.slice(start + 1, end),
        shorthand: utility[start] === "(",
        modifier: utility[start - 1] === "/",
      });
    },
  });
  return parts;
}

// Whether outtrue's no-raw-values reports an arbitrary value: a colour, or a px or rem length
// where `lengths` says it reads one, in a value that reads no custom property.
function outtrueReports(value, lengths) {
  if (value.includes("var(") || value.startsWith("--")) return false;
  return COLOR.test(value) || COLOR_INSIDE.test(value) || (lengths && LENGTH.test(value));
}

function valueKind(value, reportedByOuttrue) {
  if (SCALE_STEP.test(value)) return "scale";
  if (VARIABLE_ALONE.test(value)) return "variable";
  return reportedByOuttrue ? null : "value";
}

// What a class's arbitrary value is, when outtrue's no-raw-values doesn't report it: a colour
// scale step ("scale"), another custom property read in place ("variable"), anything else
// ("value"), or null for none. outtrue reads neither a modifier nor a custom property set in
// place ([--x:#ff0000]).
function arbitraryValue(token) {
  const utility = utilityOf(token);
  const property = ARBITRARY_PROPERTY.exec(utility);
  if (property) {
    const [, name, value] = property;
    return valueKind(value, !name.startsWith("--") && outtrueReports(value, false));
  }
  for (const { value, shorthand, modifier } of arbitraryParts(utility)) {
    if (shorthand) return SCALE_STEP.test(value) ? "scale" : "variable";
    const kind = valueKind(value, !modifier && outtrueReports(value, true));
    if (kind) return kind;
  }
  return null;
}

// The text a string expression always has: a string literal, a template literal with nothing
// filled in, or a + of them. Null for one built at runtime.
function staticText(node) {
  switch (node?.type) {
    case "Literal":
      return typeof node.value === "string" ? node.value : null;
    case "TemplateLiteral":
      return node.expressions.length === 0 ? node.quasis[0].value.cooked : null;
    case "BinaryExpression": {
      if (node.operator !== "+") return null;
      const left = staticText(node.left);
      const right = staticText(node.right);
      return left === null || right === null ? null : left + right;
    }
    default:
      return null;
  }
}

// The class strings a class expression holds, wherever a condition picks between them, as the
// node to report and its text. A const name or a property of a const object (styles.meta)
// stands for its value. An object handed to cva() holds classes in its values; one handed to
// cn(), clsx() or twMerge() names them in its keys.
function classStrings(node, sourceCode, objects = "keys", visiting = new Set()) {
  const each = (child) => classStrings(child, sourceCode, objects, visiting);
  if (!node) return [];
  switch (node.type) {
    case "Literal":
    case "TemplateLiteral":
    case "BinaryExpression": {
      const text = staticText(node);
      return text === null ? [] : [{ node, text }];
    }
    case "JSXExpressionContainer":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return each(node.expression);
    case "ConditionalExpression":
      return [...each(node.consequent), ...each(node.alternate)];
    case "LogicalExpression":
      return [...each(node.left), ...each(node.right)];
    case "ArrayExpression":
      return node.elements.flatMap(each);
    case "ObjectExpression":
      return node.properties.flatMap((property) => {
        if (property.type !== "Property") return [];
        if (objects === "values") return each(property.value);
        const { key } = property;
        return key.type === "Identifier" && !property.computed
          ? [{ node: key, text: key.name }]
          : each(key);
      });
    case "CallExpression": {
      if (!isClassCall(node)) return [];
      const held = node.callee.name === "cva" ? "values" : "keys";
      return node.arguments.flatMap((argument) =>
        classStrings(argument, sourceCode, held, visiting),
      );
    }
    case "Identifier":
    case "MemberExpression": {
      const value = valueOf(sourceCode, node);
      if (!value || visiting.has(value)) return [];
      return classStrings(value, sourceCode, objects, new Set(visiting).add(value));
    }
    default:
      return [];
  }
}

// The expression a const name stands for, or the value a const object literal gives the
// property read (styles.meta, styles["meta"]).
function valueOf(sourceCode, node) {
  if (node.type === "Identifier") return constantInitializer(sourceCode, node);
  if (node.type !== "MemberExpression") return null;
  let object = valueOf(sourceCode, node.object);
  while (object?.type === "TSAsExpression" || object?.type === "TSSatisfiesExpression") {
    object = object.expression;
  }
  const name = node.computed ? staticText(node.property) : node.property.name;
  if (object?.type !== "ObjectExpression" || name === null) return null;
  const property = object.properties.findLast(
    ({ type, computed, key }) =>
      type === "Property" && !computed && (key.name ?? key.value) === name,
  );
  return property?.value ?? null;
}

// Resolves a const binding in lexical scope (module-level or inside a component).
function constantInitializer(sourceCode, node) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const binding = scope.set.get(node.name);
    if (!binding) continue;
    const definition = binding.defs[0];
    if (
      definition?.type === "Variable" &&
      definition.parent.kind === "const" &&
      definition.node.id.type === "Identifier"
    ) {
      return definition.node.init;
    }
    return null;
  }
  return null;
}

function isClassCall(node) {
  return node.callee.type === "Identifier" && CLASS_FUNCTIONS.has(node.callee.name);
}

function isClassName(node) {
  return node.name.type === "JSXIdentifier" && node.name.name === "className";
}

// Visits each class string once: in a className attribute, or as an argument of cn() and the
// like outside one, the string a const or a const object's property holds included.
function eachClassString(context, visit) {
  const seen = new Set();
  const check = (node) => {
    for (const string of classStrings(node, context.sourceCode)) {
      if (seen.has(string.node)) continue;
      seen.add(string.node);
      visit(string.node, string.text.split(/\s+/).filter(Boolean));
    }
  };
  return {
    JSXAttribute(node) {
      if (isClassName(node)) check(node.value);
    },
    CallExpression(node) {
      if (isClassCall(node)) check(node);
    },
  };
}

const noArbitraryValues = {
  meta: { type: "suggestion" },
  create(context) {
    return eachClassString(context, (node, tokens) => {
      for (const token of tokens) {
        const kind = arbitraryValue(token);
        if (!kind) continue;
        context.report({
          node,
          message:
            kind === "scale"
              ? `${token} reads a colour scale's step. Use the Tier 2 token for its role (DESIGN.md, "Colour"), such as text-muted-foreground.`
              : kind === "variable"
                ? `${token} reads a CSS variable in place. Use the theme's class for that token (bg-card for --card, shadow-popover for --shadow-popover), or add the token to @theme in src/app/globals.css.`
                : `${token} sets an arbitrary value. Use a step from the theme, or add a token to src/app/globals.css.`,
        });
      }
    });
  },
};

const noUnknownClasses = {
  meta: { type: "problem" },
  create(context) {
    if (!tailwind) return {};
    return eachClassString(context, (node, tokens) => {
      const candidates = tokens.filter((token) => !MARKERS.test(token));
      const css = tailwind.candidatesToCss(candidates);
      candidates.forEach((token, n) => {
        if (css[n]) return;
        context.report({
          node,
          message: `${token} is not a class Tailwind generates from src/app/globals.css. Use a class the theme defines, or add the token there.`,
        });
      });
    });
  },
};

const noStyleElements = {
  meta: { type: "suggestion" },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || node.name.name !== "style") return;
        context.report({
          node,
          message:
            "A <style> element puts CSS where the class rules don't reach. Use Tailwind classes, or a token in src/app/globals.css.",
        });
      },
    };
  },
};

// A class expression the linter can read: string literals, conditions between them, and
// cn() and the like of those. A template literal is outtrue's no-template-classname's, and
// a className forwarded from the caller's own props is checked where the caller is used.
function isStatic(node) {
  if (!node) return true;
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" || node.value === null || node.value === false;
    case "TemplateLiteral":
      return true;
    case "JSXExpressionContainer":
      return isStatic(node.expression);
    case "Identifier":
      return node.name === "undefined" || node.name === "className";
    case "MemberExpression":
      return (
        !node.computed && node.property.type === "Identifier" && node.property.name === "className"
      );
    case "ConditionalExpression":
      return isStatic(node.consequent) && isStatic(node.alternate);
    case "LogicalExpression":
      return isStatic(node.right);
    case "ArrayExpression":
      return node.elements.every(isStatic);
    case "CallExpression":
      return isClassCall(node) && node.arguments.every(isStatic);
    default:
      return false;
  }
}

function rootName(name) {
  if (name.type === "JSXIdentifier") return name.name;
  if (name.type === "JSXMemberExpression") return rootName(name.object);
  return null;
}

const requireStaticClasses = {
  meta: { type: "suggestion" },
  create(context) {
    const primitives = new Set();
    return {
      ImportDeclaration(node) {
        if (!PRIMITIVE_SOURCES.some((source) => source.test(node.source.value))) return;
        for (const specifier of node.specifiers) primitives.add(specifier.local.name);
      },
      JSXAttribute(node) {
        if (!isClassName(node) || isStatic(node.value)) return;
        const element = rootName(node.parent.name);
        if (!element || !primitives.has(element)) return;
        context.report({
          node,
          message: `className on <${element}> is built at runtime, so the design-system rules can't read it. Write the classes as string literals, pick between literals with a condition, or add a prop or variant to the component.`,
        });
      },
    };
  },
};

// One part of a type style from Tailwind's own scale: a size (with or without a line-height
// after a slash), a line-height modifier added onto a palette role, an arbitrary font size
// or property, a line height, a letter spacing or a weight, an arbitrary one included
// (font-[450], font-(weight:--picked), not a family). oxlint.config.ts turns this on
// for the search palette's files, where a text-palette-<role> class sets all four together
// (DESIGN.md, "Typography").
const TYPE_PART =
  /^(?:text-(?:xs|sm|base|lg|[2-9]?xl)(?:\/.+)?|text-palette-[\w-]+\/.+|text-(?:\[(?:length:|size:|-?\d)|\((?:length|size):).+|\[(?:font(?:-[a-z-]+)?|line-height|letter-spacing):.+|leading-.+|tracking-.+|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[(?:weight:|number:|var\(|\d).+|\((?!family-name:).+))$/;

const paletteTypeRoles = {
  meta: { type: "suggestion" },
  create(context) {
    return eachClassString(context, (node, tokens) => {
      for (const token of tokens) {
        if (!TYPE_PART.test(utilityOf(token))) continue;
        context.report({
          node,
          message: `${token} sets one part of a type style. Use the text-palette-<role> class for this text (DESIGN.md, "Typography"): it sets size, line height, weight and letter spacing together, and a colour, font-heading or tabular-nums may sit beside it.`,
        });
      }
    });
  },
};

const designGaps = {
  meta: { name: "design-gaps" },
  rules: {
    "no-arbitrary-values": noArbitraryValues,
    "no-style-elements": noStyleElements,
    "no-unknown-classes": noUnknownClasses,
    "palette-type-roles": paletteTypeRoles,
    "require-static-classes": requireStaticClasses,
  },
};

export default designGaps;
