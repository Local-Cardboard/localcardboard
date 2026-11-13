import type { CSSProperties } from "react";
import { CardFunnel, CardStack, FunnelFace } from "./cards";
import styles from "./variants.module.css";

// Round 3 of the advanced-search icon (#235). Only the icon and its own
// motion; how it sits in the search bar comes after. 20px, in the round
// button's icon gray. `on` is whether any advanced-search filter is on.
//
// Round 1: Sliders, Funnel, Ledger → Sliders. Round 2 riffed on it (Original,
// Two rows, Filled, Mixer), with the council's fixes. Round 3 (Ronny, Nov 13):
// keep Sliders as the backup, and riff on his reference from the Noun Project
// ("filter" by White Snow: a page of text lines with a funnel in front of its
// corner), using a Magic card instead of the page (cards.tsx).
//
// 1. Sliders: round 2's Original, with the council's fixes. The backup.
// 2. Card + funnel: the reference with a card. Going on, two of the card's
//    lines drain into the funnel.
// 3. Funnel card: the funnel drawn on the card's face, as its art. Going on,
//    the funnel fills in solid.
// 4. Narrowing: two cards fanned, the front one with the funnel on it. Going
//    on, the fan closes, the one behind turning in under it: down to one.
//    (Three cards were tried; at 20px they ran together.)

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
  { name: "Card + funnel", Icon: CardFunnel },
  { name: "Funnel card", Icon: FunnelFace },
  { name: "Narrowing", Icon: CardStack },
];
