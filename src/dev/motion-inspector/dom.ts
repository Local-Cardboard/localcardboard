// DOM helpers shared by the engine, capture and shortcuts.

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

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (target as HTMLElement).isContentEditable === true;
}

/** activeElement, followed into shadow roots. */
export function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

const TEXT_LIMIT = 40;

/** Visible text if it's short enough to be a name; containers with lots of text get none. */
function shortText(el: Element): string {
  const raw = el instanceof HTMLElement ? el.innerText : el.textContent;
  const text = (raw ?? "").replace(/\s+/g, " ").trim();
  return text.length > TEXT_LIMIT ? "" : text;
}

const CONTROLS = "button, input, textarea, select, a[href], [role='button']";

/**
 * Accessible-ish name: aria-label, then short text content. Containers that
 * hold controls get no text name: their text is just their buttons' labels
 * glued together ("Feedback Cancel Send").
 */
export function elementName(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria) return aria.trim();
  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy) {
    const label = document.getElementById(labelledBy);
    if (label) return shortText(label);
  }
  if (el.querySelector(CONTROLS)) return "";
  return shortText(el);
}

/** `div.menu`: tag plus first meaningful class (skipping hashed module classes). */
export function tagWithClass(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const cls = Array.from(el.classList).find((c) => c.length > 2 && !/[A-Z0-9]{5,}|_{3}/.test(c));
  return cls ? `${tag}.${cls}` : tag;
}

/** First stable hook on the element itself: data-* attribute, id or role. */
export function stableAttribute(el: Element): string | null {
  for (const attr of Array.from(el.attributes)) {
    if (!attr.name.startsWith("data-")) continue;
    if (attr.name === "data-state" || attr.name.startsWith("data-agentation")) continue;
    // Library bookkeeping, not app hooks (Motion's popLayout adds data-motion-pop-id).
    if (attr.name.startsWith("data-motion-") || attr.name.startsWith("data-framer-")) continue;
    // React renders a bare boolean data attribute as "true".
    return attr.value && attr.value !== "true"
      ? `[${attr.name}="${attr.value}"]`
      : `[${attr.name}]`;
  }
  if (el.id) return `#${el.id}`;
  const role = el.getAttribute("role");
  if (role) return `[role=${role}]`;
  return null;
}

/** Lapse-style label: `[data-account-menu] Account menu div.menu`. */
export function elementLabel(el: Element): string {
  const parts: string[] = [];
  const stable = stableAttribute(el);
  if (stable) parts.push(stable);
  const name = elementName(el);
  if (name) parts.push(name);
  parts.push(tagWithClass(el));
  return parts.join(" ");
}

/** Short quoted name for interaction state: `"Account"` or `"div.card"`. */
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
