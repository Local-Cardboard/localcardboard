import type { CSSProperties } from "react";
import styles from "./variants.module.css";

// The advanced-search icon (#235). Only the icon and its own motion; how it
// sits in the search bar comes after. 20px, in the round button's icon gray.
// `on` is whether any advanced-search filter is on.
//
// Six rounds were tried on Nov 13 (the progress comments on #235 list them).
// Ronny: "sliders it is". Round 7 riffs on Sliders (round 2's Original, with
// the council's fixes), each changing one thing:
//
// 1. Sliders: as it stands. Ring knobs slide to new places, top row first.
// 2. Bars: the knob is a short upright bar cut into the track, the shape most
//    icon sets use for "adjust" (Lucide, Material).
// 3. Lit: the rings fill in solid once they have slid, so a still icon shows
//    filters are on.
// 4. Bold: heavier lines and knobs, 1.75px.
// 5. Spring: the same drawing; the knobs run a little past their places and
//    settle back.

export type IconProps = { on: boolean };

type Slider = { off: number; on: number };

type Look = {
  /** "ring": hollow, cutting the track; "bar": an upright bar cutting it. */
  knob: "ring" | "bar";
  /** The knob's width along the track, edge to edge. */
  size: number;
  /** Where each knob's centre sits, off and on. */
  knobs: Slider[];
  /** Line weight. */
  stroke: number;
  /** "lit": rings fill in once on. "spring": knobs overshoot and settle. */
  extra?: "lit" | "spring";
};

/** Where each track's centre line sits. */
const LANES = [4, 10, 16];
const STAGGER = 30;

// Every knob travels 6px, so none moves faster than another on the shared
// clock; and a knob either covers its track's end or leaves at least 2px of
// it (a 1px stub shows as a glitch). For a 5px ring on the 2.5-17.5 track
// that is a centre of 5, 7 to 13, or 15.
const RING_KNOBS: Slider[] = [
  { off: 5, on: 11 },
  { off: 13, on: 7 },
  { off: 9, on: 15 },
];

// A bar knob cuts a 4px gap (a 1.5px bar and 1.25px of track each side): a
// centre of 4.5 or less, 6.5 to 13.5, or 15.5 or more.
const BAR_KNOBS: Slider[] = [
  { off: 6.5, on: 12.5 },
  { off: 13.5, on: 7.5 },
  { off: 10, on: 16 },
];

function SliderIcon({ on, look }: IconProps & { look: Look }) {
  return (
    <span
      className={styles.icon}
      data-on={on || undefined}
      data-knob={look.knob}
      data-extra={look.extra}
      style={{ "--w": `${look.stroke}px` } as CSSProperties}
      aria-hidden="true"
    >
      {look.knobs.map((k, i) => (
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
                "--k": `${look.size}px`,
                transform: `translateX(${(on ? k.on : k.off) - look.size / 2}px)`,
              } as CSSProperties
            }
          />
        </span>
      ))}
    </span>
  );
}

const SLIDERS: Look = { knob: "ring", size: 5, knobs: RING_KNOBS, stroke: 1.5 };
const BARS: Look = { knob: "bar", size: 4, knobs: BAR_KNOBS, stroke: 1.5 };
const LIT: Look = { ...SLIDERS, extra: "lit" };
const BOLD: Look = { knob: "ring", size: 5.5, knobs: RING_KNOBS, stroke: 1.75 };
const SPRING: Look = { ...SLIDERS, extra: "spring" };

export const VARIANTS = [
  { name: "Sliders", Icon: ({ on }: IconProps) => <SliderIcon on={on} look={SLIDERS} /> },
  { name: "Bars", Icon: ({ on }: IconProps) => <SliderIcon on={on} look={BARS} /> },
  { name: "Lit", Icon: ({ on }: IconProps) => <SliderIcon on={on} look={LIT} /> },
  { name: "Bold", Icon: ({ on }: IconProps) => <SliderIcon on={on} look={BOLD} /> },
  { name: "Spring", Icon: ({ on }: IconProps) => <SliderIcon on={on} look={SPRING} /> },
];
