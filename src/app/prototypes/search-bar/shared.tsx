import { useEffect, useRef, type RefObject } from "react";
import type { FilterGroup } from "./filters";
import styles from "./shared.module.css";

export interface VariantProps {
  /** The text in the bar. */
  value: string;
  onChange: (value: string) => void;
  /** The advanced filters that are on. */
  filters: FilterGroup[];
  onClearFilters: () => void;
  /** The advanced-search button. Here it turns the sample filters on and off. */
  onFilterButton: () => void;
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
export function IconSlot({ name, size }: { name: string; size: number }) {
  return (
    <span
      className={styles.iconSlot}
      style={{ width: size, height: size }}
      title={`Icon · Quiver · ${name}`}
      aria-hidden="true"
    />
  );
}

/** The bar: search icon, the field and its clear button. It holds only what the player typed. */
export function Bar({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const shown = value !== "";
  return (
    <div className={styles.line}>
      <IconSlot name="search" size={20} />
      <input
        {...fieldProps}
        ref={input}
        type="text"
        className={styles.input}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      {/* The press never takes focus, so the keyboard stays up. */}
      <button
        type="button"
        className={styles.clear}
        data-shown={shown || undefined}
        tabIndex={shown ? 0 : -1}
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
  );
}

/** The round advanced-search button that sits outside the bar, with its count. */
export function FilterButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      className={styles.filterButton}
      aria-label={count ? `Advanced search, ${count} filters on` : "Advanced search"}
      onClick={onClick}
    >
      <IconSlot name="advanced search" size={20} />
      {count > 0 && (
        <span className={styles.badge} aria-hidden="true">
          {count}
        </span>
      )}
    </button>
  );
}

/** While `open`, a press outside `area` or Escape closes; Escape also hands focus back to `opener`. */
export function useDismiss(
  open: boolean,
  close: () => void,
  area: RefObject<HTMLElement | null>,
  opener: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // The motion inspector isn't the page: using it leaves an open panel open.
      if (target.closest("[data-feedback-toolbar]")) return;
      if (!area.current?.contains(target)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      opener.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close, area, opener]);
}
