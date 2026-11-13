import bar from "@/components/search-bar/search-bar.module.css";

// The ledger's line under the bar, shut (Ronny, Nov 13: "I don't like how it
// spans the entire screen. The panel is fine, but the button itself I am not
// convinced of"). Each version restyles the real line, scoped to the phone's
// data-version, so the bar's code is untouched. The harness measures how wide
// the line's own words are (--chip-w, from its left padding to the arrow's
// end) and what is left of the row (--chip-rest).

const S = (key: string) => `[data-version="${key}"]`;
const LINE = `.${bar.line}`;
const WORDS = `.${bar.lineWords}`;
const MORE = `.${bar.more}`;
const HEADING = `.${bar.heading}`;
const CHEVRON = `.${bar.chevron}`;
const CARD = `.${bar.card}`;
const DRAWER = `.${bar.drawer}`;
const PANEL = `.${bar.panel}`;

export type Version = { key: string; name: string; axis: string; css: string };

/** The strong ease-out the bar uses for what grows. */
const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

/**
 * A line as wide as its words that grows into the card's top when opened,
 * and shrinks back once the panel is up. `side` is where it sits. Its clip
 * is also what can be pressed, so the row beside it isn't a button.
 */
function grows(key: string, side: "left" | "right") {
  const v = S(key);
  const shut =
    side === "left"
      ? "inset(0 calc(100% - var(--chip-w)) 0 0 round 22px)"
      : "inset(0 0 0 calc(100% - var(--chip-w)) round 22px)";
  return `
${v} ${LINE} {
  clip-path: ${shut};
  /* Shutting: it narrows once the panel is back up (240ms). */
  transition: opacity 200ms ${OUT}, transform 200ms ${OUT}, clip-path 220ms ${OUT} 220ms;
}
${v} ${LINE}[data-open] {
  clip-path: inset(0 0 0 0 round 22px);
  /* Opening: it widens first, then the panel slides out from behind it. */
  transition: opacity 200ms ${OUT}, transform 200ms ${OUT}, clip-path 200ms ${OUT};
}
${v} ${LINE}[data-snap] { transition: none; }
${v} ${PANEL} { transition-delay: 160ms; }
${v} ${PANEL}[data-leaving] { transition-delay: 0ms; }
/* The arrow turns with the panel: after the widening opening, at once closing. */
${v} ${CHEVRON}[data-turned] { transition-delay: 160ms; }
/* A focus ring inside the clip, which would cut an outline off. */
${v} ${LINE}:focus-visible { outline: none; }
${v} ${LINE}:focus-visible::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit;
  box-shadow: inset 0 0 0 2px var(--sb-focus); pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  ${v} ${LINE}, ${v} ${LINE}[data-open] { transition: opacity 200ms ${OUT}; }
  ${v} ${PANEL} { transition-delay: 0ms; }
}`;
}

export const VERSIONS: Version[] = [
  {
    key: "chip",
    name: "Chip",
    axis: "As wide as its words, under the bar's left end; opened, it widens into the card's top and the panel slides out",
    css: `${grows("chip", "left")}
${S("chip")} ${CHEVRON} { margin-inline-start: 0; translate: 0 0; transition: transform 240ms var(--sb-gentle), translate 220ms ${OUT} 220ms; }
/* The arrow rides the card's right end as it widens, then turns. */
${S("chip")} ${LINE}[data-open] ${CHEVRON} { translate: var(--chip-rest) 0; transition: transform var(--sb-ledger-open) var(--sb-gentle) 160ms, translate 200ms ${OUT}; }
${S("chip")} ${LINE}[data-snap] ${CHEVRON}, ${S("chip")} ${CHEVRON}[data-snap] { transition: none; }
@media (prefers-reduced-motion: reduce) { ${S("chip")} ${CHEVRON} { transition: none; } }`,
  },
  {
    key: "corner",
    name: "Corner",
    axis: "As wide as its words, under the round button with the count, so it reads as that button's; it widens leftwards into the card",
    css: `${grows("corner", "right")}
${S("corner")} ${WORDS} { margin-inline-start: auto; }
${S("corner")} ${CHEVRON} { margin-inline-start: 0; }`,
  },
  {
    key: "caption",
    name: "Caption",
    axis: "No card at all: quiet words under the bar; the ledger is its own card, popping out below them",
    css: `
${S("caption")} ${LINE} {
  clip-path: inset(0 calc(100% - var(--chip-w)) 0 0 round 22px);
}
${S("caption")} ${LINE}:not(:active)::before { background: transparent; }
${S("caption")} ${CHEVRON} { margin-inline-start: 0; transition-duration: 200ms; }
${S("caption")} ${CHEVRON}[data-turned] { transition: transform 200ms ${OUT}; }
${S("caption")} ${CHEVRON}[data-snap] { transition: none; }
/* The words stay; there is no heading to swap to. */
${S("caption")} ${HEADING} { display: none; }
${S("caption")} ${LINE}[data-open] :is(${WORDS}, ${MORE}) { opacity: 1; filter: none; }
/* No shared outline: the words would get one too. The panel has its own. */
${S("caption")} ${CARD} { filter: none; }
${S("caption")} ${DRAWER} { top: 48px; clip-path: none; }
${S("caption")} ${PANEL} {
  padding-top: 12px;
  border-radius: 22px;
  box-shadow: inset 0 0 0 1px var(--sb-panel-edge);
  transform-origin: 14px 0;
  transition: opacity 180ms ${OUT}, transform 200ms ${OUT};
}
@starting-style {
  ${S("caption")} ${PANEL} { opacity: 0; transform: translateY(-4px) scale(0.97); }
}
${S("caption")} ${PANEL}[data-leaving] {
  opacity: 0; transform: translateY(-4px) scale(0.97);
  transition: opacity 140ms ${OUT}, transform 140ms ${OUT};
}
${S("caption")} ${PANEL}[data-snap] { transition: none; }
${S("caption")} ${LINE}:focus-visible { outline: none; }
${S("caption")} ${LINE}:focus-visible::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit;
  box-shadow: inset 0 0 0 2px var(--sb-focus); pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  ${S("caption")} ${PANEL}, ${S("caption")} ${PANEL}[data-leaving] { transform: none; transition: opacity 150ms ease-out; }
  @starting-style { ${S("caption")} ${PANEL} { transform: none; } }
}`,
  },
  {
    key: "now",
    name: "Now",
    axis: "The line as it is: the whole width of the row",
    css: "",
  },
];
