import bar from "@/components/search-bar/search-bar.module.css";

// The four versions of the ledger panel (the filters under the search bar,
// opened from the line). Each is a stylesheet over the real search bar's own
// class names, scoped to the phone's data-version, so the bar's code is
// untouched. Now is the panel as it is.

const P = `.${bar.panel}`;
const L = `.${bar.line}`;
const LEDGER = `.${bar.ledger}`;
const ROW = `.${bar.ledgerRow}`;
const FOOT = `.${bar.foot}`;
const OPEN_LINE = `${L}[aria-expanded="true"]`;

export type Version = { key: string; name: string; axis: string; css: string };

const scope = (key: string) => `[data-version="${key}"]`;

/**
 * Attached: the open line and the panel are one surface. The line takes the
 * panel's ground and edge, the panel hangs from it with no gap, and it rolls
 * down out of the line (a clip, so the words never scale) in 220ms; it rolls
 * back up in the bar's 120ms.
 */
function attached(): string {
  const S = scope("attached");
  const edge = "var(--sb-panel-edge)";
  return `
${S} ${L} {
  transition: opacity 200ms var(--sb-ease-out), transform 200ms var(--sb-ease-out),
    background-color 120ms ease-out, border-radius 120ms ease-out, box-shadow 120ms ease-out;
}
${S} ${OPEN_LINE} {
  background: var(--sb-panel);
  border-radius: 16px 16px 0 0;
  box-shadow: inset 0 1px 0 ${edge}, inset 1px 0 0 ${edge}, inset -1px 0 0 ${edge};
  transition-duration: 200ms, 200ms, 180ms, 180ms, 180ms;
}
${S} ${P} {
  top: 100%;
  border-top: 0;
  border-radius: 0 0 16px 16px;
  transform: none;
  clip-path: inset(0 -40px -48px -40px);
  transition: clip-path 220ms var(--sb-ease-out), opacity 120ms ease-out;
}
${S} ${P}::before {
  content: "";
  position: absolute;
  top: 0;
  left: 14px;
  right: 14px;
  border-top: 1px solid ${edge};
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
 * Arrow: a popover tied to the arrow that opened it. A small notch
 * points up at the arrow, and the panel grows out of that point (from 92%) in
 * 200ms; it shrinks back into it in 120ms.
 */
function fromArrow(): string {
  const S = scope("from-arrow");
  return `
${S} ${P} {
  top: calc(100% + 8px);
  transform-origin: calc(100% - 24px) -6px;
  transition: opacity 200ms var(--sb-ease-out), transform 200ms var(--sb-ease-out);
}
${S} ${P}::before {
  content: "";
  position: absolute;
  top: -7px;
  right: 18px;
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  background: var(--sb-panel);
  border-top: 1px solid var(--sb-panel-edge);
  border-left: 1px solid var(--sb-panel-edge);
  border-top-left-radius: 3px;
  transform: rotate(45deg);
}
@starting-style { ${S} ${P} { opacity: 0; transform: scale(0.92); } }
${S} ${P}[data-leaving] {
  opacity: 0;
  transform: scale(0.96);
  transition-duration: var(--sb-leave);
}
@media (prefers-reduced-motion: reduce) {
  ${S} ${P}, ${S} ${P}[data-leaving] { transform: none; }
  @starting-style { ${S} ${P} { transform: none; } }
}`;
}

/**
 * Rows: a ruled ledger, a hairline between rows and room to read. The panel
 * itself only fades in (120ms, no growing); the rows come in one after
 * another, each dropping 4px, 30ms apart, the last no later than 150ms in.
 * Closing, everything fades together in 120ms.
 */
function rows(): string {
  const S = scope("rows");
  const delays = [0, 30, 60, 90, 120, 150]
    .map(
      (ms, i) =>
        `${S} ${P}:not([data-leaving]) ${ROW}:nth-child(${i + 1}) > * { animation-delay: ${ms}ms; }`,
    )
    .join("\n");
  return `
@keyframes ledger-row-in {
  from { opacity: 0; transform: translateY(-4px); }
}
${S} ${P} {
  transform: none;
  transition: opacity 120ms ease-out;
}
@starting-style { ${S} ${P} { opacity: 0; transform: none; } }
${S} ${P}[data-leaving] { transform: none; }
${S} ${LEDGER} { column-gap: 0; row-gap: 0; }
${S} ${LEDGER} dt, ${S} ${LEDGER} dd { padding: 9px 0; }
${S} ${LEDGER} dd { padding-left: 14px; }
${S} ${ROW} + ${ROW} > * { border-top: 1px solid var(--sb-panel-edge); }
${S} ${ROW}:first-child > * { padding-top: 0; }
${S} ${P}:not([data-leaving]) ${ROW} > *,
${S} ${P}:not([data-leaving]) ${FOOT} {
  animation: ledger-row-in 200ms var(--sb-ease-out) both;
  animation-delay: 150ms;
}
${delays}
${S} ${P}:not([data-leaving]) ${FOOT} { animation-delay: 150ms; }
@media (prefers-reduced-motion: reduce) {
  ${S} ${P}:not([data-leaving]) ${ROW} > *,
  ${S} ${P}:not([data-leaving]) ${FOOT} { animation: none; }
}`;
}

export const VERSIONS: Version[] = [
  {
    key: "now",
    name: "Now",
    axis: "A floating card that grows from 96% at the line's left corner",
    css: "",
  },
  {
    key: "attached",
    name: "Attached",
    axis: "The line and the panel are one surface; it rolls down out of the line",
    css: attached(),
  },
  {
    key: "from-arrow",
    name: "Arrow",
    axis: "A popover with a notch at the arrow, growing out of it",
    css: fromArrow(),
  },
  {
    key: "rows",
    name: "Rows",
    axis: "A ruled ledger; the panel fades, the rows arrive one by one",
    css: rows(),
  },
];
