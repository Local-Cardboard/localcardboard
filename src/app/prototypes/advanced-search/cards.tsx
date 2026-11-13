import type { CSSProperties } from "react";
import type { IconProps } from "./variants";
import styles from "./cards.module.css";

// Round 4's card icons (variants.tsx has the list): riffs on round 3's
// Card + funnel, which Ronny liked but found "very boring". Each gives it a
// small story when filters go on.
//
// One drawing for all three: an upright Magic card (63 by 88mm, so about 0.7
// as wide as tall) with three text lines, and a funnel in front of its right
// edge, as in his Noun Project reference. Strokes are 1.5px, as on the
// sliders. The funnel sits a little higher than in round 3, so there is room
// under its spout for something to come out.
//
// Shapes that hold still are SVG; parts that move are HTML boxes animating
// transform and opacity, which the compositor draws (design.md § Motion).
// The funnel cuts a gap round itself in the button's colour (--knock), so it
// reads as its own thing at 20px, and hides whatever passes behind it.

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

const FUNNEL = funnel(8.75, 5.5, 9, 4.5, 3);

const ROWS = [
  { top: 5, width: 3 },
  { top: 7.5, width: 4.5 },
  { top: 10, width: 4.5 },
];

type Story = "pour" | "catch" | "feed";

function CardWithFunnel({ on, story }: IconProps & { story: Story }) {
  return (
    <span className={styles.icon} data-on={on || undefined} data-story={story} aria-hidden="true">
      <span className={styles.card}>
        {ROWS.map((r, i) => (
          <span
            key={i}
            className={styles.row}
            // Feed moves the card, not its lines; the others drain the lower two.
            data-drains={(story !== "feed" && i > 0) || undefined}
            style={
              {
                top: r.top,
                width: r.width,
                "--delay": `${(ROWS.length - 1 - i) * 40}ms`,
              } as CSSProperties
            }
          />
        ))}
      </span>
      {story !== "feed" && <span className={styles.drop} />}
      <svg className={styles.svg} viewBox="0 0 20 20">
        <path className={styles.knock} d={FUNNEL} />
        <path className={styles.line} d={FUNNEL} />
      </svg>
    </span>
  );
}

/** 2. Pour: the card tips toward the funnel, its lines pour in, a drop falls out. */
export const Pour = ({ on }: IconProps) => <CardWithFunnel on={on} story="pour" />;
/** 3. Catch: the lines drain in, and an Amber dot drops out and stays while filters are on. */
export const Catch = ({ on }: IconProps) => <CardWithFunnel on={on} story="catch" />;
/** 4. Feed: the card itself slides down into the funnel, and back out when cleared. */
export const Feed = ({ on }: IconProps) => <CardWithFunnel on={on} story="feed" />;
