import styles from "./variants.module.css";

// Three answers to the advanced-search icon, each 20px, in the round button's
// icon gray. `on` is whether any advanced-search filter is on (the button's
// green count shows then too).
//
// 1. Sliders: the picture players know from shop apps. Its knobs slide to new
//    places when filters go on, and back when they're cleared.
// 2. Funnel: the word "filter" as a picture. It never moves; it fills in
//    solid while filters are on.
// 3. Ledger: our own picture, a card with the rows the ledger lists, upright
//    like the search icon's cards. A third row writes in when filters go on.
//
// Parts that move are HTML boxes animating transform and opacity, which the
// compositor draws (design.md § Motion); SVG only holds still.

export type IconProps = { on: boolean };

/** Where each knob's centre sits, in px from the icon's left edge. */
const KNOBS_OFF = [6, 13, 9];
const KNOBS_ON = [13, 7, 14];

function Sliders({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      {KNOBS_OFF.map((off, i) => (
        <span key={i} className={styles.sliderRow} style={{ top: 6 * i + 1.5 }}>
          <span className={styles.track} />
          <span
            className={styles.knob}
            style={{ transform: `translateX(${(on ? (KNOBS_ON[i] ?? off) : off) - 2.5}px)` }}
          />
        </span>
      ))}
    </span>
  );
}

const FUNNEL = "M3.25 3.5h13.5l-5.25 6.5v5.25l-3 1.75v-7Z";

function Funnel({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      <svg className={styles.funnelOutline} viewBox="0 0 20 20">
        <path d={FUNNEL} />
      </svg>
      <svg className={styles.funnelFilled} viewBox="0 0 20 20">
        <path d={FUNNEL} />
      </svg>
    </span>
  );
}

function Ledger({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      <span className={styles.card}>
        <span className={styles.row} style={{ top: 3.25, width: 6 }} />
        <span className={styles.row} style={{ top: 6.75, width: 4.5 }} />
        <span className={`${styles.row} ${styles.rowNew}`} style={{ top: 10.25, width: 5.5 }} />
      </span>
    </span>
  );
}

export const VARIANTS = [
  { name: "Sliders", Icon: Sliders },
  { name: "Funnel", Icon: Funnel },
  { name: "Ledger", Icon: Ledger },
];
