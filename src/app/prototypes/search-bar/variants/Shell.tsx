import { useCallback, useRef, useState, type ReactNode } from "react";
import { Bar, FilterButton, IconSlot, useDismiss, type VariantProps } from "../shared";
import styles from "./panel.module.css";

// What every version shares (round 4's "Note"): the bar and round
// button, one line under them that summarises the filters, and a panel that
// floats over the page for reading them, with Clear all. A version supplies
// the words on the line and the body of the panel.
export function Shell({
  props,
  line,
  children,
}: {
  props: VariantProps;
  /** The words on the summary line. */
  line: ReactNode;
  /** The panel's body: the filters written out. */
  children: ReactNode;
}) {
  const { value, onChange, filters, onClearFilters, onFilterButton } = props;
  const [open, setOpen] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, area, opener);

  return (
    <form role="search" onSubmit={(e) => e.preventDefault()}>
      <div className={styles.row}>
        <Bar value={value} onChange={onChange} />
        <FilterButton count={filters.length} onClick={onFilterButton} />
      </div>
      {filters.length > 0 && (
        <div ref={area} className={styles.under}>
          <button
            ref={opener}
            type="button"
            className={styles.line}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {line}
            <span className={styles.chevron}>
              <IconSlot name="open" size={12} />
            </span>
          </button>
          {open && (
            <div className={styles.panel}>
              <div className={styles.body}>{children}</div>
              <div className={styles.foot}>
                <button type="button" className={styles.textButton} onClick={onClearFilters}>
                  Clear all
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

/** "+3 more", when the line names fewer filters than are on. */
export function More({ count }: { count: number }) {
  return count > 0 ? <span className={styles.more}>+{count} more</span> : null;
}
