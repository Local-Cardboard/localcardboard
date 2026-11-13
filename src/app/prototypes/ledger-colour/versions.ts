import bar from "@/components/search-bar/search-bar.module.css";

// The ledger's colour (council, Nov 13, 2026, on Ronny's "the gray doesn't
// really match our color scheme"). Each version sets the card's ground, the
// line's face and the panel, both read from the bar's --sb-panel, scoped to
// the phone's data-version, so the bar's code is untouched. Now is the card as
// it is. The gap above the line is a separate toggle (data-gap).

const L = `.${bar.line}`;
const P = `.${bar.panel}`;
const UNDER = `.${bar.under}`;
const SEARCH = `.${bar.search}`;

export type Version = { key: string; name: string; axis: string; css: string };

const scope = (key: string) => `[data-version="${key}"]`;

/** A 1px edge around the open card, so a ground as dark as the bar still stands off the page. */
const edge = (S: string, colour: string) => `
${S} ${L}::before {
  box-shadow: inset 0 1px 0 ${colour}, inset 1px 0 0 ${colour}, inset -1px 0 0 ${colour};
}
${S} ${P} {
  box-shadow: inset 1px 0 0 ${colour}, inset -1px 0 0 ${colour}, inset 0 -1px 0 ${colour},
    0 12px 32px var(--sb-shadow);
}`;

const ground = (key: string, colour: string, withEdge = "") => {
  const S = scope(key);
  return `${S} ${SEARCH} { --sb-panel: ${colour}; }${withEdge ? edge(S, withEdge) : ""}`;
};

export const VERSIONS: Version[] = [
  {
    key: "now",
    name: "Now",
    axis: "Neutral 900, the panel gray, one step lighter than the bar",
    css: "",
  },
  {
    key: "bar",
    name: "Bar",
    axis: "Neutral 950, the search bar's own ground, with a 1px Neutral 800 edge (all three's pick)",
    css: ground("bar", "var(--color-surface)", "var(--color-border)"),
  },
  {
    key: "warm",
    name: "Warm",
    axis: "Amber 950, a brown-black as dark as the bar, with the same edge (Opus, Argon)",
    css: ground("warm", "var(--color-amber-950)", "var(--color-border)"),
  },
  {
    key: "brown",
    name: "Brown",
    axis: "Brown, the palette's own #542403, as the whole card (Opus, Argon)",
    css: ground("brown", "var(--color-brown)"),
  },
];

/** The gap between the bar and the line: 2px now, 8px (the bar's own gap to the round button) proposed. */
export const GAP_CSS = `[data-gap="8"] ${UNDER} { margin-top: 8px; }`;
