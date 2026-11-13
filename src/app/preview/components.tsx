import type { ReactNode } from "react";
import { SearchBarFrame } from "./SearchBarFrame";
import { LONGEST_NAME, filterSet } from "./search-bar-samples";

/** One component on /preview: every state it has, for Ronny's check before he approves it. */
export interface PreviewComponent {
  /** As in DESIGN.md § Components, e.g. "Search bar". */
  name: string;
  /** Where it stands, e.g. "kept Nov 9 · not approved yet" or "approved Nov 12". */
  status: string;
  /** What the frames leave out, and why. */
  note?: string;
  /**
   * Which colour roles (tokens.css, without `--color-`) each part uses. Keep it
   * in step with the list at the top of the component's stylesheet.
   */
  roles?: { part: string; roles: string[] }[];
  /** One frame each; `height` makes room for something that floats over the page. */
  states: { label: string; height?: number; render: () => ReactNode }[];
}

/** In DESIGN.md's order; a component is added when Ronny keeps a version of it. */
export const previewComponents: PreviewComponent[] = [
  {
    name: "Search bar",
    status: "kept Nov 9 · not approved yet",
    note: "Every frame is live: type, clear, open the ledger, clear the filters and undo. “Search cards” goes and comes with the text, without moving; after the clear button it fades back in. The round button turns a frame's sample filters off and on. Colour is in two small places: the caret and the filter count. The outline while typing is a neutral gray. The bar has no loading, empty or error state of its own; those belong to autocomplete and the status panel.",
    roles: [
      { part: "The page", roles: ["bg"] },
      { part: "The bar, the round button", roles: ["surface"] },
      { part: "A pressed round button", roles: ["surface-raised"] },
      {
        part: "Typed text; the line's field names and “+3”; ledger values; “Clear filters”; “Undo”",
        roles: ["text"],
      },
      {
        part: "Placeholder; “Filtered by” and the ledger's field names; AND / OR / NOT; “Filters cleared”; magnifier, deck cards and the other icons",
        roles: ["text-muted"],
      },
      { part: "Outline while typing; the outline of a focused button", roles: ["focus"] },
      { part: "Caret", roles: ["primary-bright"] },
      {
        part: "Filter count: the dot, and its number",
        roles: ["primary-bright", "on-primary-bright"],
      },
      { part: "Found card", roles: ["accent"] },
      { part: "Ledger panel, its edge, its shadow", roles: ["surface-raised", "border", "shadow"] },
    ],
    states: [
      { label: "Empty", render: () => <SearchBarFrame /> },
      {
        label: "Typing (ring drawn; tap any bar for the real thing)",
        render: () => <SearchBarFrame text="Sol" show="focused" />,
      },
      {
        label: "Typing, with a match (ring drawn)",
        render: () => <SearchBarFrame text="Sol" status="found" show="focused" />,
      },
      { label: "Typed, nothing found", render: () => <SearchBarFrame text="Sol Ring" /> },
      {
        label: "Searching (the deck shuffles)",
        render: () => <SearchBarFrame text="Sol Ring" status="searching" />,
      },
      { label: "Found", render: () => <SearchBarFrame text="Sol Ring" status="found" /> },
      {
        label: "Round button pressed (drawn)",
        render: () => <SearchBarFrame text="Sol Ring" show="pressed" />,
      },
      { label: "Longest card name", render: () => <SearchBarFrame text={LONGEST_NAME} /> },
      {
        label: "One filter",
        render: () => (
          <SearchBarFrame
            text="Sol Ring"
            status="found"
            filters={filterSet("simple").slice(0, 1)}
          />
        ),
      },
      {
        label: "Five filters",
        render: () => (
          <SearchBarFrame text="Sol Ring" status="found" filters={filterSet("and-or")} />
        ),
      },
      {
        label: "Fifteen filters, a long first row",
        render: () => <SearchBarFrame filters={filterSet("stress")} />,
      },
      {
        label: "Ledger open (pinned)",
        height: 330,
        render: () => (
          <SearchBarFrame text="Sol Ring" status="found" filters={filterSet("and-or")} ledgerOpen />
        ),
      },
      {
        label: "Filters cleared (pinned; in use it leaves after 8 seconds)",
        render: () => (
          <SearchBarFrame
            text="Sol Ring"
            status="found"
            filters={filterSet("and-or")}
            show="cleared"
          />
        ),
      },
      {
        label: "Ledger open, long and complex (pinned; it scrolls)",
        height: 500,
        render: () => <SearchBarFrame filters={filterSet("stress")} ledgerOpen />,
      },
    ],
  },
];
