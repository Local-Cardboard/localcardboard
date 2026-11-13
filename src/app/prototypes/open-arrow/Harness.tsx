"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { filterSet } from "@/app/preview/search-bar-samples";
import { SearchBar } from "@/components/search-bar/SearchBar";
import bar from "@/components/search-bar/search-bar.module.css";
import { siteFont } from "@/components/site-font";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { VARIANTS } from "./variants";

// The open arrow (#235), on its own page for quick reference. The search bar
// here is the real one, with filters on, so the line under it and the ledger
// it opens are what the site will have; each version is put in the line's
// arrow slot in place of the placeholder (whose own turn is switched off in
// harness.module.css). Below the phone, the line's end three times the size.
// R opens the ledger and closes it again.

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VARIANTS.length ? v - 1 : 0;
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

export function Harness() {
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [setKey, setSetKey] = useState("and-or");
  const [on, setOn] = useState(true);
  const [text, setText] = useState("");
  const filters = on ? filterSet(setKey) : [];

  // The line's arrow slot, and whether the ledger is open, read from the
  // line itself, which comes and goes with the filters.
  const phone = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<Element | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const root = phone.current;
    if (!root) return;
    const read = () => {
      const line = root.querySelector("button[aria-expanded]");
      setSlot(line?.lastElementChild ?? null);
      setOpen(line?.getAttribute("aria-expanded") === "true");
    };
    read();
    const watch = new MutationObserver(read);
    watch.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-expanded"],
    });
    return () => watch.disconnect();
  }, [mount]);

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
    timers.current = [setTimeout(press, 500), setTimeout(press, 1700)];
  }, []);

  const variant = VARIANTS[current] ?? VARIANTS[0]!;
  const { Arrow } = variant;
  const more = filters.length - 1;

  return (
    <div className={styles.page}>
      <Picker
        names={VARIANTS.map((v) => v.name)}
        current={current}
        onPick={pick}
        onReplay={replay}
      />

      <div ref={phone} className={styles.phone} data-frame="Phone" style={siteFont} key={mount}>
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
        <div className={styles.box} style={{ height: 320, margin: "0 16px 16px" }}>
          Trending shelf
        </div>
      </div>
      {slot && createPortal(<Arrow open={open} />, slot)}

      {/* Pressing it presses the real line; marked as the inspector is, so
          the press doesn't count as one outside the open ledger. */}
      <div className={`${bar.search} ${styles.zoomArea}`} style={siteFont}>
        <button
          type="button"
          className={styles.zoomLine}
          data-feedback-toolbar=""
          aria-label={open ? "Close the ledger" : "Open the ledger"}
          disabled={!slot}
          onClick={() => {
            stopTimers();
            pressLine(phone.current);
          }}
        >
          {more > 0 && <span className={styles.zoomMore}>+{more} more</span>}
          <Arrow open={open} />
        </button>
        <span className={styles.caption}>The line&rsquo;s end, three times the size</span>
      </div>

      <div className={styles.label}>
        <p>
          <strong>{variant.name}</strong>: {open ? "ledger open" : "ledger shut"}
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
        <p>
          Tap the line under the bar, or the big one, to open the ledger; tap outside or press
          Escape to close it. Keys 1–{VARIANTS.length} or ←/→ switch versions; R opens the ledger
          and closes it again.
        </p>
      </div>
    </div>
  );
}
