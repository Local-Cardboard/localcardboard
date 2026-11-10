"use client";

import { useState } from "react";
import type { FilterGroup } from "@/components/search-bar/filters";
import { SearchBar } from "@/components/search-bar/SearchBar";
import styles from "./preview.module.css";

/**
 * The search bar inside a frame, with the phone's 16px margins, starting in
 * one state. It is live: type in it, clear it, open the ledger. The round
 * button turns the frame's sample filters off and on, since advanced search
 * isn't designed yet.
 */
export function SearchBarFrame({
  text = "",
  filters = [],
  status,
  ledgerOpen,
  show,
}: {
  text?: string;
  /** Where the search stands, for the icon. */
  status?: "searching" | "found";
  filters?: FilterGroup[];
  /** Pins the ledger open, so the frame keeps showing it whatever is pressed. */
  ledgerOpen?: boolean;
  show?: "focused" | "pressed" | "cleared";
}) {
  const [value, setValue] = useState(text);
  // The "cleared" frame starts with its filters already off.
  const [on, setOn] = useState(show !== "cleared");

  return (
    <div className={styles.inset}>
      <SearchBar
        value={value}
        onChange={setValue}
        filters={on ? filters : []}
        onClearFilters={() => setOn(false)}
        onUndoClear={() => setOn(true)}
        onAdvancedSearch={() => setOn(!on)}
        // Typing something new puts the bar back to idle, as the site would.
        status={value === text ? status : "idle"}
        ledgerOpen={ledgerOpen}
        show={show}
      />
    </div>
  );
}
