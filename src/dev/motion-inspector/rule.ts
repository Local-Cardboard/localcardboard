// The stylesheet rule behind a CSS transition or animation: of the rules that
// apply to its element at that moment, the one whose declaration wins the
// cascade for what the motion is (which property or keyframes, how long, how it
// eases). A rule that only staggers its start (a delay) doesn't own it. Read
// when the motion starts, so a hover rule counts while the pointer is over it.

import { localSelector, selectorFile } from "./names";
import type { StyleRule } from "./types";

type Specificity = [number, number, number];

// A shorthand with a var() in it leaves its longhands empty in the CSSOM, so it counts as itself.
const TRANSITION = [
  "transition",
  "transition-property",
  "transition-duration",
  "transition-timing-function",
];
const ANIMATION = [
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
const most = (list: string[]): Specificity =>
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
        add(most(selectorList(args)));
      else if (pseudo !== "where") {
        s[1]++;
        const of = /\sof\s/i.exec(args);
        if (of && pseudo.startsWith("nth-")) add(most(selectorList(args.slice(of.index + 4))));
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

interface Winner {
  selector: string;
  important: boolean;
  /** Layer order, compared item by item: unlayered is [Infinity]. */
  layer: number[];
  specificity: Specificity;
  order: number;
}

function beats(a: Winner, b: Winner): boolean {
  if (a.important !== b.important) return a.important;
  for (let k = 0; k < Math.max(a.layer.length, b.layer.length); k++) {
    const d = (a.layer[k] ?? -Infinity) - (b.layer[k] ?? -Infinity);
    // Important declarations reverse the layer order.
    if (d) return a.important ? d < 0 : d > 0;
  }
  return (
    compare(a.specificity, b.specificity) > 0 ||
    (!compare(a.specificity, b.specificity) && a.order > b.order)
  );
}

/** Does `el` (or its `pseudo` element) match one selector of a rule? */
function matches(el: Element, selector: string, pseudo: string | null): boolean {
  let own = selector;
  if (pseudo) {
    // `.badge::before` styles the ::before of what `.badge` matches.
    const tail = /::?([\w-]+(?:\([^)]*\))?)\s*$/.exec(selector);
    if (!tail || `::${tail[1]}` !== pseudo) return false;
    own = selector.slice(0, tail.index) || "*";
  }
  try {
    return el.matches(own);
  } catch {
    return false; // a selector this browser can't test
  }
}

const mediaMatches = (media: MediaList) => !media.mediaText || matchMedia(media.mediaText).matches;

/** The rule that sets a CSS transition or animation at this moment; null for a script animation or none found. */
export function styleRuleOf(anim: Animation): StyleRule | null {
  const owners =
    typeof CSSTransition !== "undefined" && anim instanceof CSSTransition
      ? TRANSITION
      : typeof CSSAnimation !== "undefined" && anim instanceof CSSAnimation
        ? ANIMATION
        : null;
  const effect = anim.effect as KeyframeEffect | null;
  const el = effect?.target;
  if (!owners || !el) return null;
  const pseudo = effect.pseudoElement;
  const layers = new Map<string, number>(); // full layer name → order of first appearance
  const layerOf = (parent: { name: string; path: number[] }, name: string) => {
    const full = name ? (parent.name ? `${parent.name}.${name}` : name) : `\0${layers.size}`;
    if (!layers.has(full)) layers.set(full, layers.size);
    return { name: full, path: [...parent.path, layers.get(full)!] };
  };
  let best: Winner | null = null;
  let order = 0;

  const consider = (style: CSSStyleDeclaration, selectorText: string, layer: number[]) => {
    const declared = owners.filter((p) => style.getPropertyValue(p));
    if (!declared.length) return;
    order++;
    for (const selector of selectorList(selectorText)) {
      if (!matches(el, selector, pseudo)) continue;
      const found: Winner = {
        selector,
        important: declared.some((p) => style.getPropertyPriority(p) === "important"),
        layer: [...layer, Infinity],
        specificity: specificity(selector),
        order,
      };
      if (!best || beats(found, best)) best = found;
    }
  };
  // Rules inside @media, @supports, @layer, @import and @container count (a
  // container query isn't tested); nested rules count under their parent.
  type Layer = { name: string; path: number[] };
  const visit = (rules: CSSRuleList, parent: string | null, layer: Layer) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        const text = !parent
          ? rule.selectorText
          : rule.selectorText.includes("&")
            ? rule.selectorText.replace(/&/g, `:is(${parent})`)
            : `:is(${parent}) ${rule.selectorText}`;
        consider(rule.style, text, layer.path);
        if (rule.cssRules?.length) visit(rule.cssRules, text, layer);
      } else if (rule instanceof CSSMediaRule) {
        if (mediaMatches(rule.media)) visit(rule.cssRules, parent, layer);
      } else if (rule instanceof CSSSupportsRule) {
        if (CSS.supports(rule.conditionText)) visit(rule.cssRules, parent, layer);
      } else if (rule instanceof CSSLayerBlockRule) {
        visit(rule.cssRules, parent, layerOf(layer, rule.name));
      } else if (rule instanceof CSSLayerStatementRule) {
        for (const name of rule.nameList) layerOf(layer, name);
      } else if (rule instanceof CSSImportRule) {
        if (!rule.styleSheet || !mediaMatches(rule.media)) continue;
        const into = rule.layerName === null ? layer : layerOf(layer, rule.layerName);
        try {
          visit(rule.styleSheet.cssRules, parent, into);
        } catch {
          // cross-origin
        }
      } else if ("style" in rule && parent) {
        consider((rule as CSSNestedDeclarations).style, parent, layer.path);
      } else if ("cssRules" in rule && rule.constructor.name !== "CSSStartingStyleRule") {
        visit((rule as CSSGroupingRule).cssRules, parent, layer);
      }
    }
  };

  const root = el.getRootNode() as Document | ShadowRoot;
  for (const sheet of [...Array.from(root.styleSheets), ...(root.adoptedStyleSheets ?? [])]) {
    if (sheet.disabled || !mediaMatches(sheet.media)) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // a cross-origin stylesheet can't be read
    }
    visit(rules, null, { name: "", path: [] });
  }
  const winner = best as Winner | null;
  if (!winner) return null;
  // The style attribute beats every rule but an !important one.
  const inline = !pseudo ? (el as HTMLElement).style : undefined;
  if (inline && owners.some((p) => inline.getPropertyValue(p))) {
    if (!winner.important || owners.some((p) => inline.getPropertyPriority(p))) return null;
  }
  return { selector: localSelector(winner.selector), file: selectorFile(winner.selector) };
}
