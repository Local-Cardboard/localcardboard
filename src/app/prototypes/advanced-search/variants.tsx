import type { CSSProperties } from "react";
import { FunnelThrough, Gate, SelectionFrame, Sieve } from "./cards";
import styles from "./variants.module.css";

// Round 5 of the advanced-search icon (#235). Only the icon and its own
// motion; how it sits in the search bar comes after. 20px, in the round
// button's icon gray. `on` is whether any advanced-search filter is on.
//
// Round 1: Sliders, Funnel, Ledger → Sliders. Round 2 riffed on it (Original,
// Two rows, Filled, Mixer), with the council's fixes. Round 3 (Ronny, Nov 13):
// keep Sliders as the backup, and riff on his Noun Project reference (a page
// with a funnel over its corner) with a Magic card for the page → Card +
// funnel, "the right idea" but "very boring". Round 4 gave it a story (Pour,
// Catch, Feed); Ronny: too close to the reference, and the card itself should
// be filtered, many cards down to the one you wanted. A council (Opus, Sol,
// Argon) proposed ideas first; Ronny picked all four of the shortlist
// (cards.tsx):
//
// 1. Sliders: round 2's Original, with the council's fixes. The backup.
// 2. Funnel through: cards heaped in a funnel sink in; one drops out of the
//    spout. (All three council members.)
// 3. Sieve: cards stand on a screen; the one you wanted falls through, the
//    rest stay above, dimmed. (Opus.)
// 4. Gate: a funnel on its side; the lead card slides through and out at full
//    height, the others drop out. (Argon.)
// 5. Selection frame: three cards in brackets; the outer two drop away and
//    the one inside fills in solid. (Sol.)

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
  { name: "Sliders", Icon: Sliders },
  { name: "Funnel through", Icon: FunnelThrough },
  { name: "Sieve", Icon: Sieve },
  { name: "Gate", Icon: Gate },
  { name: "Frame", Icon: SelectionFrame },
];
