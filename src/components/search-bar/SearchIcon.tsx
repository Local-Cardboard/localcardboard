import { useEffect, useRef, useState } from "react";
import styles from "./search-bar.module.css";

/**
 * What the icon is doing:
 * - `rest`: the magnifier players expect;
 * - `deck`: three stacked cards (the bar is in use);
 * - `shuffle`: the deck shuffles twice, then calls `onShuffled`;
 * - `load`: it shuffles until told otherwise (a search is loading);
 * - `found`: the top card lifts and turns Amber (the search finished).
 */
export type SearchIconState = "rest" | "deck" | "shuffle" | "load" | "found";

// Drawn on a 24px grid (Ronny picked 24 from 20, 24 and 28 on his phone, Nov
// 9, 2026: at 20 the cards blurred together). Where the cards sit and how far
// they move is in the stylesheet, beside the motion.

/** One card, seen at an angle: two across for one down, so its edges land on pixels. */
const CARD = "10,0 18,4 8,9 0,5";

/** The search bar's icon, made by Ronny and Claude (Nov 9, 2026) from Ronny's deck-search icon. */
export function SearchIcon({
  state,
  onShuffled,
}: {
  state: SearchIconState;
  onShuffled?: () => void;
}) {
  // A shuffle is never cut off part-way, which would snap the cards back: the
  // icon finishes the run it is in (400ms at most) and then takes its new state.
  const top = useRef<SVGGElement>(null);
  const [drawn, setDrawn] = useState(state);
  const shuffles = drawn === "shuffle" || drawn === "load";
  if (state !== drawn && !shuffles) setDrawn(state);
  useEffect(() => {
    if (state === drawn) return;
    let wait = 0;
    const run = top.current
      ?.getAnimations()
      .find((a) => "animationName" in a && a.playState === "running");
    const timing = run?.effect?.getComputedTiming();
    if (run && timing && typeof timing.duration === "number" && timing.duration > 0) {
      // In the animation's own time: not divided by its playbackRate. A page slowed by
      // the motion inspector slows that rate and this timer alike, so dividing counted
      // the slow-down twice (16× at 0.25×); nothing else on the site changes the rate.
      wait = timing.duration - (Number(run.currentTime ?? 0) % timing.duration);
    }
    const timer = setTimeout(() => setDrawn(state), wait);
    return () => clearTimeout(timer);
  }, [state, drawn]);

  return (
    // Decoration: the field beside it is already labelled "Search cards".
    <svg className={styles.icon} data-state={drawn} viewBox="0 0 24 24" aria-hidden="true">
      <g className={styles.glass}>
        <circle cx="11" cy="11" r="6.25" />
        <path d="M16 16 20.5 20.5" />
      </g>
      <g className={`${styles.card} ${styles.incoming}`}>
        <polygon className={styles.tone3} points={CARD} />
      </g>
      <g className={`${styles.card} ${styles.low}`}>
        <polygon className={styles.tone3} points={CARD} />
        <polygon className={`${styles.tone2} ${styles.over}`} points={CARD} />
      </g>
      <g className={`${styles.card} ${styles.mid}`}>
        <polygon className={styles.tone2} points={CARD} />
        <polygon className={`${styles.tone1} ${styles.over}`} points={CARD} />
      </g>
      <g
        ref={top}
        className={`${styles.card} ${styles.top}`}
        // Only this group's own animation counts: the two shuffles are done.
        onAnimationEnd={(e) => {
          if (e.target === e.currentTarget) onShuffled?.();
        }}
      >
        <polygon className={styles.tone1} points={CARD} />
        <polygon className={`${styles.foundTone} ${styles.over}`} points={CARD} />
      </g>
    </svg>
  );
}
