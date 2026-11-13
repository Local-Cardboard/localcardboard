import styles from "./variants.module.css";

// Three versions of the clear icon, 16px, in the bar's icon gray. `shown` is
// whether there is typed text to clear: each version comes in when the first
// letter is typed and goes when the bar is emptied (by this button or by
// deleting). Lines are 1.5px, like the other icons.
//
// - Plain: a bare ×, the lightest. Its two strokes draw themselves in, one
//   after the other, as if written; it shrinks away when the bar is cleared.
// - Disc: a gray disc with the × cut out of it, iOS's search-field clear. It
//   pops in from small, the × a beat after the disc.
// - Erase: a backspace key, a tag pointing left with a × in it. It says
//   "erase what you typed" rather than "close". Clearing sweeps it leftward,
//   the way backspace goes.

type IconProps = { shown: boolean };

function Plain({ shown }: IconProps) {
  return (
    <span className={styles.plain} data-shown={shown || undefined} aria-hidden="true">
      <span className={`${styles.stroke} ${styles.down}`}>
        <span className={styles.ink} />
      </span>
      <span className={`${styles.stroke} ${styles.up}`}>
        <span className={styles.ink} />
      </span>
    </span>
  );
}

function Disc({ shown }: IconProps) {
  return (
    <span className={styles.disc} data-shown={shown || undefined} aria-hidden="true">
      <span className={styles.face} />
      <span className={styles.cross}>
        <span className={`${styles.cut} ${styles.down}`} />
        <span className={`${styles.cut} ${styles.up}`} />
      </span>
    </span>
  );
}

function Erase({ shown }: IconProps) {
  return (
    <span className={styles.erase} data-shown={shown || undefined} aria-hidden="true">
      <span className={styles.slide}>
        <svg className={styles.tag} width="16" height="16" viewBox="0 0 16 16" fill="none">
          <path
            d="M5.75 3.25H12.75Q14.75 3.25 14.75 5.25V10.75Q14.75 12.75 12.75 12.75H5.75L1.5 8Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
        <span className={styles.mark}>
          <span className={`${styles.small} ${styles.down}`} />
          <span className={`${styles.small} ${styles.up}`} />
        </span>
      </span>
    </span>
  );
}

export const VARIANTS = [
  { name: "Plain", Icon: Plain },
  { name: "Disc", Icon: Disc },
  { name: "Erase", Icon: Erase },
];
