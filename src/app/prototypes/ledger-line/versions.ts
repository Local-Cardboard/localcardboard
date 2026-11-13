import bar from "@/components/search-bar/search-bar.module.css";

// The ledger's line under the bar, shut (Ronny, Nov 13: "I don't like how it
// spans the entire screen. The panel is fine, but the button itself I am not
// convinced of"). Round 1: Chip, Corner, Caption → Caption ("the cleanest").
// Round 2 riffs on it: the line is quiet words with no card, and the ledger is
// a card of its own. Each version restyles the real line, scoped to the
// phone's data-version, so the bar's code is untouched. The harness measures
// how wide the line's own words are (--chip-w, from its left padding to the
// arrow's end) and what is left of the row (--chip-rest).

const S = (key: string) => `[data-version="${key}"]`;
const LINE = `.${bar.line}`;
const WORDS = `.${bar.lineWords}`;
const MORE = `.${bar.more}`;
const QUIET = `.${bar.quiet}`;
const HEADING = `.${bar.heading}`;
const CHEVRON = `.${bar.chevron}`;
const CARD = `.${bar.card}`;
const DRAWER = `.${bar.drawer}`;
const PANEL = `.${bar.panel}`;

export type Version = { key: string; name: string; axis: string; css: string };

/** The strong ease-out the bar uses for what comes in. */
const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

/**
 * Caption, as Ronny kept it: the words with no card, as wide as themselves
 * (the clip is also what can be pressed), and the ledger a card of its own
 * that pops out below them from `origin`, 4px under the line.
 */
function caption(key: string, { side = "left", origin = "14px 0" } = {}) {
  const v = S(key);
  const clip =
    side === "left"
      ? "inset(0 calc(100% - var(--chip-w)) 0 0 round 22px)"
      : "inset(0 0 0 calc(100% - var(--chip-w)) round 22px)";
  return `
${v} ${LINE} { clip-path: ${clip}; }
${v} ${LINE}:not(:active)::before { background: transparent; }
${v} ${CHEVRON} { margin-inline-start: 0; transition-duration: 200ms; }
${v} ${CHEVRON}[data-turned] { transition: transform 200ms ${OUT}; }
${v} ${CHEVRON}[data-snap] { transition: none; }
/* The words stay; there is no heading to swap to. */
${v} ${HEADING} { display: none; }
${v} ${LINE}[data-open] :is(${WORDS}, ${MORE}) { opacity: 1; filter: none; }
/* No shared outline: the words would get one too. The panel has its own. */
${v} ${CARD} { filter: none; }
${v} ${DRAWER} { top: 48px; clip-path: none; }
${v} ${PANEL} {
  padding-top: 12px;
  border-radius: 22px;
  box-shadow: inset 0 0 0 1px var(--sb-panel-edge);
  transform-origin: ${origin};
  transition: opacity 180ms ${OUT}, transform 200ms ${OUT};
}
@starting-style {
  ${v} ${PANEL} { opacity: 0; transform: translateY(-4px) scale(0.97); }
}
${v} ${PANEL}[data-leaving] {
  opacity: 0; transform: translateY(-4px) scale(0.97);
  transition: opacity 140ms ${OUT}, transform 140ms ${OUT};
}
${v} ${PANEL}[data-snap] { transition: none; }
${v} ${LINE}:focus-visible { outline: none; }
${v} ${LINE}:focus-visible::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit;
  box-shadow: inset 0 0 0 2px var(--sb-focus); pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  ${v} ${PANEL}, ${v} ${PANEL}[data-leaving] { transform: none; transition: opacity 150ms ease-out; }
  @starting-style { ${v} ${PANEL} { transform: none; } }
}`;
}

export const VERSIONS: Version[] = [
  {
    key: "caption",
    name: "Caption",
    axis: "Round 1's pick, as it was: “Filtered by Type, Identity +3”, and the ledger pops out below as a card of its own",
    css: caption("caption"),
  },
  {
    key: "hushed",
    name: "Hushed",
    axis: "Less said: just “Type, Identity +3”, a size smaller, all in the label gray, so the bar's own words stay the loudest thing",
    css: `${caption("hushed")}
${S("hushed")} ${LINE} ${QUIET} { display: none; }
${S("hushed")} ${LINE} { font-size: 0.8125rem; color: var(--sb-line-label); }`,
  },
  {
    key: "beneath",
    name: "Beneath",
    axis: "The caption under the round button with the count, right-aligned, read as that button's; the ledger pops out from there",
    css: `${caption("beneath", { side: "right", origin: "calc(100% - 24px) 0" })}
${S("beneath")} ${WORDS} { margin-inline-start: auto; }`,
  },
  {
    key: "wrap",
    name: "Wrap",
    axis: "Opened, the card comes up behind the caption, so the words become its top line, headed “Filters”, with the ledger under them",
    css: `${caption("wrap", { origin: "14px 22px" })}
/* Here the heading swaps in, as on the line now. */
${S("wrap")} ${HEADING} { display: revert; }
${S("wrap")} ${LINE}[data-open] :is(${WORDS}, ${MORE}) { opacity: 0; filter: blur(2px); }
${S("wrap")} ${DRAWER} { top: 0; }
${S("wrap")} ${PANEL} { padding-top: 44px; }
/* The arrow goes to the card's right end, as the card comes, and back. */
${S("wrap")} ${CHEVRON} { translate: 0 0; transition: transform 200ms ${OUT}, translate 160ms ${OUT}; }
${S("wrap")} ${LINE}[data-open] ${CHEVRON} { translate: var(--chip-rest) 0; transition: transform 200ms ${OUT}, translate 200ms ${OUT}; }
${S("wrap")} ${LINE}[data-open] { clip-path: inset(0 0 0 0 round 22px); }
${S("wrap")} ${LINE}[data-snap] ${CHEVRON}, ${S("wrap")} ${CHEVRON}[data-snap] { transition: none; }
@media (prefers-reduced-motion: reduce) { ${S("wrap")} ${CHEVRON} { transition: none; } }`,
  },
];
