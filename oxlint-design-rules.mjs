import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { __unstable__loadDesignSystem } from "@tailwindcss/node";

// The design rules outtrue lacks: what DESIGN.md asks of the site's pages, and Scryfall's
// terms for its card pictures.

const CLASS_FUNCTIONS = new Set(["cn", "clsx", "cva", "twMerge"]);
const MARKERS = /^(?:group|peer)(?:\/[\w-]+)?$|^dark$/;

// The theme, read from the run's working folder as outtrue reads it. Its imports
// (tailwindcss, the Radix scales) resolve from where the file really is.
const THEME = resolve("src/app/globals.css");
const tailwind = existsSync(THEME)
  ? await __unstable__loadDesignSystem(readFileSync(THEME, "utf8"), {
      base: dirname(realpathSync(THEME)),
    })
  : null;

// A class's utility, past its variants (hover:, data-[label='a:b']:) and its ! mark.
function utilityOf(token) {
  const closing = [];
  let quote = "";
  let start = 0;
  for (let i = 0; i < token.length; i++) {
    const char = token[i];
    if (char === "\\") i++;
    else if (quote) quote = char === quote ? "" : quote;
    else if (closing.length > 0 && (char === "'" || char === '"')) quote = char;
    else if (char === "[" || char === "(") closing.push(char === "[" ? "]" : ")");
    else if (char === closing.at(-1)) closing.pop();
    else if (char === ":" && closing.length === 0) start = i + 1;
  }
  return token.slice(start).replace(/^!|!$/g, "");
}

function staticText(node) {
  if (node?.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node?.type === "TemplateLiteral")
    return node.expressions.length === 0 ? node.quasis[0].value.cooked : null;
  if (node?.type !== "BinaryExpression" || node.operator !== "+") return null;
  const [left, right] = [staticText(node.left), staticText(node.right)];
  return left === null || right === null ? null : left + right;
}

// What a const, or a property of a const object, holds where the file shows it.
function valueOf(sourceCode, node) {
  if (node.type === "Identifier") {
    for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
      const definition = scope.set.get(node.name)?.defs[0];
      if (!scope.set.has(node.name)) continue;
      const isConst =
        definition?.type === "Variable" &&
        definition.parent.kind === "const" &&
        definition.node.id.type === "Identifier";
      return isConst ? definition.node.init : null;
    }
    return null;
  }
  if (node.type !== "MemberExpression") return null;
  let object = valueOf(sourceCode, node.object);
  while (object?.type === "TSAsExpression" || object?.type === "TSSatisfiesExpression")
    object = object.expression;
  const name = node.computed ? staticText(node.property) : node.property.name;
  if (object?.type !== "ObjectExpression" || name === null) return null;
  const property = object.properties.findLast(
    ({ type, computed, key }) =>
      type === "Property" && !computed && (key.name ?? key.value) === name,
  );
  return property?.value ?? null;
}

const isClassCall = (node) =>
  node.callee.type === "Identifier" && CLASS_FUNCTIONS.has(node.callee.name);
const isClassName = (node) => node.name.type === "JSXIdentifier" && node.name.name === "className";
const tokensOf = (text) => text.split(/\s+/).filter(Boolean);

// Each class string a class list can give, followed through conditions, arrays, cn()'s
// object keys, cva()'s variant values and the consts that hold them.
function classStrings(node, sourceCode, objects = "keys", seen = new Set()) {
  const each = (child, held = objects) => classStrings(child, sourceCode, held, seen);
  switch (node?.type) {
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
      return node.elements.flatMap((element) => each(element));
    case "ObjectExpression":
      return node.properties.flatMap((property) => {
        if (property.type !== "Property") return [];
        if (objects === "values") return each(property.value);
        const { key } = property;
        return key.type === "Identifier" && !property.computed
          ? [{ node: key, text: key.name }]
          : each(key);
      });
    case "CallExpression":
      if (!isClassCall(node)) return [];
      return node.arguments.flatMap((one) =>
        each(one, node.callee.name === "cva" ? "values" : "keys"),
      );
    case "Identifier":
    case "MemberExpression": {
      const value = valueOf(sourceCode, node);
      if (!value || seen.has(value)) return [];
      return classStrings(value, sourceCode, objects, new Set(seen).add(value));
    }
    default:
      return [];
  }
}

// A rule over every class string in a className or a cn()-like call, each string once
// however many lists name it: check returns the messages for its classes.
const onClasses = (check) => ({
  meta: { type: "problem" },
  create(context) {
    const seen = new Set();
    const visit = (list) => {
      for (const { node, text } of classStrings(list, context.sourceCode)) {
        if (seen.has(node)) continue;
        seen.add(node);
        for (const message of check(tokensOf(text))) context.report({ node, message });
      }
    };
    return {
      JSXAttribute(node) {
        if (isClassName(node)) visit(node.value);
      },
      CallExpression(node) {
        if (isClassCall(node)) visit(node);
      },
    };
  },
});

const jsxName = (name) => (name.type === "JSXIdentifier" ? name.name : null);
const attributeOf = (opening, name) =>
  opening.attributes.find((one) => one.type === "JSXAttribute" && one.name.name === name);

function literalAttribute(opening, name) {
  const value = attributeOf(opening, name)?.value;
  return staticText(value?.type === "JSXExpressionContainer" ? value.expression : value);
}

function* enclosingElements(opening) {
  for (let up = opening.parent.parent; up; up = up.parent)
    if (up.type === "JSXElement") yield up.openingElement;
}

// A rule over every JSX element: check returns the message to report on it, if any.
const onElement = (check) => ({
  meta: { type: "problem" },
  create: (context) => ({
    JSXOpeningElement(node) {
      const message = check(node, jsxName(node.name), context.sourceCode);
      if (message) context.report({ node, message });
    },
  }),
});

const noUnknownClasses = onClasses((tokens) => {
  if (!tailwind) return [];
  const candidates = tokens.filter((token) => !MARKERS.test(token));
  const css = tailwind.candidatesToCss(candidates);
  return candidates
    .filter((_, n) => !css[n])
    .map(
      (token) =>
        `${token} is not a class Tailwind generates from src/app/globals.css. Use a class the theme defines, or add the token there.`,
    );
});

const noStyleElements = onElement(
  (_, name) =>
    name === "style" &&
    "A <style> element puts CSS where the class rules don't reach. Use Tailwind classes, or a token in src/app/globals.css.",
);

const TYPE_PART =
  /^(?:text-(?:xs|sm|base|lg|[2-9]?xl)(?:\/.+)?|text-palette-[\w-]+\/.+|text-(?:\[(?:length:|size:|-?\d)|\((?:length|size):).+|\[(?:font(?:-[a-z-]+)?|line-height|letter-spacing):.+|leading-.+|tracking-.+|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[(?:weight:|number:|var\(|\d).+|\((?!family-name:).+))$/;

const paletteTypeRoles = onClasses((tokens) =>
  tokens
    .filter((token) => TYPE_PART.test(utilityOf(token)))
    .map(
      (token) =>
        `${token} sets one part of a type style. Use the text-palette-<role> class for this text (src/app/globals.css): it sets size, line height, weight and letter spacing together, and a colour, font-heading or tabular-nums may sit beside it.`,
    ),
);

// The elements a player presses or types into, and the src/components/ui/ parts and Next's
// Link that render them.
const CONTROLS = new Set([
  ...["a", "button", "input", "select", "textarea", "Link", "Input", "Textarea"],
  ...["Button", "ButtonBase", "Command", "CommandField", "CommandInput", "CommandItem"],
  ...["CommandRow", "DialogClose", "DialogTrigger", "InputGroupButton", "InputGroupInput"],
  ...["InputGroupTextarea", "PopoverTrigger", "TooltipTrigger"],
]);

const tooltipTextOnly = onElement(
  (node, name) =>
    CONTROLS.has(name) &&
    [...enclosingElements(node)].some((outer) => jsxName(outer.name) === "TooltipContent") &&
    `<${name}> inside <TooltipContent>: a tooltip is a short label with no controls (src/components/INDEX.md). Use a Popover when the player presses something in the panel.`,
);

const WIDGET_ROLES = new Set(
  "listbox menu dialog tablist separator switch slider radiogroup toolbar tree".split(" "),
);

const noHandRolledWidgets = onElement((node, name) => {
  const role = literalAttribute(node, "role");
  return (
    /^[a-z]/.test(name ?? "") &&
    WIDGET_ROLES.has(role) &&
    `<${name} role="${role}"> builds a widget by hand, short of the keyboard, focus and ARIA a primitive brings. Use one from src/components/ui/ (src/components/INDEX.md), or ui-sdk's @ui-sdk/react/<name>.`
  );
});

const NON_TEXT_TYPES = new Set(
  "checkbox radio button submit reset image range color hidden".split(" "),
);
const TEXT_FIELDS = new Set(["Input", "InputGroupInput"]);

const inputTextOnly = onElement((node, name) => {
  const type = literalAttribute(node, "type");
  return (
    TEXT_FIELDS.has(name) &&
    NON_TEXT_TYPES.has(type) &&
    `<${name} type="${type}"> turns a text field into another control. Use that control's own primitive from src/components/INDEX.md, such as Button to press, or add it with npx shadcn add, such as npx shadcn add checkbox or radio-group.`
  );
});

// Scryfall's terms: its card pictures are shown whole, never cropped, rounded or blurred.
const CARD_PICTURE_SOURCE = /cards\.scryfall\.io|image_uris|imageUris/;
const CARD_PICTURE_PV = new Set(["card-frame", "visual-tile-art"]);
const ALTERS_PICTURE = /^(?:object-cover|rounded(?:-.+)?|blur(?:-.+)?)$/;

function isCardPicture(img, tokens, sourceCode) {
  if (tokens.some((token) => utilityOf(token) === "aspect-card")) return true;
  if (literalAttribute(img, "data-proto") === "card-art") return true;
  const source = attributeOf(img, "src")?.value;
  if (source && CARD_PICTURE_SOURCE.test(sourceCode.getText(source))) return true;
  return [...enclosingElements(img)].some(
    (outer) =>
      literalAttribute(outer, "data-takeover") === "card-picture" ||
      CARD_PICTURE_PV.has(literalAttribute(outer, "data-pv")),
  );
}

const unalteredCardImage = {
  meta: { type: "problem" },
  create(context) {
    const { sourceCode } = context;
    return {
      JSXOpeningElement(node) {
        if (jsxName(node.name) !== "img") return;
        const strings = classStrings(attributeOf(node, "className")?.value, sourceCode);
        if (!isCardPicture(node, tokensOf(strings.map(({ text }) => text).join(" ")), sourceCode))
          return;
        for (const string of strings)
          for (const token of tokensOf(string.text)) {
            const utility = utilityOf(token);
            if (!ALTERS_PICTURE.test(utility) || utility.endsWith("-none")) continue;
            context.report({
              node: string.node,
              message: `${token} on a card picture: Scryfall's images are never cropped, rounded or blurred; keep object-contain and square corners so the artist and copyright line stay intact (DESIGN.md, docs/agents/data-sources.md).`,
            });
          }
      },
    };
  },
};

const designGaps = {
  meta: { name: "design-gaps" },
  rules: {
    "input-text-only": inputTextOnly,
    "no-hand-rolled-widgets": noHandRolledWidgets,
    "no-style-elements": noStyleElements,
    "no-unknown-classes": noUnknownClasses,
    "palette-type-roles": paletteTypeRoles,
    "tooltip-text-only": tooltipTextOnly,
    "unaltered-card-image": unalteredCardImage,
  },
};

export default designGaps;
