// Design-system rules outtrue lacks (decision 130), switched on in oxlint.config.ts as the
// `design-gaps` Oxlint JS plugin. Each closes a gap @shadcn/lint covered before outtrue took
// its place: an arbitrary value outtrue's no-raw-values lets through, a class Tailwind can't
// generate, a <style> element, and a className on a design-system component the linter can't
// read.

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
const ARBITRARY = /^-?[a-z][a-z\d-]*-\[(.+)\](?:\/.+)?$/;
const ARBITRARY_PROPERTY = /^\[[a-z-]+:(.+)\]$/;

// The utility a class applies, after its variants (`hover:`, `data-[state=open]:`) and
// without the important mark.
function utilityOf(token) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const char = token[i];
    if (char === "[" || char === "(") depth++;
    else if (char === "]" || char === ")") depth--;
    else if (char === ":" && depth === 0) start = i + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}

// The arbitrary value in a class that outtrue's no-raw-values doesn't report, if any.
function arbitraryValue(token) {
  const utility = utilityOf(token);
  const property = ARBITRARY_PROPERTY.exec(utility)?.[1];
  const value = property ?? ARBITRARY.exec(utility)?.[1];
  if (value === undefined) return null;
  const varFree = !value.includes("var(") && !value.startsWith("--");
  if (varFree && (COLOR.test(value) || COLOR_INSIDE.test(value))) return null;
  if (varFree && !property && LENGTH.test(value)) return null;
  return utility;
}

// The string literals a class expression holds, wherever a condition picks between them.
function classStrings(node) {
  if (!node) return [];
  switch (node.type) {
    case "Literal":
      return typeof node.value === "string" ? [node] : [];
    case "JSXExpressionContainer":
      return classStrings(node.expression);
    case "ConditionalExpression":
      return [...classStrings(node.consequent), ...classStrings(node.alternate)];
    case "LogicalExpression":
      return [...classStrings(node.left), ...classStrings(node.right)];
    case "ArrayExpression":
      return node.elements.flatMap(classStrings);
    case "ObjectExpression":
      return node.properties.flatMap((property) =>
        property.type === "Property" ? classStrings(property.value) : [],
      );
    case "CallExpression":
      return isClassCall(node) ? node.arguments.flatMap(classStrings) : [];
    default:
      return [];
  }
}

function isClassCall(node) {
  return node.callee.type === "Identifier" && CLASS_FUNCTIONS.has(node.callee.name);
}

function isClassName(node) {
  return node.name.type === "JSXIdentifier" && node.name.name === "className";
}

// Visits each string literal of class names once: in a className attribute, or as an
// argument of cn() and the like outside one.
function eachClassString(visit) {
  const seen = new Set();
  const check = (node) => {
    for (const literal of classStrings(node)) {
      if (seen.has(literal)) continue;
      seen.add(literal);
      visit(literal, literal.value.split(/\s+/).filter(Boolean));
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
    return eachClassString((node, tokens) => {
      for (const token of tokens) {
        const utility = arbitraryValue(token);
        if (!utility) continue;
        context.report({
          node,
          message: `${token} sets an arbitrary value. Use a step from the theme, or add a token to src/app/globals.css.`,
        });
      }
    });
  },
};

const noUnknownClasses = {
  meta: { type: "problem" },
  create(context) {
    if (!tailwind) return {};
    return eachClassString((node, tokens) => {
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

const designGaps = {
  meta: { name: "design-gaps" },
  rules: {
    "no-arbitrary-values": noArbitraryValues,
    "no-style-elements": noStyleElements,
    "no-unknown-classes": noUnknownClasses,
    "require-static-classes": requireStaticClasses,
  },
};

export default designGaps;
