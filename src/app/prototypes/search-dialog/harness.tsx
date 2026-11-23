"use client";

// Throwaway search prototype harness. One page, two widths: below 1024px the locked mobile Feature
// search screen, from 1024px the desktop command palette. A Play demo drives the real screens.
// Nothing outside src/app/prototypes/search-dialog imports here.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { PlayIcon, SquareIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Card } from "./cards";
import { DesktopHome, isMac, SearchPalette } from "./desktop";
import { HomeScreen, Layer, PlaceholderScreen, SearchScreenBody, setLine, suggest } from "./shared";
import { FEATURE_COUNT, FeatureList } from "./variant-feature";
import styles from "./motion.module.css";

// The Play demo pill, in the old prototype picker's glass. Consumes the shared press/release
// tokens from .tokens on the wrapper. Bottom centre on a phone; bottom right on desktop.
const DEMO_CSS = `
.proto-demo {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px;
  border-radius: 999px;
  background: rgba(10, 10, 10, 0.82);
  -webkit-backdrop-filter: blur(12px) saturate(1.4);
  backdrop-filter: blur(12px) saturate(1.4);
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.08) inset,
    0 8px 24px rgba(0, 0, 0, 0.24),
    0 2px 6px rgba(0, 0, 0, 0.12);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1;
  -webkit-font-smoothing: antialiased;
  user-select: none;
  -webkit-user-select: none;
}
@media (min-width: 1024px) {
  .proto-demo { left: auto; right: 24px; transform: none; }
}
.proto-demo-button {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px 0 10px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(255, 255, 255, 0.85);
  font: inherit;
  cursor: pointer;
  transition: transform var(--dur-release) var(--ease-press);
}
[data-pointer-press] .proto-demo-button:active {
  transform: scale(0.97);
  transition: transform var(--dur-press) var(--ease-press);
}
@media (prefers-reduced-motion: reduce) { [data-pointer-press] .proto-demo-button:active { transform: none; } }
.proto-demo-button:focus-visible { outline: 2px solid rgba(255, 255, 255, 0.4); outline-offset: 2px; }
.proto-demo-button[aria-pressed="true"] { color: #fff; background: rgba(255, 255, 255, 0.12); }
.proto-demo-caption { padding: 0 10px 0 6px; color: rgba(255, 255, 255, 0.7); white-space: nowrap; }
`;

const DESKTOP = "(min-width: 1024px)";

const subscribeWidth = (cb: () => void) => {
  const mq = window.matchMedia(DESKTOP);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

type Page = { kind: "card"; card: Card } | { kind: "results"; query: string };

class Stopped extends Error {}

// Keys that only modify another key; pressing one alone never stops the demo.
const MODIFIERS = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock"]);

// The mouse leaving the palette's content; React reads leaves from pointerout.
const leavePalette = (content: Element) =>
  content.dispatchEvent(
    new PointerEvent("pointerout", {
      bubbles: true,
      pointerType: "mouse",
      relatedTarget: document.body,
    }),
  );

export function Harness() {
  // null on the server: the page renders once it knows the width.
  const desktop = useSyncExternalStore(
    subscribeWidth,
    () => window.matchMedia(DESKTOP).matches,
    () => null,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [navInstant, setNavInstant] = useState(false);
  // Single retained destination payload so rapid Back -> different destination reverses one layer
  // cleanly without two destination layers overlapping.
  const [lastPage, setLastPage] = useState<Page | null>(null);
  const [playing, setPlaying] = useState(false);
  const [caption, setCaption] = useState("");
  // The desktop bar hides while the palette's morph covers it (desktop.tsx).
  const [barCovered, setBarCovered] = useState(false);

  const fieldRef = useRef<HTMLInputElement>(null);
  const barRef = useRef<HTMLButtonElement>(null);
  // A resize across 1024px swaps one home screen for the other. If the old search bar had focus
  // as it left (its ref detaches before it leaves the page), the new one takes it.
  const barHadFocus = useRef(false);
  const setBar = useCallback((node: HTMLButtonElement | null) => {
    if (node) {
      barRef.current = node;
      if (barHadFocus.current) node.focus({ preventScroll: true });
    } else {
      barHadFocus.current = barRef.current !== null && document.activeElement === barRef.current;
      barRef.current = null;
    }
  }, []);
  // The latest page and open state, for handlers that outlive a render.
  const pageRef = useRef<Page | null>(page);
  const searchOpenRef = useRef(searchOpen);
  useLayoutEffect(() => {
    pageRef.current = page;
    searchOpenRef.current = searchOpen;
  });
  const matches = useMemo(() => suggest(query), [query]);

  // Reopening reverses an in-flight exit without wiping live text; completed dismissals clear
  // `query` in `onExited` / `onOpenChangeComplete`.
  const openSearch = useCallback((byKey = false) => {
    setNavInstant(byKey);
    setSearchOpen(true);
  }, []);
  const cancel = useCallback((byKey = false) => {
    fieldRef.current?.blur();
    // Un-inert the home screen first so focus can return to the search bar.
    flushSync(() => {
      setNavInstant(byKey);
      setSearchOpen(false);
      setPage(null);
    });
    barRef.current?.focus({ preventScroll: true });
  }, []);
  const pick = useCallback((card: Card, byKey = false) => {
    fieldRef.current?.blur();
    const next: Page = { kind: "card", card };
    setNavInstant(byKey);
    setLastPage(next);
    setPage(next);
  }, []);
  const submit = useCallback(
    (byKey = false) => {
      fieldRef.current?.blur();
      const next: Page = { kind: "results", query: query.trim() };
      setNavInstant(byKey);
      setLastPage(next);
      setPage(next);
    },
    [query],
  );
  // Mobile: back to the search screen. Desktop: the palette reopens with the same query.
  const back = useCallback((byKey = false) => {
    // Un-inert the search screen now, inside the tap, so focusing the field raises the keyboard.
    flushSync(() => {
      setNavInstant(byKey);
      setPage(null);
    });
    fieldRef.current?.focus({ preventScroll: true });
  }, []);

  const clearAfterDismiss = useCallback(() => {
    if (!searchOpenRef.current && !pageRef.current) setQuery("");
  }, []);

  // Resizing across 1024px mid-dismissal unmounts the exiting layer before its onExited fires;
  // clear the old query if both Search and the destination are closed.
  useEffect(() => {
    if (desktop !== null) clearAfterDismiss();
  }, [desktop, clearAfterDismiss]);

  // Gate :active press scaling to pointer presses so holding Space on a focused control never
  // plays a press scale animation.
  useEffect(() => {
    const root = document.documentElement;
    const onDown = () => {
      root.dataset.pointerPress = "";
    };
    const clear = () => {
      delete root.dataset.pointerPress;
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", clear, true);
    window.addEventListener("pointercancel", clear, true);
    window.addEventListener("keydown", clear, true);
    window.addEventListener("blur", clear);
    return () => {
      delete root.dataset.pointerPress;
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", clear, true);
      window.removeEventListener("pointercancel", clear, true);
      window.removeEventListener("keydown", clear, true);
      window.removeEventListener("blur", clear);
    };
  }, []);

  // ⌘K (Ctrl+K off a Mac) opens and closes the desktop palette. Consume repeats without toggling
  // and leave extra-modifier browser shortcuts alone.
  useEffect(() => {
    if (!desktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key.toLowerCase() !== "k") return;
      const mod = isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
      // On a destination page the key is the browser's.
      if (!mod || e.shiftKey || e.altKey || page) return;
      e.preventDefault();
      if (e.repeat) return;
      if (searchOpen) cancel(false);
      else openSearch(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [desktop, page, searchOpen, cancel, openSearch]);

  // ── Play demo ──
  const run = useRef<AbortController | null>(null);
  const demoButtonRef = useRef<HTMLButtonElement>(null);

  const stopDemo = useCallback(() => {
    run.current?.abort();
    run.current = null;
    document.querySelectorAll("[data-pressed]").forEach((el) => el.removeAttribute("data-pressed"));
    // A simulated hover would leave the palette split; unless the real pointer is over it, the
    // simulated mouse leaves too.
    const content = document.querySelector("[data-palette] [cmdk-root]");
    if (content && !content.matches(":hover")) leavePalette(content);
    setPlaying(false);
    setCaption("");
  }, []);

  // The demo goes through the same handlers a player's input does: it clicks the real buttons,
  // sends the real key and pointer events, and types through the same query state.
  // setQuery is a state setter, so it never changes and the first one is enough.
  const latest = useRef({ setQuery });

  const startDemo = useCallback(() => {
    const controller = new AbortController();
    run.current = controller;
    setPlaying(true);
    const { signal } = controller;

    const wait = (ms: number) =>
      new Promise<void>((resolve, reject) => {
        if (signal.aborted) return reject(new Stopped());
        const onAbort = () => {
          clearTimeout(t);
          reject(new Stopped());
        };
        const t = setTimeout(() => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    const openLayer = '[role="dialog"]:not([data-closing])';
    const tap = async (selector: string) => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el) throw new Error(`Play demo: nothing to tap at ${selector}`);
      el.setAttribute("data-pressed", "");
      await wait(160);
      el.removeAttribute("data-pressed");
      // detail: 1 marks a pointer tap so simulated taps exercise the real pointer transitions.
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    };
    const type = async (text: string) => {
      for (let i = 1; i <= text.length; i++) {
        latest.current.setQuery(text.slice(0, i));
        await wait(200);
      }
    };
    const key = (target: EventTarget, init: KeyboardEventInit) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
    const paletteField = () => {
      const el = document.querySelector<HTMLInputElement>("[data-palette] input");
      if (!el) throw new Error("Play demo: the palette is not open");
      return el;
    };
    const hover = (i: number) => {
      const el = document.querySelector<HTMLElement>(`[data-palette-item="${i}"]`);
      if (!el) throw new Error(`Play demo: no result ${i}`);
      const rect = el.getBoundingClientRect();
      el.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: Math.round(rect.left + Math.min(40, rect.width / 4)),
          clientY: Math.round(rect.top + rect.height / 2),
        }),
      );
    };
    const unhover = () => {
      const el = document.querySelector("[data-palette] [cmdk-root]");
      if (!el) throw new Error("Play demo: the palette is not open");
      leavePalette(el);
    };

    const mobileLoop = async () => {
      await tap('[data-demo="bar"]');
      await wait(900);
      await type("light");
      await wait(1000);
      latest.current.setQuery("");
      await wait(600);
      await type("lightning b");
      await wait(1000);
      await tap(`${openLayer} [data-suggestion="0"]`);
      await wait(1400);
      await tap(`${openLayer} [data-demo="back"]`);
      await wait(1000);
      document.querySelector<HTMLFormElement>(`${openLayer} form[role="search"]`)?.requestSubmit();
      await wait(1400);
      await tap(`${openLayer} [data-demo="back"]`);
      await wait(1000);
      latest.current.setQuery("");
      await wait(1000);
      await type("zzz");
      await wait(1000);
      await tap(`${openLayer} [data-demo="cancel"]`);
      await wait(1300);
    };

    const desktopLoop = async () => {
      setCaption(isMac() ? "Keyboard: ⌘K" : "Keyboard: Ctrl+K");
      key(document, { key: "k", metaKey: isMac(), ctrlKey: !isMac() });
      await wait(900);
      setCaption("Keyboard: typing");
      await type("light");
      await wait(800);
      setCaption("Mouse: hover");
      hover(1);
      await wait(1500);
      hover(4);
      await wait(1500);
      setCaption("Mouse: leave");
      unhover();
      await wait(1000);
      setCaption("Keyboard: arrow keys");
      for (let i = 0; i < 3; i++) {
        key(paletteField(), { key: "ArrowDown" });
        await wait(800);
      }
      setCaption("Keyboard: Escape");
      key(paletteField(), { key: "Escape" });
      await wait(1400);
    };

    (async () => {
      // Start from the home screen, wherever the player left things.
      flushSync(() => {
        setPage(null);
        setSearchOpen(false);
        setNavInstant(false);
        setQuery("");
      });
      await wait(700);
      for (;;) {
        if (window.matchMedia(DESKTOP).matches) await desktopLoop();
        else await mobileLoop();
      }
    })().catch((e) => {
      if (!(e instanceof Stopped)) {
        console.error(e);
        stopDemo();
      }
    });
  }, [stopDemo]);

  // Any real tap or key press stops the demo where it is; allow Tab/Shift+Tab to reach the Stop
  // button inside the palette focus trap, and exempt Enter/Space on Stop controls so their native
  // click toggles Stop once without immediately restarting.
  useEffect(() => {
    if (!playing) return;
    const isStopControl = (target: EventTarget | null) =>
      target instanceof Element &&
      (Boolean(demoButtonRef.current?.contains(target)) ||
        Boolean(target.closest("[data-demo-stop]")));
    const onPointer = (e: PointerEvent) => {
      if (!e.isTrusted) return;
      if (isStopControl(e.target)) return;
      stopDemo();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!e.isTrusted) return;
      if (e.key === "Tab" || MODIFIERS.has(e.key)) return;
      if (isStopControl(e.target) && (e.key === " " || e.key === "Enter")) return;
      stopDemo();
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [playing, stopDemo]);
  useEffect(() => () => run.current?.abort(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.key !== "Escape") return;
      if (page) {
        e.preventDefault();
        back(true);
      } else if (searchOpen && !desktop) {
        e.preventDefault();
        cancel(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [page, searchOpen, desktop, back, cancel]);

  if (desktop === null) return null;

  const shownPage = page ?? lastPage;
  const modalOpen = searchOpen || page !== null;
  const destination = (
    <Layer
      show={page !== null}
      motion="push"
      instant={navInstant}
      autoFocusOnShow
      label={shownPage?.kind === "results" ? "Results" : "Card page"}
    >
      {shownPage?.kind === "card" ? (
        <PlaceholderScreen
          title={shownPage.card.name}
          subtitle={setLine(shownPage.card)}
          note="Card page: shops with this card in stock come here"
          onBack={back}
          onStopDemo={playing ? stopDemo : undefined}
        />
      ) : shownPage?.kind === "results" ? (
        <PlaceholderScreen
          title={`Results for “${shownPage.query}”`}
          note="The results grid comes here"
          onBack={back}
          onStopDemo={playing ? stopDemo : undefined}
        />
      ) : null}
    </Layer>
  );

  return (
    <div className={cn(styles.tokens, styles.root, "min-h-dvh bg-muted/50")}>
      <style>{DEMO_CSS}</style>
      {desktop ? (
        <>
          <DesktopHome
            onOpenSearch={openSearch}
            barRef={setBar}
            barCovered={barCovered}
            inert={page !== null}
          />
          <SearchPalette
            open={searchOpen && page === null}
            onOpenChange={(open) => (open ? openSearch(false) : cancel(false))}
            onOpenChangeComplete={(open) => {
              if (!open) clearAfterDismiss();
            }}
            query={query}
            onQueryChange={setQuery}
            matches={matches}
            onPick={pick}
            onSubmit={submit}
            finalFocus={page ? false : barRef}
            bar={barRef}
            exit={page ? "fade" : "morph"}
            onBarCover={setBarCovered}
            onStopDemo={playing ? stopDemo : undefined}
          />
          <div className={styles.stage}>{destination}</div>
        </>
      ) : (
        <>
          <HomeScreen onOpenSearch={openSearch} barRef={setBar} inert={searchOpen} />
          {/* Wider than the phone column, a click beside an open screen keeps its focus. */}
          {modalOpen && (
            <div aria-hidden className={styles.gutter} onMouseDown={(e) => e.preventDefault()} />
          )}
          <div className={styles.stage}>
            <Layer
              show={searchOpen}
              motion="rise"
              inert={page !== null}
              covered={page !== null}
              instant={navInstant}
              onExited={clearAfterDismiss}
              label="Search for a card"
            >
              <SearchScreenBody
                fieldRef={fieldRef}
                active={searchOpen && page === null}
                query={query}
                onQueryChange={setQuery}
                onSubmit={submit}
                onCancel={cancel}
                onStopDemo={playing ? stopDemo : undefined}
                matches={matches}
                count={FEATURE_COUNT}
              >
                {/* Suggestions never animate. */}
                <FeatureList matches={matches} onPick={pick} />
              </SearchScreenBody>
            </Layer>
            {destination}
          </div>
        </>
      )}

      <div className="proto-demo">
        {playing && caption && <span className="proto-demo-caption">{caption}</span>}
        <button
          ref={demoButtonRef}
          type="button"
          tabIndex={modalOpen ? -1 : undefined}
          className="proto-demo-button"
          aria-pressed={playing}
          aria-label={playing ? "Stop demo" : "Play demo"}
          // Over an open screen or palette, pressing the pill leaves focus where it is.
          onMouseDown={(e) => modalOpen && e.preventDefault()}
          onClick={() => (playing ? stopDemo() : startDemo())}
        >
          {playing ? (
            <SquareIcon aria-hidden className="size-3 fill-current" />
          ) : (
            <PlayIcon aria-hidden className="size-3 fill-current" />
          )}
          <span>{playing ? "Stop" : "Demo"}</span>
        </button>
      </div>
    </div>
  );
}
