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
  /** One frame each; `height` makes room for something that floats over the page. */
  states: { label: string; height?: number; render: () => ReactNode }[];
}

/** In DESIGN.md's order; a component is added when Ronny keeps a version of it. */
export const previewComponents: PreviewComponent[] = [
  {
    name: "Search bar",
    status: "kept Nov 9 · not approved yet",
    note: "Every frame is live: type, clear, open the ledger. The round button turns a frame's sample filters off and on. The bar has no loading, empty or error state of its own; those belong to autocomplete and the status panel.",
    states: [
      { label: "Empty", render: () => <SearchBarFrame /> },
      { label: "Typed", render: () => <SearchBarFrame text="Sol Ring" /> },
      {
        label: "Focused (drawn; tap any bar for the real thing)",
        render: () => <SearchBarFrame text="Sol Ring" show="focused" />,
      },
      {
        label: "Round button pressed (drawn)",
        render: () => <SearchBarFrame text="Sol Ring" show="pressed" />,
      },
      { label: "Longest card name", render: () => <SearchBarFrame text={LONGEST_NAME} /> },
      {
        label: "One filter",
        render: () => <SearchBarFrame text="Sol Ring" filters={filterSet("simple").slice(0, 1)} />,
      },
      {
        label: "Five filters",
        render: () => <SearchBarFrame text="Sol Ring" filters={filterSet("and-or")} />,
      },
      {
        label: "Fifteen filters, a long first row",
        render: () => <SearchBarFrame filters={filterSet("stress")} />,
      },
      {
        label: "Ledger open (pinned)",
        height: 330,
        render: () => <SearchBarFrame text="Sol Ring" filters={filterSet("and-or")} ledgerOpen />,
      },
      {
        label: "Ledger open, long and complex (pinned; it scrolls)",
        height: 500,
        render: () => <SearchBarFrame filters={filterSet("stress")} ledgerOpen />,
      },
    ],
  },
];
