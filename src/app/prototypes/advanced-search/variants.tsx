import type { CSSProperties } from "react";
import styles from "./variants.module.css";

// The advanced-search icon (#235). Only the icon and its own motion; how it
// sits in the search bar comes after. 20px, in the round button's icon gray.
// `on` is whether any advanced-search filter is on.
//
// Six rounds were tried on Nov 13 (the progress comments on #235 list them).
// Ronny: "sliders it is". Round 7 riffed on Sliders (Sliders, Bars, Lit,
// Bold, Spring); he kept Bars: each knob is a short upright bar cut into
// its track, the shape most icon sets use for "adjust" (Lucide, Material).
// Going on, the bars slide to new places, top row first.

export type IconProps = { on: boolean };

type Slider = { off: number; on: number };

/** Where each track's centre line sits. */
const LANES = [4, 10, 16];
const STAGGER = 30;

// Every bar travels 6px, so none moves faster than another on the shared
// clock. A bar cuts a 4.5px gap: a 1.5px bar and 1.5px of track each side,
// so every edge lands on the half-pixel grid and the two gaps are equal on a
// 2x or 3x screen (council, Nov 13: a 1.25px gap drew 1px on one side and
// 1.5px on the other). To leave no stub of track shorter than 2px a bar's
// centre is 4.25 or less, 6.75 to 13.25, or 16.25 or more: there the bar is
// the track's end, with no sliver of its rounded end past it.
const KNOBS: Slider[] = [
  { off: 6.75, on: 12.75 },
  { off: 13.25, on: 7.25 },
  { off: 10.25, on: 16.25 },
];
/** The gap a bar cuts, edge to edge. */
const GAP = 4.5;
const STROKE = 1.5;

function Bars({ on }: IconProps) {
  return (
    <span
      className={styles.icon}
      data-on={on || undefined}
      style={{ "--w": `${STROKE}px` } as CSSProperties}
      aria-hidden="true"
    >
      {KNOBS.map((k, i) => (
        <span
          key={i}
          className={styles.lane}
          style={{ "--lane": `${LANES[i] ?? 10}px` } as CSSProperties}
        >
          <span className={styles.track} />
          <span
            className={styles.knob}
            style={
              {
                "--delay": `${i * STAGGER}ms`,
                "--k": `${GAP}px`,
                transform: `translateX(${(on ? k.on : k.off) - GAP / 2}px)`,
              } as CSSProperties
            }
          />
        </span>
      ))}
    </span>
  );
}

export const VARIANTS = [{ name: "Bars", Icon: Bars }];
