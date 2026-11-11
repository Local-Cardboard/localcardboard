// DOM helpers shared by the engine, capture and shortcuts.

import { labelOf, selectorHook, TEXT_LIMIT, type LabelParts } from "./names";

/** Our panel's host element carries this attribute. */
export const PANEL_ATTR = "data-motion-inspector";

/** The hidden element density.ts measures the page with. */
export const PROBE_ATTR = "data-motion-inspector-probe";

const TOOL_UI_SELECTOR = [
  `[${PANEL_ATTR}]`,
  `[${PROBE_ATTR}]`,
  "agentation-toolbar",
  "[data-agentation-portal]",
  "[data-agentation-root]",
  "[data-feedback-toolbar]",
  "[data-annotation-popup]",
  "[data-annotation-marker]",
].join(", ");

/** Parent element, stepping out of shadow roots to their host. */
export function parentCrossingShadow(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** True for Agentation's UI and our own panel, including inside their shadow roots. */
export function isToolUI(el: Element | null | undefined): boolean {
  let cur: Element | null = el ?? null;
  while (cur) {
    const hit = cur.closest(TOOL_UI_SELECTOR);
    if (hit) return true;
    const root = cur.getRootNode();
    cur = root instanceof ShadowRoot ? root.host : null;
  }
  return false;
}

/** Target element of an animation, or null (e.g. a detached KeyframeEffect). */
export function animationTarget(anim: Animation): Element | null {
  const effect = anim.effect as KeyframeEffect | null;
  return effect && "target" in effect ? effect.target : null;
}

/** Input types that take no typing: a focused one leaves the shortcuts on. */
export const NON_TEXT_INPUTS = new Set([
  "button",
  "checkbox",
  "radio",
  "range",
  "color",
  "file",
  "submit",
  "reset",
  "image",
  "hidden",
]);

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  // A radio, checkbox or button keeps focus after a click; it is no field to type in.
  if (tag === "INPUT") return !NON_TEXT_INPUTS.has((target as HTMLInputElement).type);
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  return (target as HTMLElement).isContentEditable === true;
}

/** activeElement, followed into shadow roots. */
export function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

function visibleText(el: Element): string {
  const raw = el instanceof HTMLElement ? el.innerText : el.textContent;
  return (raw ?? "").replace(/\s+/g, " ").trim();
}

const CONTROLS = "button, input, textarea, select, a[href], [role='button']";

/**
 * aria-label, then text. Containers that hold controls get no text: their text
 * is just their buttons' labels glued together ("Feedback Cancel Send").
 * `short` drops text over 40 characters; a label cuts it instead.
 */
function nameText(el: Element, short: boolean): string {
  const fit = (text: string) => (short && text.length > TEXT_LIMIT ? "" : text);
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim();
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const label = document.getElementById(labelledBy);
    if (label) return fit(visibleText(label));
  }
  if (el.querySelector(CONTROLS)) return "";
  return fit(visibleText(el));
}

/** Accessible-ish name: aria-label, then text of at most 40 characters. */
export function elementName(el: Element): string {
  return nameText(el, true);
}

const keys = new WeakMap<Element, string>();
/** Saved captures outlive the page load, so keys carry this load's mark. */
const session = Math.random().toString(36).slice(2, 8);
let nextKey = 1;

function elementKey(el: Element): string {
  let key = keys.get(el);
  if (!key) {
    key = `${session}:${nextKey++}`;
    keys.set(el, key);
  }
  return key;
}

/** What `labelOf` and `distinctLabeller` name an element from. */
export function labelParts(el: Element): LabelParts {
  const parent = el.parentElement;
  return {
    key: elementKey(el),
    tag: el.tagName.toLowerCase(),
    id: el.id,
    classes: Array.from(el.classList),
    // labelOf cuts it at 40; this only bounds a big container's text.
    text: nameText(el, false).slice(0, 200),
    nth: parent ? Array.from(parent.children).indexOf(el) + 1 : 0,
  };
}

/** `div.menu`: tag plus `#id` or its first meaningful class, as its local name. */
export function tagWithClass(el: Element): string {
  const tag = el.tagName.toLowerCase();
  return labelOf({ key: "", tag, id: el.id, classes: Array.from(el.classList), text: "", nth: 0 });
}

/** First stable hook on the element itself: data-* attribute, id or role. */
export function stableAttribute(el: Element): string | null {
  return selectorHook(Array.from(el.attributes), el.id, el.getAttribute("role"));
}

/** `span.badge "5"`: tag and class, then its name or text in quotes. */
export function elementLabel(el: Element): string {
  return labelOf(labelParts(el));
}

/** Short quoted name for a trigger's input: `"Account"` or `"div.card"`. */
export function interactionName(el: Element): string {
  const name = elementName(el);
  return `"${name || tagWithClass(el)}"`;
}

/**
 * Lapse-style selector: nearest stable ancestor-or-self, then the path below
 * it: `[data-animate="bell"] › path:nth-child(1)`.
 */
export function shortSelector(el: Element): string {
  const below: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const stable = stableAttribute(cur);
    if (stable) return below.length ? `${stable} › ${below.join(" > ")}` : stable;
    below.unshift(nthChild(cur));
    cur = cur.parentElement;
    if (below.length >= 3) break; // no stable hook nearby: the last few levels are enough
  }
  return below.length ? below.join(" > ") : tagWithClass(el);
}

function nthChild(el: Element): string {
  const parent = el.parentElement;
  const tag = tagWithClass(el);
  if (!parent) return tag;
  const index = Array.from(parent.children).indexOf(el) + 1;
  return parent.children.length > 1 ? `${tag}:nth-child(${index})` : tag;
}

export function camelToKebab(prop: string): string {
  if (prop.startsWith("--")) return prop;
  return prop.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}
