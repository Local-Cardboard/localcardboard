import { type CSSProperties, useEffect, useRef, useState } from "react";
import styles from "./search-bar.module.css";

/**
 * What the icon is doing:
 * - `rest`: the magnifier players expect;
 * - `deck`: three stacked cards (the bar is in use);
 * - `shuffle`: the deck shuffles twice, then calls `onShuffled`;
 * - `load`: it shuffles until told otherwise (a search is loading);
 * - `found`: the top card lifts and turns Wheat (the search finished).
 */
export type SearchIconState = "rest" | "deck" | "shuffle" | "load" | "found";

export type SearchIconSize = 20 | 24 | 28;

/**
 * The icon at each size, drawn on that size's own grid (the viewBox is the
 * size), so nothing lands between pixels:
 * - `card`: one card seen at an angle, two across for one down;
 * - `x`, `y`: where the top card sits; `step`: how far apart the cards are;
 * - `fly`: how far a shuffled card travels, across and down;
 * - `lift`: how high the found card rises;
 * - the magnifier: its lens (centre `lens`, radius `r`), handle and line weight.
 */
const SIZES: Record<
  SearchIconSize,
  {
    card: string;
    x: number;
    y: number;
    step: number;
    fly: [number, number];
    lift: number;
    lens: number;
    r: number;
    handle: [number, number];
    stroke: number;
  }
> = {
  20: {
    card: "8,0 14,3 6,7 0,4",
    x: 3,
    y: 4,
    step: 3,
    fly: [2, 1],
    lift: 2,
    lens: 9,
    r: 5.25,
    handle: [13.25, 17],
    stroke: 1.5,
  },
  24: {
    card: "10,0 18,4 8,9 0,5",
    x: 3,
    y: 4,
    step: 4,
    fly: [4, 2],
    lift: 3,
    lens: 11,
    r: 6.25,
    handle: [16, 20.5],
    stroke: 1.75,
  },
  28: {
    card: "12,0 20,4 8,10 0,6",
    x: 4,
    y: 5,
    step: 4,
    fly: [4, 2],
    lift: 4,
    lens: 13,
    r: 7.25,
    handle: [18.5, 24],
    stroke: 2,
  },
};

/** The search bar's icon, made by Ronny and Claude (Nov 9, 2026) from Ronny's deck-search icon. */
export function SearchIcon({
  state,
  size = 24,
  onShuffled,
}: {
  state: SearchIconState;
  size?: SearchIconSize;
  onShuffled?: () => void;
}) {
  const g = SIZES[size];
  const CARD = g.card;
  const vars = {
    "--x": `${g.x}px`,
    "--y": `${g.y}px`,
    "--step": `${g.step}px`,
    "--fx": `${g.fly[0]}px`,
    "--fy": `${g.fly[1]}px`,
    "--lift": `${g.lift}px`,
    "--lens": `${g.lens}px`,
    "--stroke": g.stroke,
  } as CSSProperties;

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
      const into = Number(run.currentTime ?? 0) % timing.duration;
      wait = (timing.duration - into) / (run.playbackRate || 1);
    }
    const timer = setTimeout(() => setDrawn(state), wait);
    return () => clearTimeout(timer);
  }, [state, drawn]);

  return (
    // Decoration: the field beside it is already labelled "Search cards".
    <svg
      className={styles.icon}
      data-state={drawn}
      viewBox={`0 0 ${size} ${size}`}
      style={vars}
      aria-hidden="true"
    >
      <g className={styles.glass}>
        <circle cx={g.lens} cy={g.lens} r={g.r} />
        <path d={`M${g.handle[0]} ${g.handle[0]} ${g.handle[1]} ${g.handle[1]}`} />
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
