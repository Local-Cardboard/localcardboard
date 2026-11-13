import type { CSSProperties } from "react";
import type { IconProps } from "./variants";
import styles from "./cards.module.css";

// Round 3's card icons (variants.tsx has the list). A Magic card is 63 by
// 88mm, so the cards here are about 0.72 as wide as they are tall, with the
// search icon's rounded corners. Strokes are 1.5px, as on the sliders.
//
// Shapes that hold still are SVG; parts that move are HTML boxes animating
// transform and opacity, which the compositor draws (design.md § Motion).
// Where the funnel lies over the card it cuts a gap round itself in the
// button's colour (--knock), so the two read as separate things at 20px.

/** A funnel: rim, cone, and a stem cut on a slant, as one outline. */
function funnel(x: number, y: number, w: number, cone: number, stem: number) {
  const neck = w * 0.18; // half the stem's width
  const mid = x + w / 2;
  return [
    `M${x} ${y}h${w}`,
    `L${mid + neck} ${y + cone}`,
    `v${stem}`,
    `l${-neck * 2} ${neck * 1.3}`,
    `V${y + cone}`,
    "Z",
  ].join("");
}

/** 2. Card + funnel: the reference, with a card for the page. */
const FRONT_FUNNEL = funnel(9.25, 7, 9, 5, 4.5);
const ROWS = [
  { top: 8.5, width: 3 },
  { top: 11.25, width: 4.5 },
  { top: 14, width: 4.5 },
];

export function CardFunnel({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      <svg className={styles.svg} viewBox="0 0 20 20">
        <rect className={styles.line} x="2.75" y="2.75" width="9.5" height="14.5" rx="1.25" />
      </svg>
      {ROWS.map((r, i) => (
        <span
          key={i}
          className={styles.row}
          data-drains={i > 0 || undefined}
          style={
            {
              top: r.top,
              width: r.width,
              "--delay": `${(ROWS.length - 1 - i) * 40}ms`,
            } as CSSProperties
          }
        />
      ))}
      <svg className={styles.svg} viewBox="0 0 20 20">
        <path className={styles.knock} d={FRONT_FUNNEL} />
        <path className={styles.line} d={FRONT_FUNNEL} />
      </svg>
    </span>
  );
}

/** 3. Funnel card: the funnel as the card's art; it fills in while filters are on. */
const FACE_FUNNEL = funnel(6.75, 6.5, 6.5, 3.75, 4);

export function FunnelFace({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      <svg className={styles.svg} viewBox="0 0 20 20">
        <rect className={styles.line} x="4.75" y="2.75" width="10.5" height="14.5" rx="1.25" />
        <path className={styles.line} d={FACE_FUNNEL} />
      </svg>
      <svg className={`${styles.svg} ${styles.fill}`} viewBox="0 0 20 20">
        <path className={styles.solid} d={FACE_FUNNEL} />
      </svg>
    </span>
  );
}

/** 4. Narrowing: two cards fanned; going on, the one behind turns in under the front one. */
const SMALL_FUNNEL = funnel(7.75, 7.25, 5.5, 3.25, 3.5);

export function CardStack({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      <span className={styles.back} data-depth="1" />
      <span className={styles.front} />
      <svg className={styles.svg} viewBox="0 0 20 20">
        <path className={styles.line} d={SMALL_FUNNEL} />
      </svg>
    </span>
  );
}
