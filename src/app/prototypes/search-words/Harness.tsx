"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SearchBar } from "@/components/search-bar/SearchBar";
import { siteFont } from "@/components/site-font";
import { play } from "../search-bar/typing";
import { Picker } from "./Picker";
import styles from "./harness.module.css";
import { VERSIONS } from "./versions";

// "Search cards" leaving at the first letter and coming back when the bar
// empties (#235), four versions: the bar as it is (Now) and the council's three
// fixes (Nov 13, 2026). The search bar is the real one; each version is a
// stylesheet over its class names (versions.ts). All four have the direction
// fix: the words always come back up from below.
// R types a letter and deletes it.

function readVersion(): number {
  if (typeof window === "undefined") return 0;
  const v = parseInt(new URLSearchParams(window.location.search).get("v") ?? "", 10);
  return v >= 1 && v <= VERSIONS.length ? v - 1 : 0;
}

const noSubscribe = () => () => {};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Play = (input: HTMLInputElement, still: () => boolean, phone: HTMLElement) => Promise<void>;

const clickClear = (phone: HTMLElement) =>
  phone.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')?.click();

const PLAYS: { label: string; run: Play }[] = [
  {
    label: "Letter, then delete",
    run: (input, still) =>
      play(input, [{ type: "s", every: 0 }, { wait: 700 }, { del: 1, every: 0 }], still),
  },
  {
    label: "Delete within 180ms",
    run: (input, still) =>
      play(input, [{ type: "s", every: 0 }, { wait: 100 }, { del: 1, every: 0 }], still),
  },
  {
    label: "Word, then ×",
    run: async (input, still, phone) => {
      await play(input, [{ type: "sol ring", every: 90 }, { wait: 600 }], still);
      if (still()) clickClear(phone);
    },
  },
  {
    label: "Hold backspace",
    run: (input, still) =>
      play(input, [{ type: "bolt", every: 90 }, { wait: 600 }, { del: 4, every: 35 }], still),
  },
  {
    label: "Paste",
    run: (input, still) => play(input, [{ paste: "Garruk, Veiled Butcher" }], still),
  },
];

export function Harness() {
  const fromUrl = useSyncExternalStore(noSubscribe, readVersion, () => 0);
  const [picked, setPicked] = useState<number | null>(null);
  const current = picked ?? fromUrl;
  const [mount, setMount] = useState(0);
  const [text, setText] = useState("");
  // Whether the bar was last emptied by the clear button (Instant fades only then).
  const [viaClear, setViaClear] = useState(false);
  const phone = useRef<HTMLDivElement>(null);
  const playing = useRef(0);

  const run = useCallback((p: Play) => {
    const root = phone.current;
    const input = root?.querySelector<HTMLInputElement>('input[name="q"]');
    if (!root || !input) return;
    const id = ++playing.current;
    void p(input, () => playing.current === id, root);
  }, []);

  const pick = useCallback((i: number) => {
    playing.current++;
    setPicked(i);
    setText("");
    setMount((m) => m + 1);
    const url = new URL(window.location.href);
    url.searchParams.set("v", String(i + 1));
    window.history.replaceState(null, "", url);
  }, []);

  const replay = useCallback(() => {
    playing.current++;
    setText("");
    setMount((m) => m + 1);
    // After the remount has painted.
    void sleep(50).then(() => run(PLAYS[0]!.run));
  }, [run]);

  useEffect(() => () => void playing.current++, []);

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
        data-via={viaClear ? "clear" : undefined}
        style={siteFont}
        onClickCapture={(e) => {
          if ((e.target as Element).closest('button[aria-label="Clear search"]')) setViaClear(true);
        }}
        onInputCapture={() => setViaClear(false)}
      >
        <div className={styles.box} style={{ height: 56 }}>
          Top bar
        </div>
        <div className={styles.searchArea}>
          <SearchBar
            value={text}
            onChange={setText}
            filters={[]}
            onClearFilters={() => {}}
            onUndoClear={() => {}}
            onAdvancedSearch={() => {}}
          />
        </div>
        <div className={styles.box} style={{ height: 320, margin: "0 16px 16px" }}>
          Trending shelf
        </div>
      </div>

      <div className={styles.label}>
        <p>
          <strong>{version.name}</strong>: {version.axis}
        </p>
        <p>Played into the bar (or type in it yourself):</p>
        <div className={styles.samples}>
          {PLAYS.map((p) => (
            <button key={p.label} type="button" onClick={() => run(p.run)}>
              {p.label}
            </button>
          ))}
        </div>
        <p>
          Keys 1–{VERSIONS.length} or ←/→ switch versions; R types a letter and deletes it. The
          motion inspector&rsquo;s slow motion works here too.
        </p>
      </div>
    </div>
  );
}
