import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import styles from "./typing.module.css";

// What happens the moment a player starts to type a card name? (Ronny, Nov 9.)
// Round 1: Deal, Handoff, Pulse → Handoff, the words "Search cards" answer.
// Round 2: Lift, Push, Wipe, Scatter → Lift.
// Round 3, from a component Ronny brought as the base (Aceternity UI's
// "Placeholders and Vanish Input"): Original, Tuned, Rotate, Crumble, Vanish →
// Original: the words leave 15px upward and come back up from 5px below, each
// over 300ms at a constant speed.
// Round 4 riffs on Original. Ronny: the two distances don't match, and it
// looks janky. Here they match: two paths (back down the way it left, or on
// through from below), each at 15px and at 5px. The timing is Original's.
// All are layers over the kept search bar (the field's own placeholder is
// hidden under them).

export interface TypingProps {
  /** What is in the bar. */
  text: string;
}

/** Original's timing: 300ms, constant speed. */
const TIMING = { duration: 0.3, ease: "linear" as const };

/**
 * The words leave upward by `distance` when typing starts. When the bar is
 * cleared they come back over the same distance: `back` down the way they
 * left, or `through` up from below.
 */
function Words({
  text,
  distance,
  path,
}: TypingProps & { distance: number; path: "back" | "through" }) {
  const still = useReducedMotion();
  const from = path === "back" ? -distance : distance;
  return (
    <AnimatePresence mode="wait" initial={false}>
      {text === "" && (
        <motion.span
          key="words"
          className={styles.words}
          aria-hidden
          initial={{ y: still ? 0 : from, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: still ? 0 : -distance, opacity: 0 }}
          transition={TIMING}
        >
          Search cards
        </motion.span>
      )}
    </AnimatePresence>
  );
}

export const TYPING_VARIANTS = [
  {
    name: "Back 15",
    Layer: (p: TypingProps) => <Words {...p} distance={15} path="back" />,
  },
  {
    name: "Back 5",
    Layer: (p: TypingProps) => <Words {...p} distance={5} path="back" />,
  },
  {
    name: "Through 15",
    Layer: (p: TypingProps) => <Words {...p} distance={15} path="through" />,
  },
  {
    name: "Through 5",
    Layer: (p: TypingProps) => <Words {...p} distance={5} path="through" />,
  },
];

export const stageClass = styles.stage;
