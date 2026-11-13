"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { filterSet } from "@/app/preview/search-bar-samples";
import { SearchBar } from "@/components/search-bar/SearchBar";
import bar from "@/components/search-bar/search-bar.module.css";
import { siteFont } from "@/components/site-font";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { VERSIONS } from "./versions";

// The ledger's line, shut (#235): versions narrower than the row, on the real
// search bar with sample filters on (versions.ts). R opens the ledger and
// closes it again.

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VERSIONS.length ? v - 1 : 0;
}

const noSubscribe = () => () => {};

/** Presses the line under the bar, as a tap would. */
const pressLine = (root: HTMLElement | null) =>
  root?.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click();

/**
 * How wide the line's own words are, from its left padding to the arrow's
 * end, and what is left of the row: --chip-w and --chip-rest on the phone.
 * Measured with the arrow pushed against the words, whichever version shows.
 */
function measure(phone: HTMLElement) {
  const line = phone.querySelector<HTMLElement>(`.${bar.line}`);
  const words = line?.querySelector<HTMLElement>(`.${bar.lineWords}`);
  const chevron = line?.querySelector<HTMLElement>(`.${bar.chevron}`);
  if (!line || !words || !chevron) return;
  const more = line.querySelector<HTMLElement>(`.${bar.more}`);
  // The words' natural width, the "+3" and the arrow, the gaps and the paddings.
  const natural =
    14 + words.scrollWidth + (more ? 8 + more.offsetWidth : 0) + 8 + chevron.offsetWidth + 12;
  const w = Math.min(Math.ceil(natural), line.clientWidth);
  phone.style.setProperty("--chip-w", `${w}px`);
  phone.style.setProperty("--chip-rest", `${line.clientWidth - w}px`);
}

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
];

export function Harness() {
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [setKey, setSetKey] = useState("and-or");
  const [on, setOn] = useState(true);
  const [text, setText] = useState("");
  const [width, setWidth] = useState<375 | 430>(375);
  const filters = on ? filterSet(setKey) : [];
  const phone = useRef<HTMLDivElement>(null);

  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => () => stopTimers(), []);

  // Measured again whenever the phone's contents or size change.
  useEffect(() => {
    const el = phone.current;
    if (!el) return;
    const run = () => measure(el);
    run();
    const mo = new MutationObserver(run);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    const ro = new ResizeObserver(run);
    ro.observe(el);
    document.fonts?.ready.then(run);
    return () => {
      mo.disconnect();
      ro.disconnect();
    };
  }, [mount]);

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
      <style>{VERSIONS.map((v) => v.css).join("\n")}</style>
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
        style={{ ...siteFont, width }}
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
              aria-pressed={on && setKey === s.key}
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
        <p>Phone width</p>
        <div className={styles.samples}>
          {([375, 430] as const).map((w) => (
            <button key={w} type="button" aria-pressed={width === w} onClick={() => setWidth(w)}>
              {w}px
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
