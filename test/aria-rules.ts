// Four of axe-core's rules, read off server-rendered HTML with no browser and no new
// dependency. React's static markup quotes every attribute and closes every element, so a
// small reader builds the tree. Each problem names its rule as axe does.
//
// - aria-required-children: a list (role list, ul or ol) owns only list items, and at least
//   one. Owned means axe's walk: through elements with no role, no ARIA attribute and no
//   focus, skipping hidden ones.
// - aria-dialog-name: a dialog or alertdialog has a name from aria-label or
//   aria-labelledby.
// - button-name and aria-input-field-name: a button, link, combobox, textbox, checkbox,
//   switch, option, tab or menuitem has a name.
// - duplicate-id-aria: an id that aria-labelledby, aria-controls, aria-describedby or
//   aria-activedescendant names is unique.
//
// It is a subset of axe, so it can't see CSS (display: contents) and knows only a short
// table of implicit roles.

type Node = { tag: string; attrs: Record<string, string>; children: (Node | string)[] };

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);
const TOKEN =
  /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s=/>]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
const ATTRIBUTE = /\s([^\s=/>]+)(?:="([^"]*)")?/g;

function parse(html: string): Node {
  const root: Node = { tag: "#root", attrs: {}, children: [] };
  const stack = [root];
  for (const [, close, open, attributes = "", selfClosing, text] of html.matchAll(TOKEN)) {
    const parent = stack.at(-1)!;
    if (text !== undefined) parent.children.push(text);
    else if (close) {
      const at = stack.findLastIndex((node) => node.tag === close.toLowerCase());
      if (at > 0) stack.length = at;
    } else if (open) {
      const tag = open.toLowerCase();
      const attrs = Object.fromEntries(
        [...attributes.matchAll(ATTRIBUTE)].map(([, name = "", value = ""]) => [
          name.toLowerCase(),
          value,
        ]),
      );
      const node: Node = { tag, attrs, children: [] };
      parent.children.push(node);
      if (!selfClosing && !VOID.has(tag)) stack.push(node);
    }
  }
  return root;
}

const IMPLICIT_ROLES: Record<string, string> = {
  button: "button",
  li: "listitem",
  ul: "list",
  ol: "list",
  textarea: "textbox",
  select: "combobox",
  hr: "separator",
  img: "img",
  dialog: "dialog",
  option: "option",
  nav: "navigation",
  main: "main",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
};

function implicitRole({ tag, attrs }: Node): string | undefined {
  if (tag === "a" || tag === "area") return "href" in attrs ? "link" : undefined;
  if (tag === "input") {
    const type = attrs.type ?? "text";
    if (type === "hidden") return undefined;
    if (type === "checkbox" || type === "radio") return type;
    if (type === "button" || type === "submit" || type === "reset") return "button";
    return "list" in attrs ? "combobox" : "textbox";
  }
  return IMPLICIT_ROLES[tag];
}

function roleOf(node: Node): string | undefined {
  const explicit = node.attrs.role?.trim().split(/\s+/)[0];
  if (explicit === "none" || explicit === "presentation") return undefined;
  return explicit || implicitRole(node);
}

const elements = (node: Node) => node.children.filter((child) => typeof child !== "string");
const hidden = (node: Node) => node.attrs["aria-hidden"] === "true" || "hidden" in node.attrs;
const hasAria = (node: Node) =>
  Object.keys(node.attrs).some((name) => name.startsWith("aria-") && name !== "aria-hidden");
const focusable = (node: Node) =>
  "tabindex" in node.attrs ||
  ["button", "input", "select", "textarea"].includes(node.tag) ||
  (node.tag === "a" && "href" in node.attrs);

function owned(list: Node): Node[] {
  const result: Node[] = [];
  const queue = elements(list);
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (hidden(node) || node.tag === "script" || node.tag === "template") continue;
    if (!roleOf(node) && !hasAria(node) && !focusable(node)) queue.unshift(...elements(node));
    else result.push(node);
  }
  return result;
}

function textOf(node: Node): string {
  if (hidden(node)) return "";
  return node.children
    .map((child) => (typeof child === "string" ? child : textOf(child)))
    .join(" ");
}

function nameOf(node: Node, byId: Map<string, Node[]>, fromContent: boolean): string {
  const labelledBy = node.attrs["aria-labelledby"];
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .flatMap((id) => byId.get(id)?.slice(0, 1) ?? [])
      .map(textOf)
      .join(" ")
      .trim();
    if (text) return text;
  }
  const label = node.attrs["aria-label"]?.trim();
  if (label) return label;
  const content = fromContent ? textOf(node).trim() : "";
  if (content) return content;
  const placeholder = node.tag === "input" ? node.attrs.placeholder?.trim() : undefined;
  if (placeholder) return placeholder;
  return node.attrs.title?.trim() ?? "";
}

const NAMED_FROM_CONTENT = new Set([
  "button",
  "link",
  "option",
  "tab",
  "menuitem",
  "checkbox",
  "switch",
]);
const NEEDS_NAME = new Set([...NAMED_FROM_CONTENT, "combobox", "textbox"]);
const SHOWN_ATTRIBUTES = /^(?:role|id|aria-.*|data-slot|href)$/;
const POINTERS = ["aria-labelledby", "aria-controls", "aria-describedby", "aria-activedescendant"];

// The element as a short opening tag, with the attributes that say what it is.
function opening(node: Node): string {
  const parts = [
    node.tag,
    ...Object.entries(node.attrs)
      .filter(([name]) => SHOWN_ATTRIBUTES.test(name))
      .map(([name, value]) => `${name}="${value}"`),
  ];
  return `<${parts.join(" ")}>`;
}

export function ariaProblems(html: string): string[] {
  const root = parse(html);
  const shown: Node[] = [];
  const byId = new Map<string, Node[]>();
  const visit = (node: Node, inHidden: boolean) => {
    const isHidden = inHidden || hidden(node);
    if (!isHidden && node.tag !== "#root") shown.push(node);
    if (node.attrs.id) byId.set(node.attrs.id, [...(byId.get(node.attrs.id) ?? []), node]);
    for (const child of elements(node)) visit(child, isHidden);
  };
  visit(root, false);

  const problems: string[] = [];
  for (const node of shown) {
    const role = roleOf(node);
    if (role === "list") {
      const items = owned(node);
      const strays = items.filter((item) => roleOf(item) !== "listitem");
      if (items.length === 0 || strays.length > 0) {
        const found = strays
          .map((item) => `${opening(item)} (role ${roleOf(item) ?? "none"})`)
          .join(", ");
        problems.push(
          `aria-required-children: list ${opening(node)} must own only listitems, but owns ${found || "none"}`,
        );
      }
    }
    if ((role === "dialog" || role === "alertdialog") && !nameOf(node, byId, false)) {
      problems.push(
        `aria-dialog-name: ${opening(node)} has no name from aria-label or aria-labelledby`,
      );
    }
    if (role && NEEDS_NAME.has(role) && !nameOf(node, byId, NAMED_FROM_CONTENT.has(role))) {
      problems.push(
        `${role === "button" ? "button-name" : "aria-input-field-name"}: ${role} ${opening(node)} has no accessible name`,
      );
    }
    for (const pointer of POINTERS) {
      for (const id of node.attrs[pointer]?.split(/\s+/) ?? []) {
        const holders = byId.get(id)?.length ?? 0;
        if (holders > 1) {
          problems.push(
            `duplicate-id-aria: id "${id}" that ${pointer} names is on ${holders} elements`,
          );
        }
      }
    }
  }
  return [...new Set(problems)];
}
