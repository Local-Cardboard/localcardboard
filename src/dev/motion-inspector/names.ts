// What the copy and the inspect card call an element. Pure: no DOM, so the
// formatter can name elements from a saved capture (dom.ts reads the parts).

/** What an element's label is made from, read from the page by dom.ts `labelParts`. */
export interface LabelParts {
  /** The same element gets the same key everywhere in one page session. */
  key: string;
  tag: string;
  id: string;
  /** As on the element: CSS-module classes still hashed. */
  classes: string[];
  /** Its accessible name or short visible text; "" for none. */
  text: string;
  /** Position among its parent's children, from 1; 0 when it has no parent. */
  nth: number;
}

const TEXT_LIMIT = 40;

/** A CSS-module class (`search-bar-module__BvPSCq__line`, Turbopack's form) → its local name (`line`). */
export function localClass(cls: string): string {
  // A local name never starts with "_", so a hash ending in one keeps it.
  return /^[\w-]+-module__[\w-]+?__(?!_)(.+)$/.exec(cls)?.[1] ?? cls;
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
 * `extra` adds that many more classes, then the position among its siblings.
 */
export function labelOf(p: LabelParts, extra = 0): string {
  const classes = meaningfulClasses(p.classes);
  const shown = p.id ? [] : classes.slice(0, 1 + extra);
  let head = p.tag + (p.id ? `#${p.id}` : shown.map((c) => `.${c}`).join(""));
  // Extra steps the classes could not take go to the position.
  const unused = extra - Math.max(0, shown.length - 1);
  if (unused > 0 && p.nth > 0) head += `:nth-child(${p.nth})`;
  return p.text ? `${head} "${cut(p.text)}"` : head;
}

/**
 * One label per element key, no two alike: where elements would share one,
 * each gets its next class, then its position among its siblings, until they
 * differ; any still alike are numbered in the order given.
 */
export function distinctLabels(list: LabelParts[]): Map<string, string> {
  const byKey = new Map<string, LabelParts>();
  for (const p of list) if (!byKey.has(p.key)) byKey.set(p.key, p);
  const extra = new Map<string, number>(Array.from(byKey.keys(), (k) => [k, 0]));
  const label = (p: LabelParts) => labelOf(p, extra.get(p.key)!);
  // Each round moves every element of every shared label one step on; a step
  // past the classes and the position changes nothing, so the rounds end.
  for (let changed = true; changed;) {
    changed = false;
    for (const group of sharedGroups(byKey.values(), label)) {
      for (const p of group) {
        const next = labelOf(p, extra.get(p.key)! + 1);
        if (next === label(p)) continue;
        extra.set(p.key, extra.get(p.key)! + 1);
        changed = true;
      }
    }
  }
  const out = new Map(Array.from(byKey.values(), (p) => [p.key, label(p)]));
  for (const group of sharedGroups(byKey.values(), label))
    group.forEach((p, i) => out.set(p.key, `${label(p)} (${i + 1})`));
  return out;
}

function sharedGroups(
  list: Iterable<LabelParts>,
  label: (p: LabelParts) => string,
): LabelParts[][] {
  const groups = new Map<string, LabelParts[]>();
  for (const p of list) {
    const l = label(p);
    groups.set(l, [...(groups.get(l) ?? []), p]);
  }
  return Array.from(groups.values()).filter((g) => g.length > 1);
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
