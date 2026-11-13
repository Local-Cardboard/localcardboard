import styles from "./variants.module.css";

// The clear icon, round 2: a riff on Disc with some transparency (Ronny, Nov
// 13: the solid disc overpowers the card icon beside it). Round 1 was Plain
// (a bare × that wrote itself in), Disc, and Erase (a backspace key).
//
// Every version is 16px, in the bar's icon gray, and comes and goes the same
// way: it pops in from half size, the × a beat after the disc, and shrinks
// away when the bar is emptied. Only the drawing differs.
//
// - Disc: round 1's, solid, as the yardstick.
// - Faded: the same drawing at half strength. The × is still cut out, so it
//   reads as the bar showing through.
// - Tint: a faint disc with a solid × on it. The × carries the contrast and
//   the disc is only a soft target behind it.
// - Small: a 14px disc at 70%, lighter by size as well as by strength.

type IconProps = { shown: boolean };

function makeDisc(look: string | undefined) {
  return function Disc({ shown }: IconProps) {
    return (
      <span
        className={`${styles.disc} ${look ?? ""}`}
        data-shown={shown || undefined}
        aria-hidden="true"
      >
        <span className={styles.face} />
        <span className={styles.cross}>
          <span className={`${styles.cut} ${styles.down}`} />
          <span className={`${styles.cut} ${styles.up}`} />
        </span>
      </span>
    );
  };
}

export const VARIANTS = [
  { name: "Disc", Icon: makeDisc(undefined) },
  { name: "Faded", Icon: makeDisc(styles.faded) },
  { name: "Tint", Icon: makeDisc(styles.tint) },
  { name: "Small", Icon: makeDisc(styles.small) },
];
