import type { CSSProperties } from "react";
import { CrystalBall, DiviningTop, Lantern, ScrollRack, Tome } from "./artifacts";
import styles from "./variants.module.css";

// The advanced-search icon (#235). Only the icon and its own motion; how it
// sits in the search bar comes after. 20px, in the round button's icon gray.
// `on` is whether any advanced-search filter is on.
//
// Five rounds were tried on Nov 13 (the progress comment on #235 lists them);
// Ronny dropped all but Sliders. Round 6 starts afresh from Magic cards about
// finding the card you want: Crystal Ball, Scroll Rack, Sensei's Divining
// Top, Lantern of Insight, and a tome from the tutors (artifacts.tsx).
// Sliders is round 2's Original, with the council's fixes, kept as the
// backup, last on the picker.

export type IconProps = { on: boolean };

type Slider = { off: number; on: number };

/** Where each track's centre line sits, and each knob's centre, off and on. */
const LANES = [4, 10, 16];
// Every knob travels 6px, so none moves faster than another on the shared
// clock; and a knob either covers its track's end or leaves at least 2px of
// it (a 1px stub shows as a glitch). For this 5px ring on the 2.5-17.5 track
// that is a centre of 5, 7 to 13, or 15.
const KNOBS: Slider[] = [
  { off: 5, on: 11 },
  { off: 13, on: 7 },
  { off: 9, on: 15 },
];
const KNOB = 5;
const STAGGER = 30;

function Sliders({ on }: IconProps) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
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
                "--k": `${KNOB}px`,
                transform: `translateX(${(on ? k.on : k.off) - KNOB / 2}px)`,
              } as CSSProperties
            }
          />
        </span>
      ))}
    </span>
  );
}

export const VARIANTS = [
  { name: "Crystal Ball", Icon: CrystalBall },
  { name: "Scroll Rack", Icon: ScrollRack },
  { name: "Divining Top", Icon: DiviningTop },
  { name: "Lantern", Icon: Lantern },
  { name: "Tome", Icon: Tome },
  { name: "Sliders", Icon: Sliders },
];
