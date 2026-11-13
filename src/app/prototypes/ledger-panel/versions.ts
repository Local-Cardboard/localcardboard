import bar from "@/components/search-bar/search-bar.module.css";

// The ledger panel (the filters under the search bar, opened from the line),
// round 3: Attached and Seamless from round 2, and Card at two paces, after the
// activity dropdown Ronny brought. Round 2 riffed on Attached, round 1's
// closest (Ronny: "close but not there yet"), each riff changing one thing:
// Seamless, Settle (the words drop in behind the rolling edge) and Outline (an
// edge on the page's black, no fill or shadow). Each is a stylesheet over the
// real search bar's own class names, scoped to the phone's data-version, so
// the bar's code is untouched.
//
// Round 1 was Now (a floating card growing from 96%), Attached, From the
// arrow (a popover with a notch, growing out of the arrow) and Rows (a ruled
// ledger whose rows arrive one by one).

const P = `.${bar.panel}`;
const L = `.${bar.line}`;
const BODY = `.${bar.body}`;
const ROW = `.${bar.ledgerRow}`;
const CHEV = `.${bar.chevron}`;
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
 * The open line's summary gives way to a "Filters" heading, one after the
 * other: the summary is gone (80ms) before the heading comes (150ms), and on
 * closing the heading goes (60ms) before the summary comes back, so the two
 * are never seen on top of each other. Closing fits the bar's 120ms.
 */
const headingSwap = (S: string) => `
${S} ${L} { position: relative; }
${S} ${L} :is(${WORDS}, ${MORE}) { transition: opacity 60ms ease-out 60ms; }
${S} ${OPEN_LINE} :is(${WORDS}, ${MORE}) { opacity: 0; transition: opacity 80ms ease-out; }
${S} ${L}::before {
  content: "Filters";
  position: absolute;
  left: 14px;
  color: var(--sb-line-label);
  font-weight: 600;
  opacity: 0;
  pointer-events: none;
  transition: opacity 60ms ease-out;
}
${S} ${OPEN_LINE}::before { opacity: 1; transition: opacity 150ms ease-out 80ms; }`;

/**
 * Seamless: nothing said twice. Open, the line's summary ("Type: Creature AND
 * Legendary +4 more", the ledger's own first row) fades out and a quiet
 * "Filters" heading fades in where it was; no hairline between them, so the
 * line reads as the ledger's title. Shut, the summary comes back.
 */
function seamless(): string {
  const S = scope("seamless");
  return `${attached("seamless", { divider: false })}
${headingSwap(S)}
${S} ${BODY} { padding-top: 2px; }`;
}

/**
 * Card: after the activity dropdown Ronny brought (21st.dev, Nov 13). The
 * line is a card even when shut; opening, it turns into the ledger's heading
 * ("Filters", the summary folding away as the dropdown's subtitle does), its
 * corners round further, and the card grows down out of it while the rows
 * rise into place one after another. Two paces of the same thing: the
 * reference's own (500ms on its ease-in-out, rows 16px and 75ms apart) and
 * the house's (260ms on the strong ease-out, rows 8px and 30ms apart).
 * Closing is the bar's 120ms either way, line and arrow too: the bar takes
 * the panel out then.
 */
function card(
  key: string,
  {
    ms,
    ease,
    rowMs,
    rise,
    stagger,
  }: { ms: number; ease: string; rowMs: number; rise: number; stagger: number },
): string {
  const S = scope(key);
  const items = `:is(${ROW} > *, ${FOOT})`;
  const delays = Array.from(
    { length: 8 },
    (_, i) => `${S} ${P} ${ROW}:nth-child(${i + 1}) > * { transition-delay: ${i * stagger}ms; }`,
  ).join("\n");
  return `
${S} ${L} {
  position: relative;
  background: var(--sb-bar);
  border-radius: 16px;
  transition: opacity 200ms var(--sb-ease-out), transform 200ms var(--sb-ease-out),
    background-color var(--sb-leave) ease-out, border-radius var(--sb-leave) ease-out;
}
${S} ${OPEN_LINE} {
  background: var(--sb-panel);
  border-radius: 24px 24px 0 0;
  transition-duration: 200ms, 200ms, ${ms}ms, ${ms}ms;
  transition-timing-function: var(--sb-ease-out), var(--sb-ease-out), ${ease}, ${ease};
}
${headingSwap(S)}
${S} ${CHEV} { transition: transform var(--sb-leave) var(--sb-ease-out); }
${S} ${CHEV}[data-turned] { transition: transform ${ms}ms ${ease}; }
${S} ${CHEV}[data-snap] { transition: none; }
${S} ${P} {
  top: 100%;
  border: 0;
  border-radius: 0 0 24px 24px;
  transform: none;
  clip-path: inset(0 -40px -48px -40px);
  transition: clip-path ${ms}ms ${ease}, opacity ${ms}ms ${ease};
}
@starting-style { ${S} ${P} { opacity: 0; transform: none; clip-path: inset(0 -40px 100% -40px); } }
${S} ${P}[data-leaving] {
  opacity: 0;
  transform: none;
  clip-path: inset(0 -40px 100% -40px);
  transition: clip-path var(--sb-leave) var(--sb-ease-out), opacity var(--sb-leave) ease-out;
}
${S} ${BODY} { padding-top: 2px; }
${S} ${P} ${items} { transition: opacity ${rowMs}ms ${ease}, transform ${rowMs}ms ${ease}; }
@starting-style { ${S} ${P} ${items} { opacity: 0; transform: translateY(${rise}px); } }
${delays}
${S} ${P} ${FOOT} { transition-delay: ${5 * stagger}ms; }
@media (prefers-reduced-motion: reduce) {
  ${S} ${P}, ${S} ${P}[data-leaving] { clip-path: none; }
  ${S} ${P} ${ROW}:nth-child(n) > *, ${S} ${P} ${FOOT} { transition-delay: 0ms; }
  @starting-style {
    ${S} ${P} { clip-path: none; }
    ${S} ${P} ${items} { transform: none; }
  }
}`;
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
    key: "card",
    name: "Card",
    axis: "The activity dropdown at its own pace: 500ms, rows 75ms apart",
    css: card("card", {
      ms: 500,
      ease: "cubic-bezier(0.4, 0, 0.2, 1)",
      rowMs: 500,
      rise: 16,
      stagger: 75,
    }),
  },
  {
    key: "card-quick",
    name: "Card, quick",
    axis: "The same card at the house pace: 260ms, rows 30ms apart",
    css: card("card-quick", {
      ms: 260,
      ease: "var(--sb-ease-out)",
      rowMs: 220,
      rise: 8,
      stagger: 30,
    }),
  },
];
