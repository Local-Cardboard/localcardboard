// What the copy and the inspect card call an element. Pure: no DOM, so the
// formatter can name elements from a saved capture (dom.ts reads the parts).

/** What an element's label is made from, read from the page by dom.ts `labelParts`. */
export interface LabelParts {
  /** `<page load>:<n>`: one element keeps one key through a page load. */
  key: string;
  tag: string;
  id: string;
  /** As on the element: CSS-module classes still hashed. */
  classes: string[];
  /** Its accessible name or visible text at that moment; "" for none. */
  text: string;
  /** Position among its parent's children, from 1; 0 when it has no parent. */
  nth: number;
}

/** Longest name printed in a label; dom.ts drops longer text where it can't cut it. */
export const TEXT_LIMIT = 40;

/** Turbopack's CSS-module class: its file's name, a hash, its local name. */
const CSS_MODULE_CLASS = /^([\w-]+)-module__[\w-]+?__(?!_)(.+)$/;

/** A CSS-module class (`search-bar-module__BvPSCq__line`, Turbopack's form) → its local name (`line`). */
export function localClass(cls: string): string {
  // The hash may end in "_"; the local names here never start with one.
  return CSS_MODULE_CLASS.exec(cls)?.[2] ?? cls;
}

/** The file a CSS-module class comes from (`search-bar-module__BvPSCq__line` → `search-bar.module.css`); null for a global class. */
export function moduleFile(cls: string): string | null {
  const name = CSS_MODULE_CLASS.exec(cls)?.[1];
  return name ? `${name}.module.css` : null;
}

const CLASS_IN_SELECTOR = /\.(-?[_a-zA-Z][\w-]*)/g;

/** A selector with each CSS-module class by its local name: `.bar:hover > .line`. */
export function localSelector(selector: string): string {
  return selector.replace(CLASS_IN_SELECTOR, (_, cls: string) => `.${localClass(cls)}`);
}

/** The CSS module a selector's classes come from; null for a global selector. */
export function selectorFile(selector: string): string | null {
  for (const [, cls] of selector.matchAll(CLASS_IN_SELECTOR)) {
    const file = moduleFile(cls!);
    if (file) return file;
  }
  return null;
}

/** Local class names worth printing: no one- or two-letter utilities, no generated hashes. */
function meaningfulClasses(classes: string[]): string[] {
  return classes.map(localClass).filter((c) => c.length > 2 && !/[A-Z0-9]{5,}|_{3}/.test(c));
}

function cut(text: string): string {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT - 1).trimEnd()}…` : text;
}

/**
 * `span.badge "5"`: tag, then `#id` or its first class, then its text in quotes.
 * Each of `steps` adds the next class, and the one after the last class adds
 * the position among its siblings.
 */
export function labelOf(p: LabelParts, steps = 0): string {
  const classes = meaningfulClasses(p.classes);
  const shown = p.id ? [] : classes.slice(0, 1 + steps);
  let head = p.tag + (p.id ? `#${p.id}` : shown.map((c) => `.${c}`).join(""));
  const stepsLeft = steps - Math.max(0, shown.length - 1);
  if (stepsLeft > 0 && p.nth > 0) head += `:nth-child(${p.nth})`;
  return p.text ? `${head} "${cut(p.text)}"` : head;
}

const loadOf = (key: string) => (key.includes(":") ? key.slice(0, key.indexOf(":")) : "");
const sameShape = (a: LabelParts, b: LabelParts) =>
  a.tag === b.tag &&
  a.id === b.id &&
  a.nth === b.nth &&
  a.classes.join(" ") === b.classes.join(" ");

/**
 * Labels for everything one copy names, no two elements alike. Where elements
 * would share a label, each gets its next class, then its position among its
 * siblings, until they differ; any still alike are numbered in the order
 * given. What is added belongs to the element, so it is the same at every
 * moment, while the text in quotes is each moment's own.
 */
export function distinctLabeller(list: LabelParts[]): (p: LabelParts) => string {
  // One element per key; a key from another page load (a saved capture) is an
  // element already listed when one has the same tag, id, classes and position.
  // One to one: two alike elements of one load are never both taken for the same listed one.
  const elementOf = new Map<string, string>();
  const shapes = new Map<string, LabelParts>();
  const taken = new Set<string>();
  for (const p of list) {
    if (elementOf.has(p.key)) continue;
    const load = loadOf(p.key);
    const alike = Array.from(shapes).find(
      ([key, q]) => loadOf(key) !== load && sameShape(p, q) && !taken.has(`${load} ${key}`),
    );
    elementOf.set(p.key, alike ? alike[0] : p.key);
    if (alike) taken.add(`${load} ${alike[0]}`);
    else shapes.set(p.key, p);
  }
  const element = (p: LabelParts) => elementOf.get(p.key) ?? p.key;
  const steps = new Map<string, number>();
  const label = (p: LabelParts) => labelOf(p, steps.get(element(p)) ?? 0);

  // Elements printed alike at some moment, as sets of elements.
  const clashes = () => {
    const byLabel = new Map<string, Set<string>>();
    for (const p of list) {
      const l = label(p);
      byLabel.set(l, (byLabel.get(l) ?? new Set()).add(element(p)));
    }
    return Array.from(byLabel.values()).filter((ids) => ids.size > 1);
  };
  // Each round moves every clashing element one step on; a step past the
  // classes and the position changes nothing, so the rounds end.
  for (let moved = true; moved;) {
    moved = false;
    for (const ids of clashes())
      for (const id of ids) {
        const p = shapes.get(id)!;
        const s = steps.get(id) ?? 0;
        if (labelOf(p, s + 1) === labelOf(p, s)) continue;
        steps.set(id, s + 1);
        moved = true;
      }
  }
  // Numbers run through everything that shares a label apart from its text, so
  // an element that clashes with one neighbour, then another, repeats no number.
  // Elements still alike got classes and a position that told none of them
  // apart: they go back to the plain label, and only the number is added.
  for (const ids of clashes()) for (const id of ids) steps.delete(id);
  // In the order the page made them (a key's count), so (1) is the earliest.
  const made = (id: string) => Number(id.slice(id.indexOf(":") + 1)) || 0;
  // Every element that needs a number, gathered under the label it shares apart
  // from its text, then numbered once per label: clashes that overlap (one
  // element alike with one neighbour, then another) count through together.
  const byHead = new Map<string, Set<string>>();
  for (const ids of clashes())
    for (const id of ids) {
      const head = labelOf({ ...shapes.get(id)!, text: "" }, steps.get(id) ?? 0);
      byHead.set(head, (byHead.get(head) ?? new Set()).add(id));
    }
  const number = new Map<string, number>();
  for (const ids of byHead.values())
    Array.from(ids)
      .sort((x, y) => made(x) - made(y))
      .forEach((id, i) => number.set(id, i + 1));
  return (p) => {
    const n = number.get(element(p));
    return n ? `${label(p)} (${n})` : label(p);
  };
}

/** First stable hook: a data attribute, then the id, then the role; null for none. */
export function selectorHook(
  attributes: { name: string; value: string }[],
  id: string,
  role: string | null,
): string | null {
  for (const { name, value } of attributes) {
    if (!name.startsWith("data-")) continue;
    if (name === "data-state" || name.startsWith("data-agentation")) continue;
    // Library bookkeeping, not app hooks (Motion's popLayout adds data-motion-pop-id).
    if (name.startsWith("data-motion-") || name.startsWith("data-framer-")) continue;
    // React renders a bare boolean data attribute as "true".
    return value && value !== "true" ? `[${name}="${value}"]` : `[${name}]`;
  }
  if (id) return `#${id}`;
  if (role) return `[role=${role}]`;
  return null;
}
