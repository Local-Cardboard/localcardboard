import styles from "./typing.module.css";

// What happens the moment a player starts to type a card name? (Ronny, Nov 9.)
// Round 1 was Deal, Handoff, Pulse; he picked Handoff, his original thought:
// the words "Search cards" themselves answer. Round 2 riffs on it: four ways
// for those words to make room for the first letter and to come back when the
// bar is cleared. Each is a layer over the kept search bar (the field's own
// placeholder is hidden under it), so the bar is untouched until one is kept.
// They move once, on the first letter; later letters do nothing.

export interface TypingProps {
  /** There is text in the bar. */
  typed: boolean;
}

const WORDS = "Search cards";

/** Lift (round 1's Handoff): the words rise 8px and fade. */
export function Lift({ typed }: TypingProps) {
  return (
    <span className={`${styles.words} ${styles.lift}`} data-typed={typed || undefined} aria-hidden>
      {WORDS}
    </span>
  );
}

/** Push: the first letter shoves the words along the line, to the right, and they fade. */
export function Push({ typed }: TypingProps) {
  return (
    <span className={`${styles.words} ${styles.push}`} data-typed={typed || undefined} aria-hidden>
      {WORDS}
    </span>
  );
}

/** Wipe: the words are typed over. They are erased from the left, where the letter lands, without moving. */
export function Wipe({ typed }: TypingProps) {
  return (
    <span className={`${styles.words} ${styles.wipe}`} data-typed={typed || undefined} aria-hidden>
      {WORDS}
    </span>
  );
}

/** Scatter: the letters leave one after another, left to right, like cards dealt off a deck. */
export function Scatter({ typed }: TypingProps) {
  return (
    <span
      className={`${styles.words} ${styles.scatter}`}
      data-typed={typed || undefined}
      aria-hidden
    >
      {[...WORDS].map((letter, i) => (
        <span key={i} style={{ transitionDelay: `${i * 12}ms` }}>
          {letter}
        </span>
      ))}
    </span>
  );
}

export const TYPING_VARIANTS = [
  { name: "Lift", Layer: Lift },
  { name: "Push", Layer: Push },
  { name: "Wipe", Layer: Wipe },
  { name: "Scatter", Layer: Scatter },
];

export const stageClass = styles.stage;
