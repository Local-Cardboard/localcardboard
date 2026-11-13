import bar from "@/components/search-bar/search-bar.module.css";

// The ledger panel (the filters under the search bar, opened from the line),
// round 2: riffs on Attached, round 1's closest (Ronny: "close but not there
// yet"). Each riff changes one thing about it. Each is a stylesheet over the
// real search bar's own class names, scoped to the phone's data-version, so
// the bar's code is untouched.
//
// Round 1 was Now (a floating card growing from 96%), Attached, From the
// arrow (a popover with a notch, growing out of the arrow) and Rows (a ruled
// ledger whose rows arrive one by one).

const P = `.${bar.panel}`;
const L = `.${bar.line}`;
const BODY = `.${bar.body}`;
const WORDS = `.${bar.lineWords}`;
const MORE = `.${bar.more}`;
const FOOT = `.${bar.foot}`;
const OPEN_LINE = `${L}[aria-expanded="true"]`;

export type Version = { key: string; name: string; axis: string; css: string };

const scope = (key: string) => `[data-version="${key}"]`;

/**
 * Attached: the open line and the panel are one surface. The line takes the
 * panel's ground and edge, the panel hangs from it with no gap, and it rolls
 * down out of the line (a clip, so the words never scale) in 220ms; it rolls
 * back up in the bar's 120ms. The riffs below start from this.
 */
function attached(
  key: string,
  { ground = "var(--sb-panel)", edge = "var(--sb-panel-edge)", shadow = true, divider = true } = {},
): string {
  const S = scope(key);
  return `
${S} ${L} {
  transition: opacity 200ms var(--sb-ease-out), transform 200ms var(--sb-ease-out),
    background-color 120ms ease-out, border-radius 120ms ease-out, box-shadow 120ms ease-out;
}
${S} ${OPEN_LINE} {
  background: ${ground};
  border-radius: 16px 16px 0 0;
  box-shadow: inset 0 1px 0 ${edge}, inset 1px 0 0 ${edge}, inset -1px 0 0 ${edge};
  transition-duration: 200ms, 200ms, 180ms, 180ms, 180ms;
}
${S} ${P} {
  top: 100%;
  border-color: ${edge};
  border-top: 0;
  border-radius: 0 0 16px 16px;
  background: ${ground};
  ${shadow ? "" : "box-shadow: none;"}
  transform: none;
  clip-path: inset(0 -40px -48px -40px);
  transition: clip-path 220ms var(--sb-ease-out), opacity 120ms ease-out;
}
${
  divider
    ? `${S} ${P}::before {
  content: "";
  position: absolute;
  top: 0;
  left: 14px;
  right: 14px;
  border-top: 1px solid ${edge};
}`
    : ""
}
@starting-style { ${S} ${P} { opacity: 1; transform: none; clip-path: inset(0 -40px 100% -40px); } }
${S} ${P}[data-leaving] {
  opacity: 1;
  transform: none;
  clip-path: inset(0 -40px 100% -40px);
  transition: clip-path var(--sb-leave) var(--sb-ease-out);
}
@media (prefers-reduced-motion: reduce) {
  ${S} ${P}, ${S} ${P}[data-leaving] { clip-path: none; transition: opacity 150ms ease-out; }
  ${S} ${P}[data-leaving] { opacity: 0; }
  @starting-style { ${S} ${P} { clip-path: none; opacity: 0; } }
}`;
}

/**
 * Seamless: nothing said twice. Open, the line's summary ("Type: Creature AND
 * Legendary +4 more", the ledger's own first row) fades out and a quiet
 * "Filters" heading fades in where it was; no hairline between them, so the
 * line reads as the ledger's title. Shut, the summary comes back.
 */
function seamless(): string {
  const S = scope("seamless");
  return `${attached("seamless", { divider: false })}
${S} ${L} { position: relative; }
${S} ${L} :is(${WORDS}, ${MORE}) { transition: opacity 120ms ease-out; }
${S} ${OPEN_LINE} :is(${WORDS}, ${MORE}) { opacity: 0; transition-duration: 150ms; }
${S} ${L}::before {
  content: "Filters";
  position: absolute;
  left: 14px;
  color: var(--sb-line-label);
  font-weight: 600;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease-out;
}
${S} ${OPEN_LINE}::before { opacity: 1; transition-duration: 150ms; }
${S} ${BODY} { padding-top: 2px; }`;
}

/**
 * Settle: the same look, a softer opening. The words don't wait to be
 * uncovered by the edge, sliced: they fade in and drop 6px into place just
 * behind it (40ms later, 200ms). Shut, the words fade first (80ms), while the
 * panel rolls up.
 */
function settle(): string {
  const S = scope("settle");
  return `${attached("settle")}
${S} ${P} :is(${BODY}, ${FOOT}) {
  transition: opacity 200ms var(--sb-ease-out) 40ms, transform 200ms var(--sb-ease-out) 40ms;
}
@starting-style { ${S} ${P} :is(${BODY}, ${FOOT}) { opacity: 0; transform: translateY(-6px); } }
${S} ${P}[data-leaving] :is(${BODY}, ${FOOT}) {
  opacity: 0;
  transition: opacity 80ms ease-out;
}
@media (prefers-reduced-motion: reduce) {
  ${S} ${P} :is(${BODY}, ${FOOT}) { transition: none; }
  @starting-style { ${S} ${P} :is(${BODY}, ${FOOT}) { opacity: 1; transform: none; } }
}`;
}

/**
 * Outline: the lightest. The same one surface, drawn as an edge on the page's
 * own black: no lighter ground and no shadow, a drawer opened in the page
 * rather than a card laid over it. The edge is the strong one (3:1 on the
 * page) so it still holds against the shelf below.
 */
function outline(): string {
  return attached("outline", {
    ground: "var(--color-bg)",
    edge: "var(--color-border-strong)",
    shadow: false,
  });
}

export const VERSIONS: Version[] = [
  {
    key: "attached",
    name: "Attached",
    axis: "Round 1: the line and the panel are one surface; it rolls down out of the line",
    css: attached("attached"),
  },
  {
    key: "seamless",
    name: "Seamless",
    axis: 'Nothing said twice: the open line becomes a quiet "Filters" heading',
    css: seamless(),
  },
  {
    key: "settle",
    name: "Settle",
    axis: "The words fade and drop into place behind the rolling edge",
    css: settle(),
  },
  {
    key: "outline",
    name: "Outline",
    axis: "An edge on the page's black: no lighter ground, no shadow",
    css: outline(),
  },
];
