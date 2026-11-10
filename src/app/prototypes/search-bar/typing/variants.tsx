import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { dissolve } from "./dissolve";
import styles from "./typing.module.css";

// What happens the moment a player starts to type a card name? (Ronny, Nov 9.)
// Round 1: Deal, Handoff, Pulse → Handoff, the words "Search cards" answer.
// Round 2: Lift, Push, Wipe, Scatter → Lift.
// Round 3 riffs on Lift from a component Ronny brought as the base (Aceternity
// UI's "Placeholders and Vanish Input"). It does three things: its placeholder
// leaves 15px upward and the next comes up from 5px below; it rotates through
// several placeholders; and typed text crumbles into particles. Each version
// here takes one of those. All are layers over the kept search bar (the
// field's own placeholder is hidden under them).

export interface TypingProps {
  /** What is in the bar. */
  text: string;
}

const WORDS = "Search cards";
const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/** The words, leaving upward and arriving from below. `timing` is how. */
function Words({
  show,
  words = WORDS,
  timing,
}: {
  show: boolean;
  words?: string;
  timing: "base" | "tuned";
}) {
  const still = useReducedMotion();
  const enter =
    timing === "base"
      ? { duration: 0.3, ease: "linear" as const }
      : { duration: 0.25, ease: EASE_OUT };
  const exit =
    timing === "base"
      ? { duration: 0.3, ease: "linear" as const }
      : { duration: 0.18, ease: EASE_OUT };
  return (
    <AnimatePresence mode="wait" initial={false}>
      {show && (
        <motion.span
          key={words}
          className={styles.words}
          aria-hidden
          initial={{ y: still ? 0 : 5, opacity: 0 }}
          animate={{ y: 0, opacity: 1, transition: enter }}
          exit={{ y: still ? 0 : -15, opacity: 0, transition: exit }}
        >
          {words}
        </motion.span>
      )}
    </AnimatePresence>
  );
}

/** Original: the base's own motion, as written: 15px up and out, 5px up and in, 300ms at a constant speed. */
export function Original({ text }: TypingProps) {
  return <Words show={text === ""} timing="base" />;
}

/**
 * Tuned: the same path, on our timing: it leaves in 180ms and arrives in
 * 250ms, starting fast and settling, like everything else in the bar.
 */
export function Tuned({ text }: TypingProps) {
  return <Words show={text === ""} timing="tuned" />;
}

/** What Rotate cycles through. The wording is Ronny's to change. */
const EXAMPLES = [WORDS, "Try Sol Ring", "Try Lightning Bolt", "Try Llanowar Elves"];

/**
 * Rotate: the base's rotating placeholder. Every three seconds the words lift
 * out and an example lifts in; the first letter lifts out whichever is
 * showing. It rests while the tab is hidden, and with reduced motion it stays
 * on "Search cards".
 */
export function Rotate({ text }: TypingProps) {
  const still = useReducedMotion();
  const [at, setAt] = useState(0);
  const empty = text === "";
  // Typing sends it back to the start: a cleared bar says "Search cards" again.
  if (!empty && at !== 0) setAt(0);
  useEffect(() => {
    if (!empty || still) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      timer = setInterval(() => setAt((n) => (n + 1) % EXAMPLES.length), 3000);
    };
    const onVisibility = () => {
      clearInterval(timer);
      if (document.visibilityState === "visible") start();
    };
    start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [empty, still]);
  return <Words show={empty} words={still ? WORDS : EXAMPLES[at]} timing="tuned" />;
}

/**
 * Crumble: the base's particles, on the words. At the first letter "Search
 * cards" breaks into dust from the left, where the letter lands, and is gone
 * in under half a second. It comes back the Tuned way.
 */
export function Crumble({ text }: TypingProps) {
  const still = useReducedMotion();
  const canvas = useRef<HTMLCanvasElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const empty = text === "";
  const was = useRef(empty);
  // The words are hidden at once when typing starts; the canvas draws them crumbling.
  const [crumbling, setCrumbling] = useState(false);
  useEffect(() => {
    const started = was.current && !empty;
    was.current = empty;
    if (!started || still || !canvas.current || !measure.current) return;
    setCrumbling(true);
    return dissolve({
      canvas: canvas.current,
      text: WORDS,
      like: measure.current,
      width: measure.current.getBoundingClientRect().width,
      from: "start",
      onDone: () => setCrumbling(false),
    });
  }, [empty, still]);
  return (
    <>
      {/* Never seen: it gives the canvas the words' font, colour and width. */}
      <span ref={measure} className={`${styles.words} ${styles.unseen}`} aria-hidden>
        {WORDS}
      </span>
      <canvas ref={canvas} className={styles.dust} aria-hidden />
      {still ? (
        <Words show={empty} timing="tuned" />
      ) : (
        <AnimatePresence initial={false}>
          {empty && !crumbling && (
            <motion.span
              key="words"
              className={styles.words}
              aria-hidden
              initial={{ y: 5, opacity: 0 }}
              animate={{ y: 0, opacity: 1, transition: { duration: 0.25, ease: EASE_OUT } }}
              // Gone in the same frame the dust appears in its place.
              exit={{ opacity: 0, transition: { duration: 0 } }}
            >
              {WORDS}
            </motion.span>
          )}
        </AnimatePresence>
      )}
    </>
  );
}

/**
 * Vanish: the base's particles where the base has them, on what was typed.
 * The first letter lifts the words out (Tuned). When the bar is cleared, the
 * typed text crumbles from its last letter back to its first, and then the
 * words lift in.
 */
export function Vanish({ text }: TypingProps) {
  const still = useReducedMotion();
  const canvas = useRef<HTMLCanvasElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  // What was in the bar a render ago. When more than one letter turns into
  // none, `vanishing` holds what was cleared until its dust has gone. It is set
  // in the same render, so the words never start to come back early.
  const [before, setBefore] = useState(text);
  const [vanishing, setVanishing] = useState<string | null>(null);
  if (before !== text) {
    setBefore(text);
    if (text !== "") setVanishing(null);
    else if (before.length > 1 && !still) setVanishing(before);
  }
  useEffect(() => {
    if (vanishing === null || !canvas.current || !measure.current) return;
    return dissolve({
      canvas: canvas.current,
      text: vanishing,
      like: measure.current,
      width: measure.current.getBoundingClientRect().width,
      from: "end",
      onDone: () => setVanishing(null),
    });
  }, [vanishing]);
  return (
    <>
      {/* Never seen: it gives the canvas the typed text's font, colour and width. */}
      <span
        ref={measure}
        className={`${styles.words} ${styles.typedLike} ${styles.unseen}`}
        aria-hidden
      >
        {vanishing}
      </span>
      <canvas ref={canvas} className={styles.dust} aria-hidden />
      <Words show={text === "" && vanishing === null} timing="tuned" />
    </>
  );
}

export const TYPING_VARIANTS = [
  { name: "Original", Layer: Original },
  { name: "Tuned", Layer: Tuned },
  { name: "Rotate", Layer: Rotate },
  { name: "Crumble", Layer: Crumble },
  { name: "Vanish", Layer: Vanish },
];

export const stageClass = styles.stage;
