"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { STRESS_SYNTAX, TWO_FACED_NAME } from "@/app/preview/search-bar-samples";
import { AdvancedSearchIcon } from "@/components/search-bar/AdvancedSearchIcon";
import { SearchIcon, type SearchIconState } from "@/components/search-bar/SearchIcon";
import bar from "@/components/search-bar/search-bar.module.css";
import { siteFont } from "@/components/site-font";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { VARIANTS } from "./variants";

// The clear (×) icon (#235), round 2: a riff on Disc with some transparency.
// It sits at the right end of the search bar and shows while there is typed
// text to clear. The bar here is drawn with the real bar's styles and icons,
// so each version is seen where it will live; only the clear button is the
// prototype's. Below it, the bar two and a half times the size. R types "Sol
// Ring" and clears it again.
//
// Ronny thought the card icon might need to be bigger beside the disc, so the
// card icon can be shown at 24px (as built), 28 or 32. It is the real icon
// enlarged with CSS zoom, which lays it out again at that size, so it stays
// sharp; typed text moves over with it (12px, the icon, 8px).

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VARIANTS.length ? v - 1 : 0;
}

const noSubscribe = () => () => {};

const ICON_SIZES = [24, 28, 32];

const SAMPLES = [
  { label: "Empty", text: "" },
  { label: "Sol Ring", text: "Sol Ring" },
  { label: "Two-faced name", text: TWO_FACED_NAME },
  { label: "Long typed syntax", text: STRESS_SYNTAX },
];

export function Harness() {
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [hasTyped, setHasTyped] = useState(false);
  const [iconSize, setIconSize] = useState(24);
  const searchIcon = (state: SearchIconState) => (
    <span className={styles.searchIcon} style={{ zoom: iconSize / 24 }}>
      <SearchIcon state={state} />
    </span>
  );
  const input = useRef<HTMLInputElement>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const stopTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };
  useEffect(() => () => stopTimers(), []);

  const type = (next: string) => {
    if (next !== "") setHasTyped(true);
    setText(next);
  };

  const pick = useCallback((i: number) => {
    stopTimers();
    setPicked(i);
    setMount((m) => m + 1);
    const url = new URL(window.location.href);
    url.searchParams.set("v", String(i + 1));
    window.history.replaceState(null, "", url);
  }, []);
  // Plays it once: empty, "Sol Ring" typed, then cleared.
  const replay = useCallback(() => {
    stopTimers();
    setText("");
    setMount((m) => m + 1);
    timers.current = [setTimeout(() => type("Sol Ring"), 400), setTimeout(() => setText(""), 1600)];
  }, []);

  const variant = VARIANTS[current] ?? VARIANTS[0]!;
  const { Icon } = variant;
  const typed = text !== "";
  let icon: SearchIconState = "rest";
  if (typed) icon = "stack";
  else if (focused) icon = "deck";

  const clear = (
    <button
      type="button"
      className={styles.clear}
      data-shown={typed || undefined}
      tabIndex={typed ? 0 : -1}
      aria-label="Clear search"
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => {
        stopTimers();
        setText("");
        input.current?.focus();
      }}
    >
      <Icon shown={typed} />
    </button>
  );

  return (
    <div className={styles.page}>
      <Picker
        names={VARIANTS.map((v) => v.name)}
        current={current}
        onPick={pick}
        onReplay={replay}
      />

      <div className={styles.phone} data-frame="Phone" style={siteFont} key={mount}>
        <div className={styles.box} style={{ height: 56 }}>
          Top bar
        </div>
        <div className={`${bar.search} ${styles.searchArea}`}>
          <div className={bar.row}>
            <div
              className={bar.bar}
              onMouseDown={(e) => {
                if ((e.target as Element).closest("input, button")) return;
                e.preventDefault();
                input.current?.focus();
              }}
            >
              {searchIcon(icon)}
              <input
                ref={input}
                type="text"
                name="q"
                aria-label="Search cards"
                placeholder="Search cards"
                inputMode="search"
                enterKeyHint="search"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                className={bar.input}
                value={text}
                onChange={(e) => {
                  stopTimers();
                  type(e.target.value);
                }}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
              />
              <span
                className={bar.words}
                style={{ left: 20 + iconSize }}
                data-leaving={typed || undefined}
                data-returning={hasTyped || undefined}
                aria-hidden="true"
              >
                Search cards
              </span>
              {clear}
            </div>
            <button type="button" className={bar.filterButton} aria-label="Advanced search">
              <AdvancedSearchIcon on={false} />
            </button>
          </div>
        </div>

        <div className={`${bar.search} ${styles.zoomArea}`}>
          <div className={styles.zoomBar}>
            {searchIcon(icon)}
            <span className={styles.zoomText}>{text}</span>
            {clear}
          </div>
          <span className={styles.caption}>The bar, two and a half times the size</span>
        </div>

        <div className={styles.box} style={{ height: 240, margin: "0 16px 16px" }}>
          Trending shelf
        </div>
      </div>

      <div className={styles.label}>
        <p>
          <strong>{variant.name}</strong>: {typed ? "text typed, the icon is showing" : "empty bar"}
        </p>
        <p>Card icon size</p>
        <div className={styles.samples}>
          {ICON_SIZES.map((size) => (
            <button
              key={size}
              type="button"
              aria-pressed={iconSize === size}
              onClick={() => setIconSize(size)}
            >
              {size === 24 ? "24px (as built)" : `${size}px`}
            </button>
          ))}
        </div>
        <p>Typed text</p>
        <div className={styles.samples}>
          {SAMPLES.map((s) => (
            <button
              key={s.label}
              type="button"
              aria-pressed={text === s.text}
              onClick={() => {
                stopTimers();
                type(s.text);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p>
          Type in the bar, or press a sample; either clear button empties it. Keys 1–
          {VARIANTS.length} or ←/→ switch versions; R types &ldquo;Sol Ring&rdquo; and clears it
          again.
        </p>
      </div>
    </div>
  );
}
