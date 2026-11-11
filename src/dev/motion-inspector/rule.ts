// The stylesheet rule behind a CSS transition or animation: of the rules that
// apply to its element at that moment, the one whose declaration wins the
// cascade for what the motion is (which property or keyframes, how long, how it
// eases). A rule that only staggers its start (a delay) doesn't own it. Read
// when the motion starts, so a hover rule counts while the pointer is over it.

import { localSelector, selectorFile } from "./names";
import type { StyleRule } from "./types";

type Specificity = [number, number, number];

// A shorthand with a var() in it leaves its longhands empty in the CSSOM, so it counts as itself.
const TRANSITION_OWNERS = [
  "transition",
  "transition-property",
  "transition-duration",
  "transition-timing-function",
];
const ANIMATION_OWNERS = [
  "animation",
  "animation-name",
  "animation-duration",
  "animation-timing-function",
];
const LEGACY_ELEMENTS = new Set(["before", "after", "first-line", "first-letter"]);
const NAME = /(?:\\.|[\w-]|[^\x00-\x7f])+/y;

/** Index just past the quoted string or bracket group that starts at `i`. */
function skipGroup(s: string, i: number): number {
  const quote = s[i];
  if (quote === '"' || quote === "'") {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === "\\") j++;
      else if (s[j] === quote) return j + 1;
    }
    return s.length;
  }
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const ch = s[j]!;
    if (ch === "\\") j++;
    else if (ch === '"' || ch === "'") j = skipGroup(s, j) - 1;
    else if (ch === "(" || ch === "[") depth++;
    else if ((ch === ")" || ch === "]") && --depth === 0) return j + 1;
  }
  return s.length;
}

/** A selector list's selectors, split at its top-level commas. */
export function selectorList(list: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const ch = list[i]!;
    if (ch === "\\") i++;
    else if ("([\"'".includes(ch)) i = skipGroup(list, i) - 1;
    else if (ch === ",") {
      out.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(list.slice(start).trim());
  return out.filter(Boolean);
}

const compare = (a: Specificity, b: Specificity) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const mostSpecific = (list: string[]): Specificity =>
  list.map(specificity).reduce((m, x) => (compare(x, m) > 0 ? x : m), [0, 0, 0]);

/** A selector's specificity, as Selectors Level 4 counts it. */
export function specificity(selector: string): Specificity {
  const s: Specificity = [0, 0, 0];
  const add = (x: Specificity) => {
    s[0] += x[0];
    s[1] += x[1];
    s[2] += x[2];
  };
  let i = 0;
  const name = () => {
    NAME.lastIndex = i;
    const m = NAME.exec(selector)?.[0] ?? "";
    i += m.length;
    return m;
  };
  while (i < selector.length) {
    const ch = selector[i]!;
    if (ch === "#" || ch === ".") {
      i++;
      name();
      s[ch === "#" ? 0 : 1]++;
    } else if (ch === "[") {
      i = skipGroup(selector, i);
      s[1]++;
    } else if (ch === ":") {
      const element = selector[i + 1] === ":";
      i += element ? 2 : 1;
      const pseudo = name().toLowerCase();
      let args = "";
      if (selector[i] === "(") {
        const end = skipGroup(selector, i);
        args = selector.slice(i + 1, end - 1);
        i = end;
      }
      if (element || LEGACY_ELEMENTS.has(pseudo)) s[2]++;
      else if (pseudo === "is" || pseudo === "not" || pseudo === "has")
        add(mostSpecific(selectorList(args)));
      else if (pseudo !== "where") {
        s[1]++;
        const of = /\sof\s/i.exec(args);
        if (of && pseudo.startsWith("nth-"))
          add(mostSpecific(selectorList(args.slice(of.index + 4))));
      }
    } else {
      NAME.lastIndex = i;
      if (NAME.test(selector)) {
        name();
        s[2]++;
      } else i++; // combinators, `*`, whitespace
    }
  }
  return s;
}

interface Candidate {
  selector: string;
  important: boolean;
  /** Layer order, compared item by item: unlayered is [Infinity]. */
  layer: number[];
  specificity: Specificity;
  order: number;
}

function beats(a: Candidate, b: Candidate): boolean {
  if (a.important !== b.important) return a.important;
  for (let k = 0; k < Math.max(a.layer.length, b.layer.length); k++) {
    const d = (a.layer[k] ?? -Infinity) - (b.layer[k] ?? -Infinity);
    // Important declarations reverse the layer order.
    if (d) return a.important ? d < 0 : d > 0;
  }
  const bySpecificity = compare(a.specificity, b.specificity);
  return bySpecificity > 0 || (bySpecificity === 0 && a.order > b.order);
}

/** Does `el` (or its `pseudo` element) match one selector of a rule? */
function matches(el: Element, selector: string, pseudo: string | null): boolean {
  let own = selector;
  if (pseudo) {
    // `.badge::before` styles the ::before of what `.badge` matches; `.x ::before`, of what is inside `.x`.
    const tail = /::?([\w-]+(?:\([^)]*\))?)\s*$/.exec(selector);
    if (!tail || `::${tail[1]}` !== pseudo) return false;
    own = selector.slice(0, tail.index);
    if (!own.trim() || /[\s>+~]$/.test(own)) own += "*";
  }
  try {
    return el.matches(own);
  } catch {
    return false; // a selector this browser can't test
  }
}

const mediaMatches = (media: MediaList) => !media.mediaText || matchMedia(media.mediaText).matches;

interface Declarations {
  style: CSSStyleDeclaration;
  selectorText: string;
  /** Its layer's place: each level's order of first appearance. */
  layer: number[];
}

/**
 * Every style rule's declarations in a document or shadow root, in cascade
 * order. Rules inside @media, @supports, @layer, @import and @container count
 * (a container query isn't tested), and @starting-style doesn't; a nested rule
 * counts with its parent's selector.
 */
function* declarationsIn(root: Document | ShadowRoot): Generator<Declarations> {
  const layers = new Map<string, number>(); // full layer name → order of first appearance
  type Layer = { name: string; path: number[] };
  const enter = (parent: Layer, name: string): Layer =>
    // `@layer a.b` is sub-layer b of a; an anonymous layer is a layer of its own.
    (name ? name.split(".") : [`\0${layers.size}`]).reduce((layer, part) => {
      const full = layer.name ? `${layer.name}.${part}` : part;
      if (!layers.has(full)) layers.set(full, layers.size);
      return { name: full, path: [...layer.path, layers.get(full)!] };
    }, parent);
  function* visit(
    rules: CSSRuleList,
    parent: string | null,
    layer: Layer,
  ): Generator<Declarations> {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        const own = rule.selectorText;
        const text = !parent
          ? own
          : own.includes("&")
            ? own.replace(/&/g, `:is(${parent})`)
            : `:is(${parent}) ${own}`;
        yield { style: rule.style, selectorText: text, layer: layer.path };
        if (rule.cssRules?.length) yield* visit(rule.cssRules, text, layer);
      } else if (rule instanceof CSSMediaRule) {
        if (mediaMatches(rule.media)) yield* visit(rule.cssRules, parent, layer);
      } else if (rule instanceof CSSSupportsRule) {
        if (CSS.supports(rule.conditionText)) yield* visit(rule.cssRules, parent, layer);
      } else if (rule instanceof CSSLayerBlockRule) {
        yield* visit(rule.cssRules, parent, enter(layer, rule.name));
      } else if (rule instanceof CSSLayerStatementRule) {
        for (const name of rule.nameList) enter(layer, name);
      } else if (rule instanceof CSSImportRule) {
        if (!rule.styleSheet || !mediaMatches(rule.media)) continue;
        const into = rule.layerName === null ? layer : enter(layer, rule.layerName);
        const imported = readable(rule.styleSheet);
        if (imported) yield* visit(imported, parent, into);
      } else if ("style" in rule && parent) {
        // Declarations mixed in among a parent's nested rules.
        yield {
          style: (rule as CSSNestedDeclarations).style,
          selectorText: parent,
          layer: layer.path,
        };
      } else if ("cssRules" in rule && !isStartingStyle(rule)) {
        yield* visit((rule as CSSGroupingRule).cssRules, parent, layer);
      }
    }
  }
  for (const sheet of [...Array.from(root.styleSheets), ...(root.adoptedStyleSheets ?? [])]) {
    if (sheet.disabled || !mediaMatches(sheet.media)) continue;
    const rules = readable(sheet);
    if (rules) yield* visit(rules, null, { name: "", path: [] });
  }
}

/** A stylesheet's rules; null for a cross-origin one, which can't be read. */
function readable(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    return null;
  }
}

const isStartingStyle = (rule: CSSRule) =>
  typeof CSSStartingStyleRule !== "undefined" && rule instanceof CSSStartingStyleRule;

/** The rule that sets a CSS transition or animation at this moment; null for a script animation or none found. */
export function styleRuleOf(anim: Animation): StyleRule | null {
  const owners =
    typeof CSSTransition !== "undefined" && anim instanceof CSSTransition
      ? TRANSITION_OWNERS
      : typeof CSSAnimation !== "undefined" && anim instanceof CSSAnimation
        ? ANIMATION_OWNERS
        : null;
  const effect = anim.effect as KeyframeEffect | null;
  const el = effect?.target;
  if (!owners || !el) return null;
  // An element that left the page (a page-load take can hold one that was gone
  // before the inspector started) has its own subtree's top for a root: no stylesheets.
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return null;
  const pseudo = effect.pseudoElement;
  let best: Candidate | null = null;
  let order = 0;
  for (const { style, selectorText, layer } of declarationsIn(root)) {
    const declared = owners.filter((p) => style.getPropertyValue(p));
    if (!declared.length) continue;
    order++;
    const important = declared.some((p) => style.getPropertyPriority(p) === "important");
    for (const selector of selectorList(selectorText)) {
      if (!matches(el, selector, pseudo)) continue;
      const found = {
        selector,
        important,
        layer: [...layer, Infinity],
        specificity: specificity(selector),
        order,
      };
      if (!best || beats(found, best)) best = found;
    }
  }
  if (!best) return null;
  // The style attribute beats every rule but an !important one.
  const inline = !pseudo ? (el as HTMLElement).style : undefined;
  if (inline && owners.some((p) => inline.getPropertyValue(p))) {
    if (!best.important || owners.some((p) => inline.getPropertyPriority(p))) return null;
  }
  return { selector: localSelector(best.selector), file: selectorFile(best.selector) };
}
