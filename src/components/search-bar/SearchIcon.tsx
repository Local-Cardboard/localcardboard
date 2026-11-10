import styles from "./search-bar.module.css";

/**
 * What the icon is doing:
 * - `rest`: the magnifier players expect;
 * - `deck`: three stacked cards (the bar is in use);
 * - `shuffle`: the deck shuffles twice, then calls `onShuffled`;
 * - `load`: it shuffles until told otherwise (a search is loading);
 * - `found`: the top card lifts and turns Wheat (the search finished).
 */
export type SearchIconState = "rest" | "deck" | "shuffle" | "load" | "found";

/** One card, seen at an angle: two across for one down, so its edges land on pixels. */
const CARD = "8,0 14,3 6,7 0,4";

/** The search bar's icon, made by Ronny and Claude (Nov 9, 2026) from Ronny's deck-search icon. */
export function SearchIcon({
  state,
  onShuffled,
}: {
  state: SearchIconState;
  onShuffled?: () => void;
}) {
  return (
    // Decoration: the field beside it is already labelled "Search cards".
    <svg className={styles.icon} data-state={state} viewBox="0 0 20 20" aria-hidden="true">
      <circle className={styles.warm} cx="10" cy="8" r="13" />
      <g className={styles.glass}>
        <circle cx="9" cy="9" r="5.25" />
        <path d="M13.25 13.25 17 17" />
      </g>
      <g className={`${styles.card} ${styles.incoming}`}>
        <polygon className={styles.tone3} points={CARD} />
      </g>
      <g className={`${styles.card} ${styles.low}`}>
        <polygon className={styles.tone3} points={CARD} />
        <polygon className={`${styles.tone2} ${styles.over}`} points={CARD} />
      </g>
      <g className={`${styles.card} ${styles.mid}`}>
        <polygon className={styles.tone2} points={CARD} />
        <polygon className={`${styles.tone1} ${styles.over}`} points={CARD} />
      </g>
      <g
        className={`${styles.card} ${styles.top}`}
        // Only this group's own animation counts: the two shuffles are done.
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) onShuffled?.();
        }}
      >
        <polygon className={styles.tone1} points={CARD} />
        <polygon className={`${styles.foundTone} ${styles.over}`} points={CARD} />
      </g>
    </svg>
  );
}
