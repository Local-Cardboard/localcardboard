"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { filterSet } from "@/app/preview/search-bar-samples";
import { SearchBar } from "@/components/search-bar/SearchBar";
import { siteFont } from "@/components/site-font";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { GAP_CSS, VERSIONS } from "./versions";

// The ledger's colour (#235): the council's options for the card's ground,
// on the real search bar with sample filters on (versions.ts), and the gap
// above the line, 2px or 8px. R opens the ledger and closes it again.

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VERSIONS.length ? v - 1 : 0;
}

const noSubscribe = () => () => {};

/** Presses the line under the bar, as a tap would. */
const pressLine = (root: HTMLElement | null) =>
  root?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click();

const SETS = [
  { key: "simple", label: "3 filters" },
  { key: "and-or", label: "5 filters" },
  { key: "stress", label: "Long filters" },
];

// Something for the panel to float over, as the trending shelf will be.
const SHELF = [
  ["Sol Ring", "$1.11", "4 shops"],
  ["Llanowar Elves", "$0.25", "6 shops"],
  ["Cultivate", "$0.49", "3 shops"],
  ["Beast Within", "$1.89", "2 shops"],
  ["Swords to Plowshares", "$1.75", "5 shops"],
  ["Counterspell", "$1.20", "4 shops"],
];

export function Harness() {
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [setKey, setSetKey] = useState("and-or");
  const [on, setOn] = useState(true);
  const [text, setText] = useState("");
  const [gap, setGap] = useState<"2" | "8">("8");
  const filters = on ? filterSet(setKey) : [];
  const phone = useRef<HTMLDivElement>(null);

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => () => stopTimers(), []);

  const pick = useCallback((i: number) => {
    stopTimers();
    setPicked(i);
    setMount((m) => m + 1);
    const url = new URL(window.location.href);
    url.searchParams.set("v", String(i + 1));
    window.history.replaceState(null, "", url);
  }, []);

  // Plays it once: shut, opened, shut again.
  const replay = useCallback(() => {
    stopTimers();
    setOn(true);
    setMount((m) => m + 1);
    const press = () => pressLine(phone.current);
    timers.current = [setTimeout(press, 500), setTimeout(press, 1900)];
  }, []);

  const version = VERSIONS[current] ?? VERSIONS[0]!;

  return (
    <div className={styles.page}>
      <style>{[...VERSIONS.map((v) => v.css), GAP_CSS].join("\n")}</style>
      <Picker
        names={VERSIONS.map((v) => v.name)}
        current={current}
        onPick={pick}
        onReplay={replay}
      />

      <div
        ref={phone}
        key={mount}
        className={styles.phone}
        data-frame="Phone"
        data-version={version.key}
        data-gap={gap}
        style={siteFont}
      >
        <div className={styles.box} style={{ height: 56 }}>
          Top bar
        </div>
        <div className={styles.searchArea}>
          <SearchBar
            value={text}
            onChange={setText}
            filters={filters}
            onClearFilters={() => setOn(false)}
            onUndoClear={() => setOn(true)}
            onAdvancedSearch={() => setOn(!on)}
          />
        </div>
        <ul className={styles.shelf}>
          {SHELF.map(([name, price, shops]) => (
            <li key={name}>
              <span className={styles.art} aria-hidden="true" />
              <span className={styles.name}>{name}</span>
              <span className={styles.meta}>
                {price} · {shops}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className={styles.label}>
        <p>
          <strong>{version.name}</strong>: {version.axis}
        </p>
        <p>Filters</p>
        <div className={styles.samples}>
          {SETS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                stopTimers();
                setSetKey(s.key);
                setOn(true);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p>Gap between the bar and the line</p>
        <div className={styles.samples}>
          {(["2", "8"] as const).map((g) => (
            <button key={g} type="button" aria-pressed={gap === g} onClick={() => setGap(g)}>
              {g}px{g === "2" ? " (now)" : ""}
            </button>
          ))}
        </div>
        <p>
          Tap the line under the bar to open the ledger; tap outside or press Escape to close it.
          Keys 1–{VERSIONS.length} or ←/→ switch versions; R opens the ledger and closes it again.
          The motion inspector&rsquo;s slow motion works here too.
        </p>
      </div>
    </div>
  );
}
