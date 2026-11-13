"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { VARIANTS } from "./variants";

// The advanced-search icon (#235), round 2: a riff on Sliders. Ronny: only the
// icon itself and its animation for now; how it works in the search bar comes
// once it is refined. So the icon sits in a round button of the bar's size and
// colours, alone, at real size and three times the size. Either button turns
// "filters on" on and off; R replays it from off.

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VARIANTS.length ? v - 1 : 0;
}

const noSubscribe = () => () => {};

/** How long after a replay the icon turns on by itself. */
const REPLAY_DELAY = 400;

export function Harness() {
  // The version in the address (?v=2), read after hydration; a pick replaces it.
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [on, setOn] = useState(false);
  const replayTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(replayTimer.current), []);

  const pick = useCallback((i: number) => {
    clearTimeout(replayTimer.current);
    setPicked(i);
    setOn(false);
    setMount((m) => m + 1);
    const url = new URL(window.location.href);
    url.searchParams.set("v", String(i + 1));
    window.history.replaceState(null, "", url);
  }, []);
  const replay = useCallback(() => {
    clearTimeout(replayTimer.current);
    setOn(false);
    setMount((m) => m + 1);
    replayTimer.current = setTimeout(() => setOn(true), REPLAY_DELAY);
  }, []);
  const toggle = () => {
    clearTimeout(replayTimer.current);
    setOn(!on);
  };

  const variant = VARIANTS[current] ?? VARIANTS[0]!;
  const { Icon } = variant;
  const label = on ? "Advanced search, filters on" : "Advanced search";

  return (
    <div className={styles.page}>
      <Picker
        names={VARIANTS.map((v) => v.name)}
        current={current}
        onPick={pick}
        onReplay={replay}
      />

      <div className={styles.phone} data-frame="Icon" key={mount}>
        <div className={styles.stage}>
          <div className={styles.cell}>
            <button type="button" className={styles.button} aria-label={label} onClick={toggle}>
              <Icon on={on} />
            </button>
            <span className={styles.caption}>Real size</span>
          </div>
          <div className={styles.cell}>
            <button
              type="button"
              className={`${styles.button} ${styles.big}`}
              aria-label={label}
              onClick={toggle}
            >
              <Icon on={on} />
            </button>
            <span className={styles.caption}>Three times</span>
          </div>
        </div>
      </div>

      <div className={styles.label}>
        <p>
          <strong>{variant.name}</strong>: {on ? "filters on" : "no filters"}
        </p>
        <p>
          Press either button to turn filters on and off. Keys 1–{VARIANTS.length} or ←/→ switch
          versions; R plays it again from no filters.
        </p>
      </div>
    </div>
  );
}
