import { useCallback, useEffect, useRef, useState } from "react";
import type { FilterGroup } from "./filters";
import { ExprText, Ledger } from "./Ledger";
import { SearchIcon, type SearchIconState } from "./SearchIcon";
import styles from "./search-bar.module.css";

// The search bar (DESIGN.md § Components, Search). Kept by Ronny on Nov 9,
// 2026 ("Search bar", #235); not approved yet.
//
// - The bar holds only what the player typed. The round advanced-search button
//   sits outside it and carries the count of filters that are on.
// - Filters from advanced search never go into the bar. One line under it shows
//   the first ("Type: Creature AND Legendary") and how many more there are.
// - The icon rests as a magnifier. When the bar is tapped it turns into a deck
//   of cards and shuffles twice; it shuffles while a search loads; and when the
//   search is done its top card lifts and stays lifted until the bar is tapped
//   again.
// - A tap on the line opens the ledger in a panel over the page, so nothing
//   below moves: every filter in plain words, and "Clear filters". A press outside
//   or Escape closes it.
//
// It uses state and effects, so it renders inside a client component; it takes
// its font from the page around it.

export interface SearchBarProps {
  /** The text in the bar. */
  value: string;
  onChange: (value: string) => void;
  /** The filters set in advanced search, in the order the ledger lists them. */
  filters: FilterGroup[];
  onClearFilters: () => void;
  /** The round button outside the bar. */
  onAdvancedSearch: () => void;
  /** The player pressed the keyboard's search key. */
  onSearch?: () => void;
  /** Where the search stands, for the icon. Left out, the bar is idle. */
  status?: "idle" | "searching" | "found";
  /** Set to hold the ledger open or shut from outside; leave out and the line toggles it. */
  ledgerOpen?: boolean;
  /** Design frames only: draw this state without the interaction. */
  show?: "focused" | "pressed";
}

/** What the text field carries (DESIGN.md § Failure checklist, Input). */
const fieldProps = {
  name: "q",
  "aria-label": "Search cards",
  placeholder: "Search cards",
  inputMode: "search",
  enterKeyHint: "search",
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "none",
  spellCheck: false,
} as const;

/** A square slot where one of Ronny's Quiver icons will go. */
function IconSlot({ name, size }: { name: string; size: number }) {
  return (
    <span
      className={styles.iconSlot}
      style={{ width: size, height: size }}
      title={`Icon · Quiver · ${name}`}
      aria-hidden="true"
    />
  );
}

export function SearchBar({
  value,
  onChange,
  filters,
  onClearFilters,
  onAdvancedSearch,
  onSearch,
  status = "idle",
  ledgerOpen,
  show,
}: SearchBarProps) {
  const [focused, setFocused] = useState(false);
  const [shuffling, setShuffling] = useState(false);
  const [toggled, setToggled] = useState(false);
  const open = (ledgerOpen ?? toggled) && filters.length > 0;
  const close = useCallback(() => setToggled(false), []);

  const input = useRef<HTMLInputElement>(null);
  const under = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLButtonElement>(null);

  // While the ledger is open, a press outside it or Escape closes it; Escape
  // also hands focus back to the line.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // The motion inspector isn't the page: using it leaves an open ledger open.
      if (target.closest("[data-feedback-toolbar]")) return;
      if (!under.current?.contains(target)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      line.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);

  // The icon follows the bar: in use it is the deck; idle and empty, the magnifier.
  let icon: SearchIconState;
  if (focused || show === "focused") {
    icon = status === "searching" ? "load" : shuffling ? "shuffle" : "deck";
  } else if (status !== "idle") {
    icon = status === "searching" ? "load" : "found";
  } else {
    icon = value === "" ? "rest" : "deck";
  }

  const [first] = filters;
  const more = filters.length - 1;
  const typed = value !== "";

  return (
    <form
      role="search"
      className={styles.search}
      data-show={show}
      onSubmit={(e) => {
        e.preventDefault();
        input.current?.blur();
        onSearch?.();
      }}
    >
      <div className={styles.row}>
        <div className={styles.bar}>
          <SearchIcon state={icon} onShuffled={() => setShuffling(false)} />
          <input
            {...fieldProps}
            ref={input}
            type="text"
            className={styles.input}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => {
              setFocused(true);
              setShuffling(true);
            }}
            onBlur={() => {
              setFocused(false);
              setShuffling(false);
            }}
          />
          {/* The press never takes focus, so the keyboard stays up. */}
          <button
            type="button"
            className={styles.clear}
            data-shown={typed || undefined}
            tabIndex={typed ? 0 : -1}
            aria-label="Clear search"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange("");
              input.current?.focus();
            }}
          >
            <IconSlot name="clear" size={16} />
          </button>
        </div>
        <button
          type="button"
          className={styles.filterButton}
          aria-label={
            filters.length ? `Advanced search, ${filters.length} filters on` : "Advanced search"
          }
          onClick={onAdvancedSearch}
        >
          <IconSlot name="advanced search" size={20} />
          {filters.length > 0 && (
            <span className={styles.badge} aria-hidden="true">
              {filters.length}
            </span>
          )}
        </button>
      </div>

      {first && (
        <div ref={under} className={styles.under}>
          <button
            ref={line}
            type="button"
            className={styles.line}
            aria-expanded={open}
            onClick={() => setToggled(!open)}
          >
            <span className={styles.lineWords}>
              <span className={styles.quiet}>{first.field}: </span>
              <ExprText expr={first.expr} />
            </span>
            {more > 0 && <span className={styles.more}>+{more} more</span>}
            <span className={styles.chevron}>
              <IconSlot name="open" size={16} />
            </span>
          </button>
          {open && (
            <div className={styles.panel}>
              <div className={styles.body}>
                <Ledger filters={filters} />
              </div>
              <div className={styles.foot}>
                <button type="button" className={styles.textButton} onClick={onClearFilters}>
                  Clear filters
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </form>
  );
}
