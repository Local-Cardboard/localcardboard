"use client";

import { useState } from "react";
import type { FilterGroup } from "@/components/search-bar/filters";
import { SearchBar } from "@/components/search-bar/SearchBar";
import type { SearchIconSize } from "@/components/search-bar/SearchIcon";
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
  iconSize,
}: {
  text?: string;
  /** Where the search stands, for the icon. */
  status?: "searching" | "found";
  filters?: FilterGroup[];
  /** Pins the ledger open, so the frame keeps showing it whatever is pressed. */
  ledgerOpen?: boolean;
  show?: "focused" | "pressed" | "cleared";
  iconSize?: SearchIconSize;
}) {
  const [value, setValue] = useState(text);
  // The "cleared" frame starts with its filters already off.
  const [on, setOn] = useState(show !== "cleared");
  // Search isn't wired up here, so the keyboard's search key pretends: it
  // "loads" for a moment, then "finds".
  const [ran, setRan] = useState<"searching" | "found" | null>(null);

  return (
    <div className={styles.inset}>
      <SearchBar
        value={value}
        onChange={(next) => {
          setValue(next);
          setRan(null);
        }}
        onSearch={() => {
          setRan("searching");
          setTimeout(() => setRan((now) => (now === "searching" ? "found" : now)), 1200);
        }}
        filters={on ? filters : []}
        onClearFilters={() => setOn(false)}
        onUndoClear={() => setOn(true)}
        onAdvancedSearch={() => setOn(!on)}
        // Typing something new puts the bar back to idle, as the site would.
        status={ran ?? (value === text ? status : "idle")}
        iconSize={iconSize}
        ledgerOpen={ledgerOpen}
        show={show}
      />
    </div>
  );
}

/** The bar three times, one per icon size, for Ronny to pick from on his phone. */
export function IconSizesFrame() {
  return (
    <>
      {([20, 24, 28] as const).map((size) => (
        <div key={size}>
          <p className={styles.sizeLabel}>{size}px</p>
          <SearchBarFrame iconSize={size} />
          <SearchBarFrame text="Sol Ring" status="found" iconSize={size} />
        </div>
      ))}
    </>
  );
}
