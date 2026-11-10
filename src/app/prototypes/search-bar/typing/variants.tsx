import styles from "./typing.module.css";

// Three answers to one question (Ronny, Nov 9): what happens the moment a
// player starts to type a card name? Each lives beside the kept search bar as
// a layer over it, so the bar itself is untouched until one is kept. They play
// once, on the first letter; later letters do nothing (typing is too frequent
// to animate).

export interface TypingProps {
  /** Counts each time the bar goes from empty to typed; 0 until the first. */
  started: number;
  /** There is text in the bar. */
  typed: boolean;
}

/**
 * Deal: the deck answers. A card leaves the top of the deck and slides toward
 * the first letter, fading as it goes, as if dealt onto the name being typed.
 */
export function Deal({ started }: TypingProps) {
  if (started === 0) return null;
  return (
    <svg key={started} className={styles.deal} viewBox="0 0 18 9" aria-hidden="true">
      <polygon points="10,0 18,4 8,9 0,5" />
    </svg>
  );
}

/**
 * Handoff: the words answer. "Search cards" doesn't blink out: it lifts away
 * as the first letter lands, and settles back when the bar is cleared.
 */
export function Handoff({ typed }: TypingProps) {
  return (
    <span className={styles.handoff} data-typed={typed || undefined} aria-hidden="true">
      Search cards
    </span>
  );
}

/**
 * Pulse: the bar answers. Its green outline sends one ring outward and it
 * fades: the bar heard the first letter.
 */
export function Pulse({ started }: TypingProps) {
  if (started === 0) return null;
  return <span key={started} className={styles.pulse} aria-hidden="true" />;
}

export const TYPING_VARIANTS = [
  { name: "Deal", Layer: Deal, className: undefined },
  { name: "Handoff", Layer: Handoff, className: styles.handoffStage },
  { name: "Pulse", Layer: Pulse, className: undefined },
];

export const stageClass = styles.stage;
