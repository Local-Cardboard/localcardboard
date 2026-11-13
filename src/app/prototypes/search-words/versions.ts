import bar from "@/components/search-bar/search-bar.module.css";

// The four versions of "Search cards" leaving and coming back (council round 1,
// Nov 13, 2026). Each is a stylesheet over the real search bar's own class
// names, scoped to the phone's data-version, so the bar's code is untouched.
// Now is the bar as it is; the other three are the council's fixes.

const W = `.${bar.words}`;
const C = `.${bar.clear}`;

export type Version = { key: string; name: string; axis: string; css: string };

const scope = (key: string) => `[data-version="${key}"]`;

/** Gentle (Opus): the same clocks and 15px, on a curve that spreads the step. */
function gentle(): string {
  const S = scope("gentle");
  const E = "cubic-bezier(0.25, 0.46, 0.45, 0.94)";
  return `
${S} ${W} { transition: opacity 250ms ${E}, transform 250ms ${E}; }
${S} ${W}[data-leaving] { transition: opacity 180ms ${E}, transform 180ms ${E}; }
@media (prefers-reduced-motion: reduce) {
  ${S} ${W}, ${S} ${W}[data-leaving] { transition-property: opacity; }
}`;
}

/**
 * Hold + blur (Argon): the words hold their strength for 50ms while they start
 * to rise and soften, so the letter and the words never sit sharp on top of
 * each other. 220ms out; the clear button arrives on the same 220ms.
 * The bar unmounts the words at its WORDS_MS (180ms), when they are under 4%
 * strength; the version would set it to 220.
 */
function holdBlur(): string {
  const S = scope("hold-blur");
  return `
${S} ${W} {
  filter: blur(0);
  transition: opacity 250ms ease-out, transform 250ms var(--sb-ease-out), filter 200ms ease-out;
}
${S} ${W}[data-leaving] {
  filter: blur(2px);
  transition:
    transform 220ms cubic-bezier(0.22, 0.61, 0.36, 1),
    opacity 170ms ease-out 50ms,
    filter 170ms ease-out;
}
@starting-style { ${S} ${W}[data-returning] { filter: blur(2px); } }
${S} ${C}[data-shown] { transition: opacity 220ms ease-out, transform 220ms var(--sb-ease-out); }
@media (prefers-reduced-motion: reduce) {
  ${S} ${W} { filter: none; transition: opacity 250ms ease-out; }
  ${S} ${W}[data-leaving] { filter: none; transition: opacity 170ms ease-out 50ms; }
  @starting-style { ${S} ${W}[data-returning] { filter: none; } }
}`;
}

/**
 * Instant (Sol): typing, pasting and deleting never move the words; they go
 * and come in the same frame as the text. Only the clear button, a press
 * rather than a key, brings them back with a 150ms fade (no rise). The
 * harness sets data-via="clear" on the phone for that press.
 */
function instant(): string {
  const S = scope("instant");
  return `
${S} ${W}, ${S} ${W}[data-leaving] { transition: none; }
${S}[data-via="clear"] ${W} { transition: opacity 150ms var(--sb-ease-out); }
@starting-style { ${S}[data-via="clear"] ${W}[data-returning] { opacity: 0; transform: none; } }`;
}

export const VERSIONS: Version[] = [
  {
    key: "now",
    name: "Now",
    axis: "As it is: 180ms out, 250ms back, strong ease-out",
    css: "",
  },
  {
    key: "gentle",
    name: "Gentle",
    axis: "Same clocks, gentler curve",
    css: gentle(),
  },
  {
    key: "hold-blur",
    name: "Hold + blur",
    axis: "Words hold, then soften as they rise",
    css: holdBlur(),
  },
  {
    key: "instant",
    name: "Instant",
    axis: "No motion for keys; a fade for the clear button",
    css: instant(),
  },
];
