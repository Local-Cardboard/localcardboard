import type { ReactNode } from "react";
import type { IconProps } from "./variants";
import styles from "./artifacts.module.css";

// Round 6 of the advanced-search icon (#235), from scratch: five icons, each
// from a Magic card about finding the card you want (Ronny, Nov 13). Their
// art was looked at first, on Scryfall:
//
// - Crystal Ball (M11, Ron Spencer): a glowing orb. Scry: look at what's
//   coming. Going on, the card you wanted appears inside the ball.
// - Scroll Rack (Tempest, Heather Hudson): a cabinet of cubbies with scrolls.
//   Going on, one card rises out of the rack and the others sink into it.
// - Sensei's Divining Top (Champions, Michael Sutfin): a rune-banded top.
//   Going on, it lands on the top of your library and wobbles as it spins.
// - Lantern of Insight (Fifth Dawn, Tim Hildebrandt): a lantern on a chain.
//   Going on, it swings and lights: a flame and rays.
// - Tome, from the tutors ("search your library for a card"; Personal and
//   Mystical Tutor show an open book): going on, a page turns over and the
//   card is on the next one.
//
// 20px, in the button's icon gray, 1.5px lines. Shapes that hold still are
// SVG; whatever moves is wrapped in an HTML box animating transform and
// opacity, which the compositor draws (docs/agents/design.md § Motion).

function Icon({ on, children }: IconProps & { children: ReactNode }) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      {children}
    </span>
  );
}

function Svg({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <svg className={`${styles.svg} ${className ?? ""}`} viewBox="0 0 20 20">
      {children}
    </svg>
  );
}

/** Crystal Ball: the card you wanted shows up inside the orb. */
export function CrystalBall({ on }: IconProps) {
  return (
    <Icon on={on}>
      <Svg>
        <circle className={styles.line} cx="10" cy="8.75" r="6.25" />
        <path className={styles.line} d="M6.25 18.25H13.75L12.25 15.25H7.75Z" />
        {/* The glint on the glass. */}
        <path className={styles.line} d="M5.4 8.2A4.75 4.75 0 0 1 7.2 5" />
      </Svg>
      <span className={`${styles.card} ${styles.ballCard}`} />
    </Icon>
  );
}

/** Scroll Rack: one card rises out of the rack; the others sink into it. */
const RACK = "M2 12.75H18V17.25A1 1 0 0 1 17 18.25H3A1 1 0 0 1 2 17.25Z";

export function ScrollRack({ on }: IconProps) {
  return (
    <Icon on={on}>
      <span className={`${styles.card} ${styles.rackCard} ${styles.rackSink}`} data-at="back" />
      <span className={`${styles.card} ${styles.rackCard} ${styles.rackRise}`} />
      <span className={`${styles.card} ${styles.rackCard} ${styles.rackSink}`} data-at="front" />
      <Svg>
        <path className={styles.knock} d={RACK} />
        <path className={styles.line} d={RACK} />
        {/* The rack's slots. */}
        <path className={styles.line} d="M6 15.5H8M12 15.5H14" />
      </Svg>
    </Icon>
  );
}

/** Sensei's Divining Top: it lands on the top of the library and wobbles. */
export function DiviningTop({ on }: IconProps) {
  return (
    <Icon on={on}>
      <span className={styles.library} />
      <span className={styles.spin}>
        <Svg>
          <path className={styles.line} d="M10 1.25V4.25" />
          <path
            className={styles.line}
            d="M10 4.25C13.5 4.25 16.25 6.25 16.25 8.75C16.25 11.25 12.5 13.75 10 16C7.5 13.75 3.75 11.25 3.75 8.75C3.75 6.25 6.5 4.25 10 4.25Z"
          />
          {/* The band of runes round its belly. */}
          <path className={styles.line} d="M4.5 9.25C7.5 10.5 12.5 10.5 15.5 9.25" />
        </Svg>
      </span>
    </Icon>
  );
}

/** Lantern of Insight: it swings and lights. */
const FLAME =
  "M10 8.25C11.25 9.75 11.75 10.75 11.75 11.75A1.75 1.75 0 0 1 8.25 11.75C8.25 10.75 8.75 9.75 10 8.25Z";

export function Lantern({ on }: IconProps) {
  return (
    <Icon on={on}>
      <span className={styles.swing}>
        <Svg>
          <circle className={styles.line} cx="10" cy="2.25" r="1.25" />
          <path className={styles.line} d="M10 3.5V5M7.5 5H12.5L13.5 6.5H6.5Z" />
          <rect className={styles.line} x="7" y="6.5" width="6" height="8.5" rx="1.5" />
          <path className={styles.line} d="M7.75 16.5H12.25" />
        </Svg>
        <span className={styles.flame}>
          <Svg>
            <path className={styles.solid} d={FLAME} />
          </Svg>
        </span>
        <span className={styles.rays}>
          <Svg>
            <path
              className={styles.line}
              d="M2.75 10.75H4.5M15.5 10.75H17.25M3.75 6.75L5 7.75M16.25 6.75L15 7.75"
            />
          </Svg>
        </span>
      </span>
    </Icon>
  );
}

/** Tome: a page turns over, and the card you wanted is on the next one. */
export function Tome({ on }: IconProps) {
  return (
    <Icon on={on}>
      <Svg>
        <path
          className={styles.line}
          d="M10 5.25C8 4 5 3.75 2.25 4.5V15.5C5 14.75 8 15 10 16.25C12 15 15 14.75 17.75 15.5V4.5C15 3.75 12 4 10 5.25Z"
        />
        <path className={styles.line} d="M10 5.25V16.25" />
        {/* Writing on the left-hand page. */}
        <path className={styles.line} d="M6.25 8H9.25M6.25 10.5H8.75M6.25 13H9.25" />
      </Svg>
      <span className={`${styles.card} ${styles.tomeCard}`} />
      <span className={styles.page} />
    </Icon>
  );
}
