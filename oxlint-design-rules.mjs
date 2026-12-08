import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { __unstable__loadDesignSystem } from "@tailwindcss/node";

const CLASS_FUNCTIONS = new Set(["cn", "clsx", "cva", "twMerge"]);
const PRIMITIVE_SOURCES = [/^@\/components\/ui\//, /^@ui-sdk\/react\//];
const MARKERS = /^(?:group|peer)(?:\/[\w-]+)?$|^dark$/;

// The theme, read from the run's working folder as outtrue reads it. Its imports
// (tailwindcss, the Radix scales) resolve from where the file really is.
const THEME = resolve("src/app/globals.css");
const themeCss = existsSync(THEME) ? readFileSync(THEME, "utf8") : null;
const tailwind =
  themeCss === null
    ? null
    : await __unstable__loadDesignSystem(themeCss, { base: dirname(realpathSync(THEME)) });
const OUTLINED_SHADOWS = new Set(
  [...(themeCss ?? "").matchAll(/\.(shadow-[\w-]+):not\(:focus-visible\)/g)].map(
    ([, utility]) => utility,
  ),
);

// outtrue's no-raw-values reports these (a px or rem length, a colour), so they are left to it.
const COLOR =
  /^(?:#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\(.+\))$/i;
const COLOR_INSIDE =
  /(?<!url\()#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])|(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/i;
const LENGTH = /^-?\d*\.?\d+(?:px|rem)$/;
const ARBITRARY_PROPERTY = /^\[([a-z-]+):(.+)\]$/;
const VARIABLE_ALONE = /^var\(--[^()]+\)$/;
const SCALE_STEP = /--(?:sand|green|amber|red|black|white|broadwater)-a?\d{1,2}\b/;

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

function rawUtilityOf(token) {
  let start = 0;
  scanToken(token, {
    onColon(i) {
      start = i + 1;
    },
  });
  return token.slice(start);
}

function utilityOf(token) {
  return rawUtilityOf(token).replace(/^!|!$/g, "");
}

function isImportant(token) {
  const raw = rawUtilityOf(token);
  return raw.startsWith("!") || raw.endsWith("!");
}

function variantsOf(token) {
  const variants = [];
  let start = 0;
  scanToken(token, {
    onColon(i) {
      variants.push(token.slice(start, i));
      start = i + 1;
    },
  });
  return variants;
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

// Each class string, with the conditions it applies under: a test's source text and the
// value it needs (an && or ? needs it truthy, an || falsy, a ?? nullish), and for a cva
// variant the option that picks it. A string with none applies always.
function classStrings(node, sourceCode, objects = "keys", visiting = new Set(), conditions = []) {
  const each = (child, ...more) =>
    classStrings(child, sourceCode, objects, visiting, [...conditions, ...more]);
  const when = (test, value) => `${sourceCode.getText(test)} ${value}`;
  if (!node) return [];
  switch (node.type) {
    case "Literal":
    case "TemplateLiteral":
    case "BinaryExpression": {
      const text = staticText(node);
      return text === null ? [] : [{ node, text, conditions }];
    }
    case "JSXExpressionContainer":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return each(node.expression);
    case "ConditionalExpression":
      return [
        ...each(node.consequent, when(node.test, "truthy")),
        ...each(node.alternate, when(node.test, "falsy")),
      ];
    case "LogicalExpression": {
      const needs = { "&&": "truthy", "||": "falsy", "??": "nullish" }[node.operator];
      return [...each(node.left), ...each(node.right, when(node.left, needs))];
    }
    case "ArrayExpression":
      return node.elements.flatMap((element) => each(element));
    case "ObjectExpression":
      return node.properties.flatMap((property) => {
        if (property.type !== "Property") return [];
        if (objects === "values") return each(property.value, `option ${property.range[0]}`);
        const { key } = property;
        const applies = when(property.value, "truthy");
        return key.type === "Identifier" && !property.computed
          ? [{ node: key, text: key.name, conditions: [...conditions, applies] }]
          : each(key, applies);
      });
    case "CallExpression": {
      if (!isClassCall(node)) return [];
      const held = node.callee.name === "cva" ? "values" : "keys";
      return node.arguments.flatMap((argument) =>
        classStrings(argument, sourceCode, held, visiting, conditions),
      );
    }
    case "Identifier":
    case "MemberExpression": {
      const value = valueOf(sourceCode, node);
      if (!value || visiting.has(value)) return [];
      return classStrings(value, sourceCode, objects, new Set(visiting).add(value), conditions);
    }
    default:
      return [];
  }
}

function classTokens(node, sourceCode) {
  return classStrings(node, sourceCode).map((string) => ({
    ...string,
    tokens: string.text.split(/\s+/).filter(Boolean),
  }));
}

// Each fallback class (overscroll-contain, forced-colors:outline) in a class list, with its
// string's JavaScript conditions and its own Tailwind variants.
function fallbacksIn(strings, isFallback) {
  return strings.flatMap(({ conditions, tokens }) =>
    tokens
      .filter(isFallback)
      .map((token) => ({ conditions, variants: variantsOf(token), important: isImportant(token) })),
  );
}

// A fallback covers a class only where it applies whenever that class does: its conditions
// and its variants are all the class's own, bar the variants the fallback must `add`.
function coveredBy(fallbacks, string, token, add = []) {
  const variants = variantsOf(token);
  return fallbacks.some(
    (fallback) =>
      fallback.conditions.every((condition) => string.conditions.includes(condition)) &&
      fallback.variants.every((variant) => add.includes(variant) || variants.includes(variant)),
  );
}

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
              ? `${token} reads a colour scale's step. Use the Tier 2 token for its role (src/app/globals.css), such as text-muted-foreground.`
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
          message: `${token} sets one part of a type style. Use the text-palette-<role> class for this text (src/app/globals.css): it sets size, line height, weight and letter spacing together, and a colour, font-heading or tabular-nums may sit beside it.`,
        });
      }
    });
  },
};

const FOCUS_VARIANT = /(?:^|-)focus(?:-visible|-within)?$/;

const paletteFocusOutline = {
  meta: { type: "suggestion" },
  create(context) {
    return eachClassString(context, (node, tokens) => {
      for (const token of tokens) {
        if (!/^ring(?:-|$)/.test(utilityOf(token))) continue;
        if (!variantsOf(token).some((variant) => FOCUS_VARIANT.test(variant))) continue;
        context.report({
          node,
          message: `${token} draws keyboard focus as a box shadow, which forced colours remove. Use focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring.`,
        });
      }
    });
  },
};

function objectsIn(sourceCode, node, seen = new Set()) {
  if (!node || seen.has(node)) return [];
  seen.add(node);
  switch (node.type) {
    case "ObjectExpression":
      return [node];
    case "ArrayExpression":
      return node.elements.flatMap((element) => objectsIn(sourceCode, element, seen));
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return objectsIn(sourceCode, node.expression, seen);
    case "Identifier":
    case "MemberExpression":
      return objectsIn(sourceCode, valueOf(sourceCode, node), seen);
    default:
      return [];
  }
}

function typedIn(sourceCode, node) {
  const value = node.type === "Identifier" ? (valueOf(sourceCode, node) ?? node) : node;
  if (value.type === "Literal" && typeof value.value === "number") return value.value !== 0;
  return staticText(value) !== null;
}

const TIMING = new Set(["duration", "delay", "endDelay", "easing"]);

const paletteMotionTokens = {
  meta: { type: "suggestion" },
  create(context) {
    const { sourceCode } = context;
    const report = (node, timing) =>
      context.report({
        node,
        message: `animate() types in its ${timing}. Read it from a motion token (a --duration-*, --ease-* or --search-takeover-* token) as readTakeoverMotion in src/app/prototypes/search-palette/palette.tsx does.`,
      });
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression" || callee.computed) return;
        if (callee.property.name !== "animate") return;
        const [keyframes, options] = node.arguments;
        // A number in place of the options is the duration.
        if (options?.type === "Literal" && typedIn(sourceCode, options)) {
          report(options, "duration");
        }
        const objects = [...objectsIn(sourceCode, keyframes), ...objectsIn(sourceCode, options)];
        for (const object of objects) {
          for (const property of object.properties) {
            if (property.type !== "Property" || property.computed) continue;
            const timing = property.key.name ?? property.key.value;
            if (TIMING.has(timing) && typedIn(sourceCode, property.value)) report(property, timing);
          }
        }
      },
    };
  },
};

function jsxName(name) {
  return name.type === "JSXIdentifier" ? name.name : null;
}

function attributeOf(opening, name) {
  return opening.attributes.find((one) => one.type === "JSXAttribute" && one.name.name === name);
}

function literalAttribute(opening, name) {
  const value = attributeOf(opening, name)?.value;
  return staticText(value?.type === "JSXExpressionContainer" ? value.expression : value);
}

function* enclosingElements(opening) {
  for (let up = opening.parent.parent; up; up = up.parent) {
    if (up.type === "JSXElement") yield up.openingElement;
  }
}

function enclosingElement(opening, test) {
  for (const outer of enclosingElements(opening)) {
    const name = jsxName(outer.name);
    if (name && test(name)) return name;
  }
  return null;
}

// The elements a player presses or types into, and the src/components/ui/ parts and Next's
// Link that render them.
const CONTROLS = new Set([
  "a",
  "button",
  "input",
  "select",
  "textarea",
  "Button",
  "ButtonBase",
  "Combobox",
  "ComboboxChip",
  "ComboboxChipsInput",
  "ComboboxInput",
  "ComboboxItem",
  "ComboboxTrigger",
  "Command",
  "CommandField",
  "CommandInput",
  "CommandItem",
  "CommandRow",
  "DialogClose",
  "DialogTrigger",
  "DrawerClose",
  "DrawerTrigger",
  "Input",
  "InputGroupButton",
  "InputGroupInput",
  "InputGroupTextarea",
  "Link",
  "PopoverTrigger",
  "Textarea",
  "TooltipTrigger",
]);

const tooltipTextOnly = {
  meta: { type: "problem" },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = jsxName(node.name);
        if (!CONTROLS.has(name)) return;
        if (!enclosingElement(node, (outer) => outer === "TooltipContent")) return;
        context.report({
          node,
          message: `<${name}> inside <TooltipContent>: a tooltip is a short label with no controls (src/components/INDEX.md). Use a Popover when the player presses something in the panel.`,
        });
      },
    };
  },
};

const LIST_ROOT = /^(Combobox|Command)/;
const LIST_PARTS = new Set(["Item", "Empty"]);

const listParts = {
  meta: { type: "problem" },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = jsxName(node.name);
        if (!LIST_PARTS.has(name)) return;
        const list = enclosingElement(node, (outer) => LIST_ROOT.test(outer));
        if (!list) return;
        context.report({
          node,
          message: `<${name}> inside <${list}>: use ${LIST_ROOT.exec(list)[1]}${name}, the list's own part (src/components/INDEX.md).`,
        });
      },
    };
  },
};

// A card picture's box takes the theme's shape, Scryfall's 488 × 680 pictures. A real
// card's 63 × 88 mm would crop a sliver off each (src/app/globals.css).
const CARD_RATIOS = [
  [488, 680],
  [63, 88],
].flatMap((ratio) => [ratio, [...ratio].reverse()]);
const CARD_RATIO_TEXT = /\b(?:488\s*\/\s*680|680\s*\/\s*488|63\s*\/\s*88|88\s*\/\s*63)\b/;
const CARD_SHAPE_MESSAGE =
  "Give a card picture's box the theme's shape: the aspect-card class, or aspect-ratio: var(--card-aspect-ratio) in CSS (src/components/INDEX.md, \"AspectRatio\"), not a ratio typed in.";

const cardShape = {
  meta: { type: "suggestion" },
  create(context) {
    const report = (node) => context.report({ node, message: CARD_SHAPE_MESSAGE });
    const isNumber = (node, value) => node.type === "Literal" && node.value === value;
    return {
      BinaryExpression(node) {
        if (node.operator !== "/") return;
        const { left, right } = node;
        if (CARD_RATIOS.some(([w, h]) => isNumber(left, w) && isNumber(right, h))) report(node);
      },
      Literal(node) {
        if (typeof node.value === "string" && CARD_RATIO_TEXT.test(node.value)) report(node);
      },
      TemplateElement(node) {
        if (CARD_RATIO_TEXT.test(node.value.raw)) report(node);
      },
    };
  },
};

function insideClassList(node) {
  for (let up = node.parent; up; up = up.parent) {
    if (up.type === "JSXAttribute" && isClassName(up)) return true;
    if (up.type === "CallExpression" && isClassCall(up)) return true;
  }
  return false;
}

function eachOutermostClassList(check) {
  return {
    JSXAttribute(node) {
      if (isClassName(node)) check(node.value);
    },
    CallExpression(node) {
      if (isClassCall(node) && !insideClassList(node)) check(node);
    },
  };
}

// Tailwind 4's outline utilities that draw one: a style (outline-solid) or a width above zero
// (outline, outline-2, outline-[1px]). outline-none and outline-hidden turn it off, and an
// offset or a colour alone draws none.
function drawsOutline(utility) {
  const width = /^outline-(?:(\d*\.?\d+)|\[(\d*\.?\d+)[a-z]*\])$/.exec(utility);
  if (width) return Number(width[1] ?? width[2]) > 0;
  return /^outline(?:-(?:solid|dashed|dotted|double|\[length:[^\]]+\]|\(length:[^)]+\)))?$/.test(
    utility,
  );
}

const isForcedOutline = (token) =>
  variantsOf(token).includes("forced-colors") && drawsOutline(utilityOf(token));

// Forced colours remove box shadows, so src/app/globals.css outlines the bare shadow-*
// utilities that draw an edge or a selection. Behind a variant (hover:shadow-card-hover) the
// class is another one, which that outline misses, so its class list (a className, or cn()
// and the like outside one) carries a forced-colors:outline of its own, under no condition
// or variant the shadow lacks.
const forcedColorsShadows = {
  meta: { type: "suggestion" },
  create(context) {
    const reported = new Set();
    return eachOutermostClassList((node) => {
      const strings = classTokens(node, context.sourceCode);
      const outlines = fallbacksIn(strings, isForcedOutline);
      for (const string of strings) {
        const token = string.tokens.find(
          (one) =>
            variantsOf(one).length > 0 &&
            OUTLINED_SHADOWS.has(utilityOf(one)) &&
            !coveredBy(outlines, string, one, ["forced-colors"]),
        );
        if (!token || reported.has(string.node)) continue;
        reported.add(string.node);
        context.report({
          node: string.node,
          message: `${token} draws a shadow behind a variant, which the forced-colours outline in src/app/globals.css misses. Add forced-colors:outline to the same class list, with no condition or variant the shadow lacks.`,
        });
      }
    });
  },
};

const WIDGET_ROLES = new Set([
  "listbox",
  "menu",
  "dialog",
  "tablist",
  "separator",
  "switch",
  "slider",
  "radiogroup",
  "toolbar",
  "tree",
]);

const noHandRolledWidgets = {
  meta: { type: "problem" },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = jsxName(node.name);
        if (!name || !/^[a-z]/.test(name)) return;
        const role = literalAttribute(node, "role");
        if (!WIDGET_ROLES.has(role)) return;
        context.report({
          node,
          message: `<${name} role="${role}"> builds a widget by hand, short of the keyboard, focus and ARIA a primitive brings. Use one from src/components/ui/ (src/components/INDEX.md), or ui-sdk's @ui-sdk/react/<name>.`,
        });
      },
    };
  },
};

const SOLID_CARD_BORDER = /^border(?:-(?:border|border-default|border-strong))?$/;
const CARD_PADDING = /^p(?:[xytrblse])?-/;
const NON_SOLID_BORDER = /^border-(?:dashed|dotted|none)$/;
const VERTICAL_SCROLL_UTILITY = /^overflow(?:-y)?-(?:auto|scroll)$/;
const OVERSCROLL_CONTAIN = /^overscroll(?:-y)?-(?:contain|none)$/;

function unconditionalClassStrings(node) {
  if (!node) return [];
  if (node.type === "JSXExpressionContainer") return unconditionalClassStrings(node.expression);
  if (node.type === "Literal" && typeof node.value === "string") {
    return [{ node, text: node.value }];
  }
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return [{ node, text: node.quasis[0].value.cooked ?? "" }];
  }
  if (node.type === "CallExpression" && isClassCall(node)) {
    return node.arguments.flatMap((arg) => unconditionalClassStrings(arg));
  }
  return [];
}

const cardUsesShadowNotBorder = {
  meta: { type: "suggestion" },
  create(context) {
    const reported = new Set();
    return eachOutermostClassList((node) => {
      const strings = unconditionalClassStrings(node).map((string) => ({
        node: string.node,
        bare: string.text
          .split(/\s+/)
          .filter((token) => token && variantsOf(token).length === 0)
          .map(utilityOf),
      }));
      const allBare = strings.flatMap((s) => s.bare);
      if (!allBare.includes("bg-card")) return;
      if (!allBare.some((u) => CARD_PADDING.test(u))) return;
      if (allBare.some((u) => NON_SOLID_BORDER.test(u))) return;
      if (allBare.some((u) => /^shadow-(?!none$)/.test(u))) return;
      const hit = strings.find((s) => s.bare.some((u) => SOLID_CARD_BORDER.test(u)));
      if (!hit || reported.has(hit.node)) return;
      reported.add(hit.node);
      context.report({
        node: hit.node,
        message:
          "A raised card (bg-card) uses shadow-card for its edge instead of a solid border. Use shadow-card without border-border, or bg-surface-sunken for a recessed panel.",
      });
    });
  },
};

const overflowNeedsOverscrollContain = {
  meta: { type: "suggestion" },
  create(context) {
    const reported = new Set();
    return eachOutermostClassList((node) => {
      const strings = classTokens(node, context.sourceCode);
      const contained = fallbacksIn(strings, (token) => OVERSCROLL_CONTAIN.test(utilityOf(token)));
      for (const string of strings) {
        const scrollToken = string.tokens.find(
          (token) =>
            VERTICAL_SCROLL_UTILITY.test(utilityOf(token)) && !coveredBy(contained, string, token),
        );
        if (!scrollToken || reported.has(string.node)) continue;
        reported.add(string.node);
        context.report({
          node: string.node,
          message: `${scrollToken} scrolls without overscroll-contain, so wheel and touch scroll can chain behind it. Add overscroll-contain to the same class list, with no condition or variant the scroll lacks.`,
        });
      }
    });
  },
};

const NON_TEXT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "image",
  "range",
  "color",
  "hidden",
]);
const TEXT_FIELDS = new Set(["Input", "InputGroupInput"]);

const inputTextOnly = {
  meta: { type: "problem" },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const name = jsxName(node.name);
        if (!TEXT_FIELDS.has(name)) return;
        const type = literalAttribute(node, "type");
        if (!NON_TEXT_TYPES.has(type)) return;
        context.report({
          node,
          message: `<${name} type="${type}"> turns a text field into another control. Use that control's own primitive from src/components/INDEX.md, such as Button to press or Combobox to pick a value, or add it with npx shadcn add, such as npx shadcn add checkbox or radio-group.`,
        });
      },
    };
  },
};

const CARD_PICTURE_SOURCE = /cards\.scryfall\.io|image_uris|imageUris/;
const CARD_PICTURE_PV = new Set(["card-frame", "visual-tile-art"]);

function isCardPicture(img, strings, sourceCode) {
  if (strings.some(({ tokens }) => tokens.some((token) => utilityOf(token) === "aspect-card"))) {
    return true;
  }
  if (literalAttribute(img, "data-proto") === "card-art") return true;
  const source = attributeOf(img, "src")?.value;
  if (source && CARD_PICTURE_SOURCE.test(sourceCode.getText(source))) return true;
  for (const outer of enclosingElements(img)) {
    if (
      literalAttribute(outer, "data-takeover") === "card-picture" ||
      CARD_PICTURE_PV.has(literalAttribute(outer, "data-pv"))
    ) {
      return true;
    }
  }
  return false;
}

function altersPicture(utility) {
  return /^(?:object-cover|rounded(?:-.+)?|blur(?:-.+)?)$/.test(utility) && !/-none$/.test(utility);
}

const unalteredCardImage = {
  meta: { type: "problem" },
  create(context) {
    const { sourceCode } = context;
    return {
      JSXOpeningElement(node) {
        if (jsxName(node.name) !== "img") return;
        const strings = classTokens(attributeOf(node, "className")?.value, sourceCode);
        if (!isCardPicture(node, strings, sourceCode)) return;
        for (const string of strings) {
          for (const token of string.tokens.filter((one) => altersPicture(utilityOf(one)))) {
            context.report({
              node: string.node,
              message: `${token} on a card picture: Scryfall's images are never cropped, rounded or blurred; keep object-contain and square corners so the artist and copyright line stay intact (DESIGN.md, docs/agents/data-sources.md).`,
            });
          }
        }
      },
    };
  },
};

const MOVING = /^animate-(?:pulse|bounce|spin|ping)$/;
const isStill = (token) =>
  utilityOf(token) === "animate-none" && variantsOf(token).includes("motion-reduce");

// A variant puts an animation later in Tailwind's CSS (md:, dark:) or gives it a stronger
// selector (hover:), and ! makes it important, so the motion-reduce:animate-none that stops
// it carries those variants and importance too.
function stoppedBy(stills, string, token) {
  const variants = variantsOf(token);
  const important = isImportant(token);
  const matching = stills.filter(
    (still) =>
      (!important || still.important) &&
      variants.every((variant) => still.variants.includes(variant)),
  );
  return coveredBy(matching, string, token, ["motion-reduce"]);
}

const reducedMotionAnimation = {
  meta: { type: "suggestion" },
  create(context) {
    const reported = new Set();
    return eachOutermostClassList((node) => {
      const strings = classTokens(node, context.sourceCode);
      const stills = fallbacksIn(strings, isStill);
      for (const string of strings) {
        const token = string.tokens.find(
          (one) =>
            MOVING.test(utilityOf(one)) &&
            !variantsOf(one).includes("motion-safe") &&
            !stoppedBy(stills, string, one),
        );
        if (!token || reported.has(string.node)) continue;
        reported.add(string.node);
        context.report({
          node: string.node,
          message: `${token} keeps moving when the player asks for reduced motion. Write motion-safe:${utilityOf(token)}, or add motion-reduce:animate-none to the same class list, with the animation's variants and no condition it lacks.`,
        });
      }
    });
  },
};

const SURFACE_MESSAGES = {
  "bg-card":
    "bg-card on a bg-muted area: raised cards sit on bg-surface-sunken, never bg-muted, which turns lighter than bg-card in dark mode (DESIGN.md).",
  "bg-muted":
    "bg-muted inside a raised bg-card turns lighter than bg-card in dark mode. Use bg-surface-sunken for a recessed area (DESIGN.md).",
};

const OPAQUE_SURFACES = new Set([
  "bg-background",
  "bg-card",
  "bg-popover",
  "bg-secondary",
  "bg-muted",
  "bg-surface-sunken",
  "bg-accent",
  "bg-primary",
  "bg-destructive",
  "bg-destructive-subtle",
  "bg-danger-solid",
  "bg-success",
  "bg-success-subtle",
  "bg-warning",
  "bg-warning-subtle",
  "bg-out-of-stock-bg",
]);

const noCardOnMuted = {
  meta: { type: "problem" },
  create(context) {
    const unconditionalSurface = (opening) => {
      const always = classTokens(attributeOf(opening, "className")?.value, context.sourceCode)
        .filter(({ conditions }) => conditions.length === 0)
        .flatMap(({ tokens }) => tokens.filter((token) => variantsOf(token).length === 0))
        .map(utilityOf);
      return always.findLast((surface) => OPAQUE_SURFACES.has(surface));
    };
    return {
      JSXOpeningElement(node) {
        const surface = unconditionalSurface(node);
        if (!surface || !(surface in SURFACE_MESSAGES)) return;
        for (const outer of enclosingElements(node)) {
          const under = unconditionalSurface(outer);
          if (!under) continue;
          if (under in SURFACE_MESSAGES && under !== surface) {
            context.report({ node, message: SURFACE_MESSAGES[surface] });
          }
          return;
        }
      },
    };
  },
};

const designGaps = {
  meta: { name: "design-gaps" },
  rules: {
    "card-shape": cardShape,
    "card-uses-shadow-not-border": cardUsesShadowNotBorder,
    "forced-colors-shadows": forcedColorsShadows,
    "input-text-only": inputTextOnly,
    "list-parts": listParts,
    "no-arbitrary-values": noArbitraryValues,
    "no-card-on-muted": noCardOnMuted,
    "no-hand-rolled-widgets": noHandRolledWidgets,
    "no-style-elements": noStyleElements,
    "no-unknown-classes": noUnknownClasses,
    "overflow-needs-overscroll-contain": overflowNeedsOverscrollContain,
    "palette-focus-outline": paletteFocusOutline,
    "palette-motion-tokens": paletteMotionTokens,
    "palette-type-roles": paletteTypeRoles,
    "reduced-motion-animation": reducedMotionAnimation,
    "require-static-classes": requireStaticClasses,
    "tooltip-text-only": tooltipTextOnly,
    "unaltered-card-image": unalteredCardImage,
  },
};

export default designGaps;
