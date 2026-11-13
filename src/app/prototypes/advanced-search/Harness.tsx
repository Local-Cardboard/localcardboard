"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { filterSet } from "@/app/preview/search-bar-samples";
import { SearchBar } from "@/components/search-bar/SearchBar";
import { siteFont } from "@/components/site-font";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { VARIANTS } from "./variants";

// The advanced-search icon (#235), three versions on the real search bar.
// The bar is the kept component, untouched: each version is put into its
// round button from here, over the placeholder square, which this page hides.
// The round button turns the sample filters on and off, so a press shows what
// each icon does when filters go on.

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VARIANTS.length ? v - 1 : 0;
}

const noSubscribe = () => () => {};

export function Harness() {
  // The version in the address (?v=2), read after hydration; a pick replaces it.
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [text, setText] = useState("");
  const [on, setOn] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const [button, setButton] = useState<HTMLElement | null>(null);

  // The round button, found again after each mount: the version goes inside it.
  useEffect(() => {
    setButton(
      stage.current?.querySelector<HTMLElement>('button[aria-label^="Advanced search"]') ?? null,
    );
  }, [mount, current]);

  const pick = useCallback((i: number) => {
    setPicked(i);
    setMount((m) => m + 1);
    const url = new URL(window.location.href);
    url.searchParams.set("v", String(i + 1));
    window.history.replaceState(null, "", url);
  }, []);
  const replay = useCallback(() => {
    setOn(false);
    setMount((m) => m + 1);
  }, []);

  const variant = VARIANTS[current] ?? VARIANTS[0]!;
  const { Icon } = variant;

  return (
    <div className={styles.page}>
      <Picker
        names={VARIANTS.map((v) => v.name)}
        current={current}
        onPick={pick}
        onReplay={replay}
      />

      <div ref={stage} className={styles.phone} data-frame="Phone" style={siteFont}>
        <div className={styles.box} style={{ height: 56 }}>
          Top bar
        </div>
        <div className={styles.searchArea} key={mount}>
          <SearchBar
            value={text}
            onChange={setText}
            filters={on ? filterSet("and-or") : []}
            onClearFilters={() => setOn(false)}
            onUndoClear={() => setOn(true)}
            onAdvancedSearch={() => setOn(!on)}
          />
        </div>
        <div className={styles.box} style={{ height: 360, margin: "0 16px" }}>
          Trending shelf
        </div>
      </div>
      {button && createPortal(<Icon on={on} />, button)}

      {/* Not a design: the same icon, both states, at three times the size. */}
      <div className={styles.label}>
        <p>
          <strong>{variant.name}</strong>, three times the size
        </p>
        <div className={styles.zoomRow} style={siteFont}>
          <div className={styles.zoom}>
            <span className={styles.zoomButton}>
              <Icon on={false} />
            </span>
            <span>No filters</span>
          </div>
          <div className={styles.zoom}>
            <span className={styles.zoomButton}>
              <Icon on />
            </span>
            <span>Filters on</span>
          </div>
        </div>
        <p>
          Press the round button to turn the sample filters on and off. Keys 1–3 or ←/→ switch
          versions; R plays it again from no filters.
        </p>
      </div>
    </div>
  );
}
