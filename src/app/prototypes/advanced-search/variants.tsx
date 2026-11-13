import type { CSSProperties } from "react";
import styles from "./variants.module.css";

// Round 2 of the advanced-search icon (#235): a riff on Sliders, Ronny's pick
// from round 1 (Sliders, Funnel, Ledger). Only the icon and its own motion;
// how it sits in the search bar comes after. 20px, in the round button's icon
// gray. `on` is whether any advanced-search filter is on.
//
// 1. Original: round 1's Sliders, for comparison. Three rows, ring knobs;
//    going on, each knob slides to a new place, top row first.
// 2. Two rows: fewer, bigger parts, easier to read at 20px. Going on, the two
//    knobs cross over each other, together.
// 3. Filled: solid knobs, and each track lit up to the left of its knob, like
//    a real slider's level. The knob and its level move as one, on one clock.
// 4. Mixer: the sliders stand up, like a sound desk's faders. Going on, they
//    move up and down, left to right.
//
// Parts that move are HTML boxes animating transform, which the compositor
// draws (docs/agents/design.md § Motion).

export type IconProps = { on: boolean };

type Slider = { off: number; on: number };

type Drawing = {
  /** "x": tracks lie across; "y": they stand up. */
  axis: "x" | "y";
  /** Where each track's centre line sits on the other axis. */
  lanes: number[];
  /** Where each knob's centre sits along its track, off and on. */
  knobs: Slider[];
  /** Knob size, outside edge to outside edge. */
  knob: number;
  /** "ring": hollow, cutting the track; "dot": solid, with a gap around it. */
  look: "ring" | "dot";
  /** Light the track from its start up to the knob (lying tracks only). */
  level?: boolean;
  /** Each knob starts this much after the one before it, going on. */
  stagger: number;
};

/** The track runs from 2.5 to 17.5 on the 20px grid. */
const TRACK_START = 2.5;
const TRACK_LENGTH = 15;

function SliderIcon({ on, d }: IconProps & { d: Drawing }) {
  return (
    <span
      className={styles.icon}
      data-on={on || undefined}
      data-axis={d.axis}
      data-look={d.look}
      aria-hidden="true"
    >
      {d.knobs.map((k, i) => {
        const at = on ? k.on : k.off;
        const lane = d.lanes[i] ?? 10;
        const delay = { "--delay": `${on ? i * d.stagger : 0}ms` } as CSSProperties;
        const along = (px: number) =>
          d.axis === "x" ? `translateX(${px}px)` : `translateY(${px}px)`;
        // The level is drawn from the track's start; the knob covers its end.
        const level = (at - TRACK_START) / TRACK_LENGTH;
        return (
          <span key={i} className={styles.lane} style={{ "--lane": `${lane}px` } as CSSProperties}>
            <span className={styles.track} data-dim={d.level || undefined} />
            {d.level && d.axis === "x" && (
              <span
                className={styles.level}
                style={{
                  ...delay,
                  transform: `scaleX(${level})`,
                }}
              />
            )}
            <span
              className={styles.knob}
              style={
                {
                  ...delay,
                  "--k": `${d.knob}px`,
                  transform: along(at - d.knob / 2),
                } as CSSProperties
              }
            />
          </span>
        );
      })}
    </span>
  );
}

const ORIGINAL: Drawing = {
  axis: "x",
  lanes: [4, 10, 16],
  knobs: [
    { off: 6, on: 13 },
    { off: 13, on: 7 },
    { off: 9, on: 14 },
  ],
  knob: 5,
  look: "ring",
  stagger: 30,
};

const TWO_ROWS: Drawing = {
  axis: "x",
  lanes: [6.5, 13.5],
  knobs: [
    { off: 6.5, on: 13.5 },
    { off: 13.5, on: 6.5 },
  ],
  knob: 6,
  look: "ring",
  stagger: 0,
};

const FILLED: Drawing = {
  axis: "x",
  lanes: [4, 10, 16],
  // A knob either covers its track's end or leaves at least 2px each side:
  // anything between shows as a stub of track beside it.
  knobs: [
    { off: 6, on: 14 },
    { off: 14, on: 9 },
    { off: 10, on: 6 },
  ],
  knob: 7.5,
  look: "dot",
  level: true,
  stagger: 30,
};

// Standing up, "on" is measured from the top, so a fader pushed up has a small number.
const MIXER: Drawing = {
  axis: "y",
  lanes: [4.5, 10, 15.5],
  knobs: [
    { off: 13, on: 6 },
    { off: 6, on: 14 },
    { off: 10, on: 5 },
  ],
  knob: 5,
  look: "ring",
  stagger: 30,
};

export const VARIANTS = [
  { name: "Original", Icon: ({ on }: IconProps) => <SliderIcon on={on} d={ORIGINAL} /> },
  { name: "Two rows", Icon: ({ on }: IconProps) => <SliderIcon on={on} d={TWO_ROWS} /> },
  { name: "Filled", Icon: ({ on }: IconProps) => <SliderIcon on={on} d={FILLED} /> },
  { name: "Mixer", Icon: ({ on }: IconProps) => <SliderIcon on={on} d={MIXER} /> },
];
