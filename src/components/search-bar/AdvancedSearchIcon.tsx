import type { CSSProperties } from "react";
import styles from "./advanced-search-icon.module.css";

// The advanced-search icon: three tracks, each cut by a short upright bar, the
// shape most icon sets use for "adjust". Kept by Ronny on Nov 13, 2026, after
// seven rounds (#235), and reviewed by a council. When any advanced-search
// filter is on, the bars slide to new places, top row first; cleared, they
// slide back together. A still icon looks the same either way on purpose: the
// green count beside it says filters are on (Ronny, Nov 13).
//
// 20px, in the round button's icon colour. Each bar cuts its track by showing
// the button through it (background: inherit), so it follows the button's
// pressed gray too.

/** Where each track's centre line sits. */
const LANES = [4, 10, 16];
/** Each bar starts this long after the one above it, going on. */
const STAGGER_MS = 30;

// Every bar travels 6px, so none moves faster than another on the shared
// clock. A bar cuts a 4.5px gap: a 1.5px bar and 1.5px of track each side,
// so every edge lands on the half-pixel grid and the two gaps are equal on a
// 2x or 3x screen. To leave no stub of track shorter than 2px a bar's centre
// is 4.25 or less, 6.75 to 13.25, or 16.25 or more: there the bar is the
// track's end, with no sliver of its rounded end past it.
const BARS = [
  { off: 6.75, on: 12.75 },
  { off: 13.25, on: 7.25 },
  { off: 10.25, on: 16.25 },
];
/** The gap a bar cuts, edge to edge. */
const GAP = 4.5;

export function AdvancedSearchIcon({ on }: { on: boolean }) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      {BARS.map((bar, i) => (
        <span
          key={i}
          className={styles.lane}
          style={{ "--lane": `${LANES[i] ?? 10}px` } as CSSProperties}
        >
          <span className={styles.track} />
          <span
            className={styles.bar}
            style={
              {
                "--delay": `${i * STAGGER_MS}ms`,
                "--gap": `${GAP}px`,
                transform: `translateX(${(on ? bar.on : bar.off) - GAP / 2}px)`,
              } as CSSProperties
            }
          />
        </span>
      ))}
    </span>
  );
}
