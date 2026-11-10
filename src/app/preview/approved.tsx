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
  /**
   * Draw every frame twice, "Before" beside "After". The before values are the
   * `.before` rules in preview.module.css; take both away once Ronny has compared.
   */
  before?: boolean;
  /** One frame each; `height` makes room for something that floats over the page. */
  states: { label: string; height?: number; render: () => ReactNode }[];
}

/** In DESIGN.md's order; a component is added when Ronny keeps a version of it. */
export const previewComponents: PreviewComponent[] = [
  {
    name: "Search bar",
    status: "kept Nov 9 · not approved yet",
    note: "Every frame is live: type, clear, open the ledger. The round button turns a frame's sample filters off and on. Before is the colour drawing of Nov 9 (greener grays, a gray bar); After is green as a tint: quieter grays, the bar as the one bold green, and green on what you can tap. The bar has no loading, empty or error state of its own; those belong to autocomplete and the status panel.",
    before: true,
    roles: [
      { part: "The page", roles: ["bg"] },
      { part: "The bar (the one bold green)", roles: ["primary"] },
      { part: "Typed text", roles: ["on-primary"] },
      { part: "Placeholder, magnifier, deck cards, clear button", roles: ["text-muted"] },
      { part: "Caret, focus ring", roles: ["primary-bright"] },
      { part: "Found card, and the ground behind it", roles: ["accent", "surface-warm"] },
      { part: "Round button, and pressed", roles: ["surface", "surface-raised"] },
      { part: "Round button's icon", roles: ["primary-bright"] },
      { part: "Filter count: number, on its wash", roles: ["primary-bright", "primary-wash"] },
      { part: "Summary line: values, and its labels", roles: ["text", "text-muted"] },
      { part: "“+4 more”, the open arrow", roles: ["primary-bright"] },
      { part: "Ledger panel, its edge, its shadow", roles: ["surface-raised", "border", "shadow"] },
      { part: "Ledger values, and field names and AND / OR / NOT", roles: ["text", "text-muted"] },
      { part: "“Clear filters”, and pressed", roles: ["primary-bright", "primary-wash"] },
    ],
    states: [
      { label: "Empty", render: () => <SearchBarFrame /> },
      {
        label: "Typing (ring drawn; tap any bar for the real thing)",
        render: () => <SearchBarFrame text="Sol" show="focused" />,
      },
      { label: "Typed", render: () => <SearchBarFrame text="Sol Ring" /> },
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
        label: "Ledger open, long and complex (pinned; it scrolls)",
        height: 500,
        render: () => <SearchBarFrame filters={filterSet("stress")} ledgerOpen />,
      },
    ],
  },
];
