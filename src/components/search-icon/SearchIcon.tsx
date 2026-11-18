import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import styles from "./search-icon.module.css";

/**
 * What the icon is doing:
 * - `rest`: the magnifier players expect;
 * - `deck`: a fan of three cards (the field is in use, and empty);
 * - `stack`: the cards as a tight stack, still (something is typed, and
 *   nothing was found for it);
 * - `load`: the cards gather into the stack and shuffle, for as long as the
 *   player types or a search is in flight. A shuffle only ever means that;
 * - `hint`: the cards half open and the centre card, Amber, pokes out a
 *   little (a match while the player is still typing: "it might be this one");
 * - `found`: the stack fans out and the centre card lifts and turns Amber
 *   (the search finished).
 */
export type SearchIconState = "rest" | "deck" | "stack" | "load" | "hint" | "found";

// One run of the shuffle (search-icon.module.css, part 3), and when in it the
// cards swap places unseen.
const RUN_MS = 600;
const SWAP_MS = 240;
// How long the cards take to gather into the stack before the first run: from
// the fan (or a found card), and from the magnifier (whose lens first becomes
// a card). From the stack they are already there.
// The first run starts a little before they have settled, so the two read as
// one move; they are home well before the run's swap, 240ms in.
const GATHER_MS: Partial<Record<SearchIconState, number>> = { rest: 180, stack: 0 };
const GATHER_FROM_FAN_MS = 120;
// How long the cards take to go when a search is ended early (part 2).
const LEAVE_MS = 220;
// A run's end caught this late or less is close enough: the cards have barely
// left the stack, and are put back on it unseen.
const LATE_MS = 40;
// A wait for a run's end that fires later than that (a busy phone) still
// stops on the end it waited for, up to this late, rather than playing a
// whole extra run (the council, Nov 13). settle() puts the cards back on that
// end, which is the pose this far into the next run: at 60ms, under 1px.
// Later than that, one extra run is the lesser fault.
const OVERSHOT_MS = 60;

const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)");
const onReducedMotion = (changed: () => void) => {
  const query = reducedMotion();
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};

/** The shuffle's animations: each card's movement and each face's grey. */
const shuffle = (icon: HTMLElement | null) =>
  [...(icon?.querySelectorAll("[data-move], [data-face]") ?? [])].flatMap((el) =>
    el.getAnimations().filter((a) => "animationName" in a),
  );

/** Puts the paused shuffle on the nearest run boundary, movement and greys alike. */
function settle(icon: HTMLElement | null) {
  for (const a of shuffle(icon)) {
    if (a.playState === "paused") {
      a.currentTime = Math.round(Number(a.currentTime ?? 0) / RUN_MS) * RUN_MS;
    }
  }
}

/**
 * The state the icon draws. A shuffle run is never cut part-way, which would
 * snap the cards back: when the shuffling is over, the state drawn waits for
 * the end of the run in progress on the element `run` points at. And a
 * shuffle asked for always plays one whole run, even when its answer comes
 * before the cards have gathered: one letter, one shuffle.
 *
 * The one exception: back to the magnifier. Someone tapped or clicked away,
 * so the icon answers at once. `leaving` is true for LEAVE_MS while the cards,
 * held where they are, go; then "rest" is drawn.
 */
function useDrawnState(state: SearchIconState) {
  const run = useRef<HTMLSpanElement>(null);
  const [drawn, setDrawn] = useState(state);
  const loading = drawn === "load";
  // Where the shuffle's clock stood when this shuffle was asked for: a run
  // boundary, since it only ever pauses on one.
  const began = useRef(0);
  useEffect(() => {
    if (!loading) return;
    const clock = run.current?.getAnimations().find((a) => "animationName" in a);
    began.current = Math.round(Number(clock?.currentTime ?? 0) / RUN_MS) * RUN_MS;
  }, [loading]);
  // The field was emptied mid-run: the fan opens while the run plays out under
  // it (`tail` keeps the shuffle going to the run's end).
  const [tail, setTail] = useState(false);
  const tailOver = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tailFrame = useRef(0);
  const stopTailTimers = useCallback(() => {
    clearTimeout(tailOver.current);
    cancelAnimationFrame(tailFrame.current);
  }, []);
  // A search in flight, or an emptied field's last run, is held while it
  // leaves (data-out: the cards stop where they are and draw in); anything
  // else is drawn at once.
  const holding = loading || (tail && state === "rest");
  if (state !== drawn && !holding) setDrawn(state);
  useEffect(() => stopTailTimers, [stopTailTimers]);
  const endTail = useCallback(() => {
    stopTailTimers();
    setTail(false);
  }, [stopTailTimers]);
  // Ends the tail on its run's end. Caught before the next run's swap (on
  // time, or late on a busy phone), it ends there and settle() puts the cards
  // back: under the open fan the swap would show, so a whole extra run is the
  // worse fault (the council, Nov 13). Caught early, or past that swap, it
  // looks again at the next end. While the clock is paused (the field being
  // left), it waits; the leave ends the tail itself. The clock is read in a
  // frame, not in the timer: after a long task Chromium's clock, read from a
  // timer, still says the last frame before it, which once let a whole extra
  // run play under the fan (the council, Nov 13).
  const endTailOnRunEnd = useCallback(() => {
    const check = () => {
      const clock = run.current?.getAnimations().find((a) => "animationName" in a);
      const into = Number(clock?.currentTime ?? 0) % RUN_MS;
      if (!clock) return setTail(false);
      if (clock.playState === "running" && into < SWAP_MS) return setTail(false);
      tailOver.current = setTimeout(
        () => (tailFrame.current = requestAnimationFrame(check)),
        Math.max(30, RUN_MS - into),
      );
    };
    tailFrame.current = requestAnimationFrame(check);
  }, []);
  useEffect(() => {
    if (state === drawn) return;
    let timer: ReturnType<typeof setTimeout>;
    // The run end this wait is for, so a late timer still stops there. It
    // lives as long as this one wait: a letter typed meanwhile starts a new
    // wait, which owes that letter its own run.
    let end: number | null = null;
    const draw = () => {
      const clock = run.current?.getAnimations().find((a) => "animationName" in a);
      const moves = clock && !reducedMotion().matches;
      if (state === "rest" || !moves) {
        // Once the leave is over, out of sight, an emptied field's last run
        // ends too: left on, it would play on the next tap (the council).
        if (state === "rest") endTail();
        return setDrawn(state);
      }
      // In the animation's own time: not divided by its playbackRate. A page
      // slowed by the motion inspector slows that rate and these timers
      // alike, so dividing would count the slow-down twice.
      const now = Number(clock.currentTime ?? 0);
      const into = now % RUN_MS;
      const running = clock.playState === "running";
      // Emptied (the fan, as on the first tap): the letter is gone, so no run
      // is owed (Ronny, Nov 13; the council). Still gathering, the fan opens
      // at once. Mid-run, it waits for the swap, which is unseen only with
      // the cards on the stack's places, and then opens over the rest of the
      // run, so the cards come home and fan out as one move.
      if (state === "deck") {
        if (!running || into <= LATE_MS) return setDrawn(state);
        if (into <= SWAP_MS) {
          timer = setTimeout(draw, SWAP_MS + 1 - into);
          return;
        }
        stopTailTimers();
        setTail(true);
        tailOver.current = setTimeout(endTailOnRunEnd, RUN_MS - into);
        return setDrawn(state);
      }
      if (!running) {
        // The cards are still gathering. A shuffle asked for is owed one
        // whole run (one letter, one shuffle): look again shortly.
        timer = setTimeout(draw, 30);
        return;
      }
      // The run end this was waiting for has passed, by a little or (on a
      // busy phone) by more: stop there; settle() puts the cards back on it.
      if (end !== null && now >= end && now - end <= OVERSHOT_MS) return setDrawn(state);
      // Stop on a run's end. Part-way through, wait for it, and for the
      // first run, however soon the answer came.
      const owed = now - began.current < RUN_MS - LATE_MS;
      if (into > LATE_MS || owed) {
        end = now - into + RUN_MS;
        timer = setTimeout(draw, RUN_MS - into);
      } else setDrawn(state);
    };
    timer = setTimeout(draw, state === "rest" ? LEAVE_MS : 0);
    return () => clearTimeout(timer);
  }, [state, drawn, endTail, endTailOnRunEnd, stopTailTimers]);
  // Leaving the field ends a search early: the cards hold where they are and
  // draw in, also when an emptied field's last run is still playing out.
  return { drawn, run, tail, endTail, leaving: (loading || tail) && state === "rest" };
}

/**
 * An upright card, 8 by 11, standing 6px above the pivot (12, 22) the fan
 * turns on. Cards are HTML boxes, not SVG shapes, so that each is its own
 * layer and its movement runs on the compositor: Safari and Firefox draw
 * movement inside an SVG on the main thread, where it dropped frames. It
 * carries its three greys as faces, one showing (the stylesheet says why).
 */
function Card({ found = false }: { found?: boolean }) {
  return (
    <>
      {[0, 1, 2].map((grey) => (
        <span key={grey} className={styles.card} data-face={grey} />
      ))}
      {found && <span className={`${styles.card} ${styles.found}`} />}
    </>
  );
}

/**
 * The deck-search icon, made by Ronny and Claude (Nov 9 to 11, 2026) from
 * Ronny's deck-search icon and his video of a mash shuffle.
 *
 * Three cards in three greys. While a search is in flight the top card is cut
 * off to the right and pushed back in behind the other two, so every card
 * comes out of the stack in a new place; the cards stay a stack and fan out
 * once, when the search ends. A search ended early stops where it is and
 * morphs back into the magnifier. How, and why it is built this way, is in
 * search-icon.module.css.
 */
export function SearchIcon({ state }: { state: SearchIconState }) {
  const { drawn, run, tail, endTail, leaving } = useDrawnState(state);
  const icon = useRef<HTMLSpanElement>(null);
  // The state drawn before this one: coming from the magnifier, the cards
  // wait for the lens to become a card before they move.
  const [seen, setSeen] = useState({ now: drawn, from: drawn });
  if (seen.now !== drawn) setSeen({ now: drawn, from: seen.now });
  const loading = drawn === "load";
  // The shuffle plays (data-go) once the cards have gathered, and pauses the
  // moment the search is over. A pause lands within a frame of the end of a
  // run, either side, so it is then put on that boundary: the cards exactly
  // on the stack, the greys exactly between two swaps.
  const [gathered, setGathered] = useState(false);
  if (!loading && gathered) setGathered(false);
  // Typing again while an emptied field's last run plays out: the shuffle is
  // already going, so it simply goes on.
  if (loading && tail && !gathered) setGathered(true);
  const go = (loading && gathered) || tail;
  const gatherMs = GATHER_MS[seen.from] ?? GATHER_FROM_FAN_MS;
  useEffect(() => {
    if (!loading || gathered) return;
    const timer = setTimeout(() => setGathered(true), gatherMs);
    return () => clearTimeout(timer);
  }, [loading, gathered, gatherMs]);
  useEffect(() => {
    if (!go) settle(icon.current);
  }, [go]);
  // Reduced motion: the shuffle never plays (the stylesheet's play rule).
  // Switched on or off mid-search, the shuffle is put on a run boundary and
  // the cards gather afresh, so it never resumes part-way or while they are
  // gathering.
  const reduced = useSyncExternalStore(
    onReducedMotion,
    () => reducedMotion().matches,
    () => false,
  );
  useEffect(
    () =>
      onReducedMotion(() => {
        // Whatever was playing stops here, an emptied field's last run too:
        // left going, it would play on under the open fan once motion is
        // back, and show the run's hidden swap (the council, Nov 13).
        endTail();
        setGathered(false);
        settle(icon.current);
        // The cards may be anywhere between the fan and the stack now: give
        // them the fan's full time to gather, wherever they came from.
        setSeen((was) => ({ ...was, from: "deck" }));
      }),
    [endTail],
  );
  // With reduced motion a search in flight shows as the cards fading to 70%
  // and back (Ronny's pick over 55%). It is run from here, not from CSS, so
  // that when the search ends the cards come back from wherever the fade was
  // instead of jumping, and so that it leaves the fan's own fade-out alone.
  const cards = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = cards.current;
    if (!el || !reduced || !loading) return;
    // The curve is on each keyframe, so the fade rests at full and at 70%;
    // as an option it would shape the whole 600ms into a blink. It is the
    // shuffle's own gentle curve (--shuffle), over a run: a letter keeps the
    // search going 300ms, half a pulse, so one letter fades to 70% and then
    // settles back. On the house curve over 1000ms the cards sat still for
    // 200ms and then blinked (the council, Nov 13).
    const css = getComputedStyle(el);
    const ease = css.getPropertyValue("--shuffle").trim() || "ease-in-out";
    const settleEase = css.getPropertyValue("--in").trim() || "ease-out";
    const pulse = el.animate(
      [{ opacity: 1, easing: ease }, { opacity: 0.7, easing: ease }, { opacity: 1 }],
      { duration: RUN_MS, iterations: Infinity },
    );
    return () => {
      const from = getComputedStyle(el).opacity;
      pulse.cancel();
      el.animate([{ opacity: from }, { opacity: 1 }], {
        duration: 150,
        easing: settleEase,
      });
    };
  }, [reduced, loading]);
  return (
    // Decoration: the field beside it is already labelled "Search cards".
    <span
      ref={icon}
      className={styles.icon}
      data-state={drawn}
      data-go={go || undefined}
      data-out={leaving || undefined}
      data-from={seen.from}
      aria-hidden="true"
    >
      {/* The magnifier, drawn so that it can become a card: its lens is a rect
          whose corners are fully round (a circle of radius 6.25 about 11, 11),
          and the stylesheet turns that rect into a card lying under the closed
          fan, and back. */}
      <svg className={styles.glass} viewBox="0 0 24 24">
        <rect className={styles.lens} x="4.75" y="4.75" width="12.5" height="12.5" rx="6.25" />
        <path className={styles.handle} d="M16 16 20.5 20.5" pathLength="1" />
      </svg>
      <span className={styles.deck}>
        <span ref={cards} className={styles.cards}>
          <span className={`${styles.place} ${styles.left} ${styles.tl}`}>
            <span ref={run} className={`${styles.move} ${styles.l}`} data-move>
              <Card />
            </span>
          </span>
          <span className={`${styles.place} ${styles.centre} ${styles.tc}`}>
            <span className={`${styles.move} ${styles.c}`} data-move>
              <Card found />
            </span>
          </span>
          <span className={`${styles.place} ${styles.right} ${styles.tr}`}>
            <span className={`${styles.move} ${styles.r}`} data-move>
              <Card />
            </span>
          </span>
        </span>
      </span>
    </span>
  );
}
