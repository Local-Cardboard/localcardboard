import { useId } from "react";
import styles from "./variants.module.css";

// The open arrow (#235): the last placeholder in the search bar. It sits at
// the end of the line under the bar ("Type: Creature AND Legendary +4 more"),
// and a tap on the line opens the ledger in a panel over the page.
//
// Every version is 16px in a 24px box, in the line's label gray, drawn with
// the clear icon's 1.5px round-ended strokes (an 8px by 4px chevron). Each
// answers the tap on the panel's own clock: 180ms on the strong ease-out
// opening, 120ms closing, as the panel grows and fades. Only what turns, and
// how, differs.
//
// - Turn: a bare chevron pointing down, which turns over to point up while
//   the ledger is open. The arrow most lists use.
// - Fold: the same chevron, but it never turns: its two arms swing through
//   flat to point the other way, like a hinge.
// - Disc: the chevron cut out of a disc at half strength, the clear button's
//   drawing, so the line ends in a round target. The disc turns, which shows
//   only as the chevron turning.

export type ArrowProps = { open: boolean };

function Turn({ open }: ArrowProps) {
  return (
    <span className={styles.box} data-open={open || undefined} aria-hidden="true">
      <span className={styles.turn}>
        <svg width="16" height="16" viewBox="0 0 16 16">
          <path
            d="M4 6l4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </span>
    </span>
  );
}

// Each arm is an HTML bar turning about its own middle (the compositor draws
// it; design.md § Motion), so the point moves from the bottom to the top
// while the arms' outer ends move the other way.
function Fold({ open }: ArrowProps) {
  return (
    <span className={styles.box} data-open={open || undefined} aria-hidden="true">
      <span className={styles.fold}>
        <span className={`${styles.arm} ${styles.left}`} />
        <span className={`${styles.arm} ${styles.right}`} />
      </span>
    </span>
  );
}

function Disc({ open }: ArrowProps) {
  const cut = useId();
  return (
    <span className={styles.box} data-open={open || undefined} aria-hidden="true">
      <span className={styles.turn}>
        <svg width="16" height="16" viewBox="0 0 16 16">
          <mask id={cut}>
            <circle cx="8" cy="8" r="8" fill="white" />
            <path
              d="M4.5 6.25l3.5 3.5 3.5-3.5"
              fill="none"
              stroke="black"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </mask>
          <circle cx="8" cy="8" r="8" fill="currentColor" fillOpacity="0.5" mask={`url(#${cut})`} />
        </svg>
      </span>
    </span>
  );
}

export const VARIANTS = [
  { name: "Turn", Arrow: Turn },
  { name: "Fold", Arrow: Fold },
  { name: "Disc", Arrow: Disc },
];
