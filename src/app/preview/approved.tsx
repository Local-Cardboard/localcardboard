import type { ReactNode } from "react";

/** One component Ronny approved in Paper, shown on /preview for its code check. */
export interface ApprovedComponent {
  /** As in DESIGN.md § Components, e.g. "Search bar". */
  name: string;
  /** The Paper version approved, e.g. "v3 · approved, Nov 12". */
  approved: string;
  /** Each state the component was approved with (normal, pressed, loading, empty, error, huge). */
  states: { label: string; render: () => ReactNode }[];
}

/** In DESIGN.md's order; a component is added when Ronny approves it in Paper. */
export const approvedComponents: ApprovedComponent[] = [];
