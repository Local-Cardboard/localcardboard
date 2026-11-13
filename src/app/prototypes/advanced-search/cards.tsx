import type { CSSProperties, ReactNode } from "react";
import type { IconProps } from "./variants";
import styles from "./cards.module.css";

// Round 5's card icons (variants.tsx has the list). Ronny on round 4: the card
// itself should be filtered, not its text: "you enter the exact
// specifications out of 20k+ cards and it filters out to the one you were
// wanting", and one card behind the filter is too limiting. A council (Opus,
// Sol, Argon) proposed ideas before anything was built; Ronny picked four.
//
// Cards are Magic-shaped (about 0.72 as wide as tall), outlined in 1.5px,
// and filled with the button's colour (background: inherit) so a card in
// front hides the one behind. Cards are HTML boxes and move by transform and
// opacity; shapes that hold still (funnel, screen, brackets) are SVG and cut
// a gap round themselves in the button's colour (--knock). Each card's
// transform is written here for both states; cards.module.css holds the
// timing, which differs going on and going back.

type Box = { x: number; y: number; w: number; h: number };
type Pose = { dx?: number; dy?: number; r?: number; s?: number; o?: number };

function pose({ dx = 0, dy = 0, r = 0, s = 1 }: Pose): string {
  return `translate(${dx}px, ${dy}px) rotate(${r}deg) scale(${s})`;
}

function Card({
  box,
  rest,
  on,
  onPose,
  className,
  children,
}: {
  box: Box;
  rest: Pose;
  on: boolean;
  onPose: Pose;
  className?: string;
  children?: ReactNode;
}) {
  const p = on ? onPose : rest;
  return (
    <span
      className={`${styles.card} ${className ?? ""}`}
      style={
        {
          left: box.x,
          top: box.y,
          width: box.w,
          height: box.h,
          transform: pose(p),
          opacity: p.o ?? 1,
        } as CSSProperties
      }
    >
      {children}
    </span>
  );
}

function Icon({ on, children }: IconProps & { children: ReactNode }) {
  return (
    <span className={styles.icon} data-on={on || undefined} aria-hidden="true">
      {children}
    </span>
  );
}

/* 2. Funnel through: a few cards stand in a funnel's mouth, overlapping like
   a hand, and sink in; the one you wanted drops out of the spout. All three
   council members put it first or second. (Five small separate cards read as
   a crown at 20px; three bigger overlapping ones read as cards.) */

const FUNNEL = "M2 8H18L11.5 12.25V13H8.5V12.25Z";

export function FunnelThrough({ on }: IconProps) {
  const sink = { dy: 7, r: 0, s: 0.9, o: 0 };
  return (
    <Icon on={on}>
      <Card
        className={styles.ftIn}
        box={{ x: 4, y: 1.5, w: 5, h: 7 }}
        rest={{ r: -10 }}
        on={on}
        onPose={{ ...sink, dx: 3.5 }}
      />
      <Card
        className={styles.ftIn}
        box={{ x: 11, y: 1.5, w: 5, h: 7 }}
        rest={{ r: 10 }}
        on={on}
        onPose={{ ...sink, dx: -3.5 }}
      />
      <Card
        className={styles.ftIn}
        box={{ x: 7.5, y: 0.75, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={sink}
      />
      {/* The card that comes out is seen only below the spout, so it
          appears out of it, whole. */}
      <span className={styles.spout}>
        <Card
          className={styles.ftOut}
          box={{ x: 7.5, y: 0.25, w: 5, h: 6.5 }}
          rest={{ dy: -6.75, o: 0 }}
          on={on}
          onPose={{}}
        />
      </span>
      <svg className={styles.svg} viewBox="0 0 20 20">
        {/* The gap is cut only between the rim and the spout's end, so cards
            stand in the mouth right down to the rim, vanish behind the cone
            as they sink, and the card below comes out clear of it. */}
        <clipPath id="ft-below-rim">
          <rect x="0" y="8" width="20" height="5" />
        </clipPath>
        <path className={styles.knock} d={FUNNEL} clipPath="url(#ft-below-rim)" />
        <path className={styles.line} d={FUNNEL} />
      </svg>
    </Icon>
  );
}

/* 3. Sieve: three cards stand on a screen; the one you wanted falls through,
   and the rest stay caught above it, dimmed. The screen is 14.5px long, three
   whole dashes and gaps and a last dash, so it ends cleanly. */

const SCREEN = "M2.75 11.25H17.25";

export function Sieve({ on }: IconProps) {
  return (
    <Icon on={on}>
      <Card
        className={styles.svSide}
        box={{ x: 1.75, y: 3, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={{ o: 0.5 }}
      />
      <Card
        className={styles.svSide}
        box={{ x: 13.25, y: 3, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={{ o: 0.5 }}
      />
      <Card
        className={styles.svMid}
        box={{ x: 7.5, y: 3, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={{ dy: 9.25 }}
      />
      <svg className={styles.svg} viewBox="0 0 20 20">
        <path className={styles.knock} d={SCREEN} />
        <path className={`${styles.line} ${styles.dashed}`} d={SCREEN} />
      </svg>
    </Icon>
  );
}

/* 4. Gate: a funnel on its side, open to the left, with a short neck. A
   little deck waits at its mouth; the front card slides through the neck and
   out to the right, and the two behind it drop away. */

const GATE = "M6.5 2.25L11 6.5H13M6.5 17.75L11 13.5H13";

export function Gate({ on }: IconProps) {
  const drop = { dy: 2.5, o: 0 };
  return (
    <Icon on={on}>
      <Card
        className={styles.gtSide}
        box={{ x: 0.75, y: 4.5, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={drop}
      />
      <Card
        className={styles.gtSide}
        box={{ x: 1.75, y: 5.75, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={drop}
      />
      <Card
        className={styles.gtLead}
        box={{ x: 2.75, y: 7, w: 5, h: 7 }}
        rest={{}}
        on={on}
        onPose={{ dx: 11.5, dy: -0.5 }}
      />
      <svg className={styles.svg} viewBox="0 0 20 20">
        <path className={styles.knock} d={GATE} />
        <path className={styles.line} d={GATE} />
      </svg>
    </Icon>
  );
}

/* 5. Selection frame: three cards side by side in a pair of brackets; the
   two outside drop away and the one inside fills in solid, so a still icon
   says "filters on" without colour. */

const BRACKETS = "M7 1.75H4V18.25H7M13 1.75H16V18.25H13";

export function SelectionFrame({ on }: IconProps) {
  const fall = { dy: 3, o: 0 };
  return (
    <Icon on={on}>
      <Card
        className={styles.sfSide}
        box={{ x: 1, y: 4.5, w: 8, h: 11 }}
        rest={{}}
        on={on}
        onPose={fall}
      />
      <Card
        className={styles.sfSide}
        box={{ x: 11, y: 4.5, w: 8, h: 11 }}
        rest={{}}
        on={on}
        onPose={fall}
      />
      <svg className={styles.svg} viewBox="0 0 20 20">
        <path className={styles.knock} d={BRACKETS} />
        <path className={styles.line} d={BRACKETS} />
      </svg>
      <Card
        className={styles.sfKeep}
        box={{ x: 6, y: 4.5, w: 8, h: 11 }}
        rest={{}}
        on={on}
        onPose={{}}
      >
        <span className={styles.face} />
      </Card>
    </Icon>
  );
}
