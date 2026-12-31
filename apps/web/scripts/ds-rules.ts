import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context, ESTree, Plugin } from "@oxlint/plugins";
import type { ComponentMeta } from "../components/ui/component-meta.ts";
import {
  CLASS_COLOR,
  colorAdvice,
  controls,
  folder,
  metas,
  ONLY_COLOR,
  unknownTokens,
  web,
} from "./ds-system.ts";

// Oxlint rules for what @shadcn/lint can't know. They read DESIGN.md and each .meta.ts file.

const root = fileURLToPath(web);
const byName = new Map(metas.map(({ meta }) => [meta.component, meta]));

const isHidden = (node: ESTree.JSXOpeningElement) =>
  node.attributes.some(
    (entry) =>
      entry.type === "JSXAttribute" &&
      entry.name.name === "type" &&
      entry.value?.type === "Literal" &&
      entry.value.value === "hidden",
  );

const useComponent = {
  create(context: Context) {
    return {
      JSXOpeningElement(node: ESTree.JSXOpeningElement) {
        if (node.name.type !== "JSXIdentifier") return;
        const element = node.name.name;
        const meta = metas.find((entry) => entry.meta.replaces.includes(element))?.meta;
        if (!meta) {
          if (!controls.includes(element) || isHidden(node)) return;
          context.report({
            node,
            message: `Pages can't use a plain <${element}>. Use a component from ${folder}. If none fits, add one there with its .meta.ts and a kitchen sink example.`,
          });
          return;
        }
        context.report({
          node,
          message: `Use <${meta.component}> instead of <${element}>. For example: ${meta.example}`,
        });
      },
    };
  },
};

// The text of a label, or undefined when some of it is only known at run time.
function labelOf(children: ESTree.JSXChild[]) {
  let text = "";
  for (const child of children) {
    if (child.type === "JSXText") text += child.value;
    else if (
      child.type === "JSXExpressionContainer" &&
      child.expression.type === "Literal" &&
      typeof child.expression.value === "string"
    )
      text += child.expression.value;
    else return undefined;
  }
  return text.replace(/\s+/g, " ").trim();
}

function uses(node: ESTree.JSXOpeningElement, limit: NonNullable<LimitOf["maxPerView"]>) {
  if (node.attributes.some(({ type }) => type === "JSXSpreadAttribute")) return false;
  const attribute = node.attributes.find(
    (entry) => entry.type === "JSXAttribute" && entry.name.name === limit.prop,
  );
  if (attribute?.type !== "JSXAttribute") return limit.isDefault === true;
  const value =
    attribute.value?.type === "JSXExpressionContainer"
      ? attribute.value.expression
      : attribute.value;
  return value?.type === "Literal" && value.value === limit.value;
}
type LimitOf = NonNullable<ComponentMeta["limits"]>;

const limits = {
  create(context: Context) {
    const ours = new Map<string, ComponentMeta>();
    const seen = new Map<string, number>();
    return {
      ImportDeclaration({ source, specifiers }: ESTree.ImportDeclaration) {
        const path = source.value.startsWith("@/")
          ? source.value.slice(2)
          : relative(root, resolve(dirname(context.filename), source.value));
        if (!/^(?:@\/|\.)/.test(source.value) || dirname(path) !== folder) return;
        for (const specifier of specifiers) {
          if (specifier.type !== "ImportSpecifier" || specifier.imported.type !== "Identifier")
            continue;
          const meta = byName.get(specifier.imported.name);
          if (meta) ours.set(specifier.local.name, meta);
        }
      },
      JSXElement({ openingElement: node, children }: ESTree.JSXElement) {
        const meta = node.name.type === "JSXIdentifier" ? ours.get(node.name.name) : undefined;
        if (!meta?.limits) return;
        const { component } = meta;
        const { maxLabelChars, maxPerView } = meta.limits;
        const label = labelOf(children);
        if (maxLabelChars && label && label.length > maxLabelChars) {
          context.report({
            node,
            message: `"${label}" has ${label.length} characters. Shorten this <${component}> label to ${maxLabelChars} or fewer.`,
          });
        }
        if (maxPerView && uses(node, maxPerView)) {
          const count = (seen.get(component) ?? 0) + 1;
          seen.set(component, count);
          const { prop, value, max } = maxPerView;
          if (count > max) {
            context.report({
              node,
              message: `Keep ${max} <${component} ${prop}="${value}"> per file, and give the others another ${prop}.`,
            });
          }
        }
      },
    };
  },
};

// @shadcn/lint already reports colors in most of these. In href, #add is a link to an id.
const SKIPPED = /^(?:href|style|fill|stroke|color|stopColor|floodColor|lightingColor)$/;

const tokens = {
  create(context: Context) {
    const inComponents = relative(root, context.filename).startsWith(`${folder}/`);
    const check = (node: ESTree.Node, text: string) => {
      const report = (message: string) => context.report({ node, message });
      for (const name of unknownTokens(text)) {
        report(
          `${name} isn't in DESIGN.md. Add it there and run npm run web:theme, or use a token that exists.`,
        );
      }
      if (/(?:^|[\s:])dark:/.test(text)) {
        report("Drop dark:. Roles in DESIGN.md already switch between light and dark.");
      }
      // Pages can't use bracketed values at all, so no-arbitrary-values reports those.
      if (inComponents && CLASS_COLOR.test(text)) report(colorAdvice(""));
      if (!ONLY_COLOR.test(text)) return;
      let parent: ESTree.Node | null = node.parent;
      while (parent && parent.type !== "JSXAttribute") parent = parent.parent;
      if (parent && SKIPPED.test(String(parent.name.name))) return;
      report(colorAdvice(text));
    };
    return {
      Literal(node: ESTree.StringLiteral) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node: ESTree.TemplateElement) {
        check(node, node.value.raw);
      },
    };
  },
};

export default {
  meta: { name: "design" },
  rules: { "use-component": useComponent, limits, tokens },
} satisfies Plugin;
