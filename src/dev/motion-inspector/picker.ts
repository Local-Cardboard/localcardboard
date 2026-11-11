// One picking rule: a point in, an element out. Inspect, the hold-S scope picker
// and the capture at an annotating click all use it.
//
// 1. What is on top at the point: the browser's own hit, or an element with
//    clicks switched off that paints over it (`pointer-events: none` or `inert`:
//    a leaving notice, a closing menu). Never the inspector's or Agentation's
//    interface, and never anything invisible: not displayed, hidden, or fully
//    transparent, itself or through an ancestor.
// 2. Inside it, the smallest visible element whose box contains the point: a
//    shape in an icon paints only its stroke, so the browser's hit is the icon.
// 3. A near miss: if that pick is not itself small, a small or thin element
//    within FORGIVENESS of the point wins, when it is what the rule above picks
//    at its own nearest point. So a near miss never reaches anything invisible,
//    covered or part of the interface, and a big neighbour never gains by it.
// 4. Each step out (↑) moves to the parent, stopping at the last element below
//    the page body (`stepOut`; the engine keeps the count, see Engine.pick).
//
// The browser can't hit-test an element with clicks off, and forcing clicks on
// with a stylesheet doesn't reach `inert`. So whether such an element paints over
// the hit is read from the stacking rules (`paintsAbove`): z-index, positioned
// over in-flow content, then document order. A close reading, not the browser's
// own answer. Such an element counts only if it draws something of its own
// (`paintsItself`): a bare wrapper with clicks off is a way through to what is
// under it. A known limit: a click-through layer over the whole page that does
// draw (a texture, a vignette) is what gets picked.

import { isToolUI, parentCrossingShadow } from "./dom";

const SHIELD_CLASS = "shield"; // panel/Panel.tsx: covers a frozen or scrubbed page

/** How far a near miss may be from a small or thin element, in px. Starting values: Ronny tunes them. */
export const FORGIVENESS = { mouse: 4, touch: 12 } as const;
/** Small or thin: under this many px on a side. */
export const SMALL_SIDE = 16;

export type Pointer = keyof typeof FORGIVENESS;

/** Which forgiveness an event's pointer gets: a finger's, or a mouse's. */
export function pointerOf(e: Event): Pointer {
  return (e as PointerEvent).pointerType === "touch" ? "touch" : "mouse";
}

/**
 * Whether a click came from a pointer. One fired by Enter, Space or a script reports
 * the pointer at (0, 0) and a `detail` of 0 (CODING_STANDARDS.md, "Not every click
 * has a pointer").
 */
export function hasPointer(e: MouseEvent): boolean {
  return e.type !== "click" || e.detail !== 0;
}

function isVisible(el: Element): boolean {
  return el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
}

function boxContains(r: DOMRect, x: number, y: number): boolean {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}

/** Is the point in one of the element's boxes? Text that wraps has one per line, and their outline isn't the element. */
function boxesContain(el: Element, x: number, y: number): boolean {
  return Array.from(el.getClientRects()).some((r) => boxContains(r, x, y));
}

/** Something to pick by its box. A shape in an icon may be flat (a level line is 0px tall); an empty element is nothing. */
function hasBox(el: Element, r: DOMRect): boolean {
  return el instanceof SVGGraphicsElement
    ? r.width > 0 || r.height > 0
    : r.width > 0 && r.height > 0;
}

function isSmall(r: DOMRect): boolean {
  return Math.min(r.width, r.height) < SMALL_SIDE;
}

/** The pointer is on the inspector's bar or Agentation's interface, not on the page. */
function onInterface(top: Element | undefined, x: number, y: number): boolean {
  if (!top || !isToolUI(top)) return false;
  // Our shield is tool UI too, but it stands for the page under it.
  return !top.shadowRoot?.elementFromPoint(x, y)?.classList.contains(SHIELD_CLASS);
}

/** The browser's topmost visible page element at the point, followed into open shadow roots. */
function hitAt(x: number, y: number): Element | null {
  const stack = document.elementsFromPoint(x, y);
  if (onInterface(stack[0], x, y)) return null;
  let hit = stack.find((el) => !isToolUI(el) && isVisible(el)) ?? null;
  for (let root = hit?.shadowRoot; hit && root; root = hit.shadowRoot) {
    const inner = root.elementsFromPoint(x, y).find((el) => el.getRootNode() === root);
    if (!inner || !isVisible(inner)) break;
    hit = inner;
  }
  return hit;
}

function clicksOff(el: Element): boolean {
  return el.closest("[inert]") !== null || getComputedStyle(el).pointerEvents === "none";
}

const DRAWS_BY_ITSELF = "img, video, canvas, iframe, input, textarea, select, hr";

/** Does the element draw anything of its own: content, text, a background, a border, a shadow? */
function paintsItself(el: Element): boolean {
  if (!(el instanceof HTMLElement) || el.matches(DRAWS_BY_ITSELF)) return true; // a shape in an icon counts
  for (const node of Array.from(el.childNodes))
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) return true;
  const s = getComputedStyle(el);
  const borders =
    parseFloat(s.borderTopWidth) +
    parseFloat(s.borderRightWidth) +
    parseFloat(s.borderBottomWidth) +
    parseFloat(s.borderLeftWidth);
  // A computed colour with no alpha ends ", 0)" or "/ 0)".
  const clearBackground = /[,/]\s*0\)$/.test(s.backgroundColor);
  return !clearBackground || s.backgroundImage !== "none" || s.boxShadow !== "none" || borders > 0;
}

/** Cut off at the point by an ancestor that clips its overflow (a scrolled-away row, an off-screen slide). */
function clippedAt(el: Element, x: number, y: number, scan: Scan): boolean {
  for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
    const s = getComputedStyle(a);
    if (s.overflowX === "visible" && s.overflowY === "visible") continue;
    if (!boxContains(scan.box(a), x, y)) return true;
  }
  return false;
}

/** The element and its ancestors, outermost last. */
function lineage(el: Element): Element[] {
  const out: Element[] = [];
  for (let cur: Element | null = el; cur; cur = parentCrossingShadow(cur)) out.push(cur);
  return out;
}

/**
 * Where a branch sits among its siblings' branches: its outermost z-index, 0 for
 * positioned or otherwise stacked content, just under 0 for content in the flow.
 * `branch` runs from the element up to the branch's root.
 */
function stackLevel(branch: Element[]): number {
  let level = -0.5;
  for (let i = branch.length - 1; i >= 0; i--) {
    const el = branch[i]!;
    const s = getComputedStyle(el);
    const positioned = s.position !== "static";
    const z = Number(s.zIndex);
    // z-index counts on positioned elements, and on the items of a flex or grid container.
    const zCounts =
      positioned ||
      (el.parentElement !== null && /flex|grid/.test(getComputedStyle(el.parentElement).display));
    if (zCounts && !Number.isNaN(z)) return z; // a stacking context: nothing inside leaves its level
    const stacked =
      s.opacity !== "1" ||
      s.transform !== "none" ||
      s.filter !== "none" ||
      s.isolation === "isolate" ||
      s.willChange !== "auto" ||
      s.position === "fixed" ||
      s.position === "sticky";
    if (stacked) return 0; // one too, at 0
    if (positioned) level = 0;
  }
  return level;
}

/** Does `a` paint over `b` where they overlap? */
function paintsAbove(a: Element, b: Element): boolean {
  if (b.contains(a)) return true;
  if (a.contains(b)) return false;
  const branchA = lineage(a);
  const branchB = lineage(b);
  // Drop the ancestors they share; what is left are their two branches.
  while (
    branchA.length &&
    branchB.length &&
    branchA[branchA.length - 1] === branchB[branchB.length - 1]
  ) {
    branchA.pop();
    branchB.pop();
  }
  const levelA = stackLevel(branchA);
  const levelB = stackLevel(branchB);
  if (levelA !== levelB) return levelA > levelB;
  return !!(b.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING);
}

interface Candidate {
  el: Element;
  area: number;
}

/** The smallest box; of two the same size, the later (inner) one. */
function smallest(candidates: Candidate[]): Element | null {
  let best: Candidate | null = null;
  for (const c of candidates) if (!best || c.area <= best.area) best = c;
  return best?.el ?? null;
}

/**
 * The page's elements and their boxes, read once for a whole pick. Nothing moves
 * while one pick runs, so its near-miss probes share what the first scan read.
 */
class Scan {
  private readonly lists = new Map<Document | ShadowRoot, Element[]>();
  private readonly boxes = new Map<Element, DOMRect>();

  all(root: Document | ShadowRoot): Element[] {
    let list = this.lists.get(root);
    if (!list) this.lists.set(root, (list = Array.from(root.querySelectorAll("*"))));
    return list;
  }

  box(el: Element): DOMRect {
    let r = this.boxes.get(el);
    if (!r) this.boxes.set(el, (r = el.getBoundingClientRect()));
    return r;
  }
}

/** Steps 1 and 2: the pick with no forgiveness. */
function pickExact(x: number, y: number, scan: Scan): Element | null {
  const hit = hitAt(x, y);
  if (!hit) return null;

  const above: Candidate[] = []; // clicks off, painting over the hit
  const inside: Candidate[] = []; // inside the hit, a box of theirs around the point
  const root = hit.getRootNode() as Document | ShadowRoot;
  for (const el of scan.all(root)) {
    if (el === hit) continue;
    const r = scan.box(el);
    if (!hasBox(el, r) || !boxContains(r, x, y) || !boxesContain(el, x, y)) continue;
    const within = hit.contains(el);
    const off = clicksOff(el);
    if (!within && !off) continue; // the browser's hit already answered for it
    if (isToolUI(el) || !isVisible(el) || clippedAt(el, x, y, scan)) continue;
    const candidate = { el, area: r.width * r.height };
    if (!off) inside.push(candidate);
    else if (paintsItself(el) && paintsAbove(el, hit)) above.push(candidate);
  }
  // Of the clicks-off ones, not one that another of them covers (its own ancestors and descendants aside).
  const onTop = above.filter(
    (c) =>
      !above.some((o) => !o.el.contains(c.el) && !c.el.contains(o.el) && paintsAbove(o.el, c.el)),
  );
  return smallest(onTop) ?? smallest(inside) ?? hit;
}

function clamp(v: number, low: number, high: number): number {
  return Math.min(Math.max(v, low), high);
}

/**
 * Where to ask the rule about a box, along one axis: the point nearest the
 * pointer, then, across a thin side, its near edge and its middle. The browser's
 * hit test leaves out a box's far edge, and a hairline that sits between two
 * pixels is hit only on its near edge (measured in Chromium 156: a 1px rule at
 * y 623.5 was hit at 623.5 and nowhere else).
 */
function probesAlong(v: number, low: number, high: number): number[] {
  const nearest = clamp(v, low, high);
  if (high - low >= SMALL_SIDE) return [nearest];
  return Array.from(new Set([nearest, low, (low + high) / 2]));
}

/** The element the pointer picks at a viewport point; null on the tool's own interface. */
export function pickAt(x: number, y: number, pointer: Pointer = "mouse"): Element | null {
  const scan = new Scan();
  const exact = pickExact(x, y, scan);
  if (!exact || isSmall(scan.box(exact))) return exact;

  const reach = FORGIVENESS[pointer];
  const near: (Candidate & { distance: number; probes: [number, number][] })[] = [];
  const root = exact.getRootNode() as Document | ShadowRoot;
  for (const el of scan.all(root)) {
    const r = scan.box(el);
    if (!hasBox(el, r) || !isSmall(r)) continue;
    const distance = Math.hypot(x - clamp(x, r.left, r.right), y - clamp(y, r.top, r.bottom));
    if (distance > reach) continue;
    const ys = probesAlong(y, r.top, r.bottom);
    const probes = probesAlong(x, r.left, r.right).flatMap((px) =>
      ys.map((py): [number, number] => [px, py]),
    );
    near.push({ el, area: r.width * r.height, distance, probes });
  }
  near.sort((a, b) => a.distance - b.distance || a.area - b.area);
  // A near miss is the element's when the rule above picks it somewhere on its own box.
  const picksIt = (n: (typeof near)[number]) =>
    n.probes.some(([px, py]) => pickExact(px, py, scan) === n.el);
  return near.find(picksIt)?.el ?? exact;
}

/** `steps` levels out from an element, stopping at the last one below the page body. */
export function stepOut(el: Element, steps: number): Element {
  let cur = el;
  for (let i = 0; i < steps; i++) {
    const parent = parentCrossingShadow(cur);
    if (!parent || parent === document.body || parent === document.documentElement) break;
    cur = parent;
  }
  return cur;
}
