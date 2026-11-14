import { Popover } from "@base-ui/react/popover";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AdvancedSearchIcon } from "./AdvancedSearchIcon";
import { ClearIcon } from "./ClearIcon";
import type { FilterGroup } from "./filters";
import { Ledger } from "./Ledger";
import { OpenArrow } from "./OpenArrow";
import { SearchIcon, type SearchIconState } from "./SearchIcon";
import styles from "./search-bar.module.css";

// The search bar (DESIGN.md § Components, Search). Kept by Ronny on Nov 9,
// 2026 ("Search bar", #235); approved on Nov 14 (#436).
//
// - The bar holds only what the player typed. The round advanced-search button
//   sits outside it and carries the count of filters that are on. Its icon is
//   three sliders whose bars slide to new places when filters go on
//   (AdvancedSearchIcon.tsx).
// - With something typed, a clear button shows at the bar's end: a gray disc
//   at half strength with a × cut out (ClearIcon.tsx). It comes with the
//   first letter, as "Search cards" goes.
// - A search longer than the bar fades out at whichever edge it is cut off
//   at, never at the caret's.
// - Filters from advanced search never go into the bar. One line under it
//   says "Applied filters" (Ronny, Nov 13: "Filtered by Type, Identity +3"
//   could clash with the filters tab in advanced search). It is just words,
//   as wide as they are, under the round button with the count, so it reads
//   as that button's (Ronny's "Beneath", Nov 13); the filters themselves are
//   in the ledger.
// - The icon rests as a magnifier. When the bar is tapped it turns into a fan
//   of three cards. With something typed the cards are a stack, which shuffles
//   while the player types and while a search loads, and at no other time.
//   A match while typing half opens the cards, an Amber card poking out; a
//   finished search fans them out with that card lifted; typed text that
//   finds nothing leaves the stack still. Deleting everything typed opens
//   the fan again, as the first tap did: the player is still in the bar.
//   Only leaving the bar turns the cards back into the magnifier (Ronny,
//   Nov 13, 2026, undoing his Nov 11 call that deleting did it).
//   (SearchIcon.tsx)
// - A tap on the line opens the ledger over the page, so nothing below moves:
//   every filter in plain words, and "Clear filters", on a card of its own
//   under the line that pops out from the arrow. A press outside or Escape
//   closes it; from the keyboard it opens and closes at once. The arrow at
//   the line's end points down at it, and turns over to point up while it
//   is open, on the card's clock (OpenArrow.tsx).
// - "Search cards" in the empty bar is our own words, not the field's
//   placeholder. Keys never move them: typing, pasting or deleting hides and
//   shows them in the same frame as the text (Ronny's "Instant", Nov 13). Only
//   the clear button, a press, brings them back with a short fade.
// - "Clear filters" can be undone: the line's place says "Filters cleared" with
//   an Undo button for eight seconds, which wait while it has focus or a mouse
//   is over it. Then the row under the bar closes and the page comes up.
// - What leaves fades out (the line, the count, the notice, the ledger),
//   faster than it came in. Each stays in the page until it is gone.
//
// It uses state and effects, so it renders inside a client component; it takes
// its font from the page around it.

export interface SearchBarProps {
  /** The text in the bar. */
  value: string;
  onChange: (value: string) => void;
  /** The filters set in advanced search, in the order the ledger lists them. */
  filters: FilterGroup[];
  onClearFilters: () => void;
  /** The player took "Clear filters" back: put these filters on again. */
  onUndoClear: (filters: FilterGroup[]) => void;
  /** The round button outside the bar. */
  onAdvancedSearch: () => void;
  /** The player pressed the keyboard's search key. */
  onSearch?: () => void;
  /** Where the search stands, for the icon. Left out, the bar is idle. */
  status?: "idle" | "searching" | "found";
  /** Set to hold the ledger open or shut from outside; leave out and the line toggles it. */
  ledgerOpen?: boolean;
  /** Design frames only: draw this state without the interaction. */
  show?: "focused" | "pressed" | "cleared";
}

/** How long "Filters cleared · Undo" stays. */
const UNDO_MS = 8000;
/** How long a fade-out takes; the stylesheet's `--sb-leave` is the same number. */
const LEAVE_MS = 120;
/** The line and the notice trade places over 200ms (the stylesheet's crossfade), plus a frame. */
const SWAP_MS = 220;
/** The empty row under the bar closes in 200ms (the stylesheet's `.underShell`), plus a frame. */
const COLLAPSE_MS = 220;
/**
 * A letter typed (or text pasted; deleting doesn't count) keeps the cards shuffling this long. It is shorter than one
 * run of the shuffle (600ms), so one letter is one shuffle, and letters that
 * keep coming keep it going; the icon always finishes the run it is in.
 */
const TYPING_MS = 300;

/**
 * Keeps something in the page while it fades out. `mounted` says whether to
 * render it, `leaving` that it is on its way out (its `data-leaving`). Shown
 * again mid-fade, it turns round from where it is.
 */
function usePresence(shown: boolean, ms = LEAVE_MS): { mounted: boolean; leaving: boolean } {
  const [mounted, setMounted] = useState(shown);
  if (shown && !mounted) setMounted(true);
  useEffect(() => {
    if (shown || !mounted) return;
    const timer = setTimeout(() => setMounted(false), ms);
    return () => clearTimeout(timer);
  }, [shown, mounted, ms]);
  return { mounted: mounted || shown, leaving: mounted && !shown };
}

/** A press that came from a key: Enter or Space on a button clicks with no count of clicks. */
const fromKeyboard = (event: Event) =>
  event instanceof KeyboardEvent || (event instanceof MouseEvent && event.detail === 0);

/** What the text field carries (DESIGN.md § Failure checklist, Input). */
const fieldProps = {
  name: "q",
  "aria-label": "Search cards",
  placeholder: "Search cards",
  inputMode: "search",
  enterKeyHint: "search",
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "none",
  spellCheck: false,
} as const;

export function SearchBar({
  value,
  onChange,
  filters,
  onClearFilters,
  onUndoClear,
  onAdvancedSearch,
  onSearch,
  status = "idle",
  ledgerOpen,
  show,
}: SearchBarProps) {
  const [focused, setFocused] = useState(false);
  // Typing: one letter is one shuffle, and more letters more (Ronny, Nov 11,
  // 2026).
  const [typing, setTyping] = useState(false);
  const typingOver = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(typingOver.current), []);
  // Only text added (typed, pasted, typed over a selection) shuffles the
  // cards; deleting doesn't, and ends any typing in progress, so the run under
  // way finishes and the cards settle (Ronny, Nov 13, from the council:
  // holding backspace kept the cards shuffling until the bar was empty). The
  // field's own input event says which it was.
  const change = (next: string, deleting = false) => {
    clearTimeout(typingOver.current);
    const adding = next !== "" && !deleting;
    setTyping(adding);
    if (adding) typingOver.current = setTimeout(() => setTyping(false), TYPING_MS);
    onChange(next);
  };
  const [toggled, setToggled] = useState(false);
  // Filters taken off by any route close the ledger for good, so it doesn't
  // pop open unasked when filters come back (Hydrogen, Nov 13).
  if (filters.length === 0 && toggled) setToggled(false);
  const open = (ledgerOpen ?? toggled) && filters.length > 0;

  // The last filters that were on: what the line, the ledger and the count
  // show while they fade out.
  const [kept, setKept] = useState(filters);
  if (filters.length > 0 && filters !== kept) setKept(filters);
  const shown = filters.length > 0 ? filters : kept;

  // The filters "Clear filters" took off, while Undo can still bring them back.
  const [cleared, setCleared] = useState<FilterGroup[] | null>(null);
  if (cleared && filters.length > 0) setCleared(null);
  const noticeUp = filters.length === 0 && (cleared !== null || show === "cleared");
  // The eight seconds wait while the notice has focus or a pointer is over
  // it, and start again when both have left (the UI review, Nov 13: a
  // keyboard user on Undo lost focus to the page when it went).
  const [held, setHeld] = useState({ focus: false, pointer: false });
  if (!cleared && (held.focus || held.pointer)) setHeld({ focus: false, pointer: false });
  const holding = held.focus || held.pointer;
  const notice = useRef<HTMLDivElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!cleared || holding) return;
    const timer = setTimeout(() => {
      // Never leave focus on a button that is going: it goes to the round button.
      if (notice.current?.contains(document.activeElement))
        filterButton.current?.focus({ preventScroll: true });
      setCleared(null);
    }, UNDO_MS);
    return () => clearTimeout(timer);
  }, [cleared, holding]);

  // "Search cards": there while the bar is empty, in the same frame as the
  // text. It fades back in only when the clear button emptied the bar; the
  // next letter typed ends that.
  const [wordsFade, setWordsFade] = useState(false);
  if (value !== "" && wordsFade) setWordsFade(false);

  const lineHere = usePresence(filters.length > 0, SWAP_MS);
  // The open arrow points up while the ledger is open, turning over with the
  // panel. It holds its pose while the line fades out ("Clear filters"): a
  // turn inside a line that is leaving would be motion for nothing (the
  // council, Nov 13, 2026). `snap` makes its next change happen at once:
  // opened or closed from the keyboard (keyboard actions get no animation,
  // Emil's standards), and when Undo brings a fading line back, where it
  // would turn inside a line still coming in. A tap or a press outside turns
  // it again.
  const [turned, setTurned] = useState(open);
  if (!lineHere.leaving && turned !== open) setTurned(open);
  const [snap, setSnap] = useState(false);
  if (lineHere.leaving && turned !== open && !snap) setSnap(true);
  // "Clear filters" or Undo pressed with a key: the ledger, the line and the
  // notice change at once (keyboard actions get no motion; the council, Nov
  // 13). It lasts as long as the swap.
  const [keyedSwap, setKeyedSwap] = useState(false);
  useEffect(() => {
    if (!keyedSwap) return;
    const timer = setTimeout(() => setKeyedSwap(false), SWAP_MS);
    return () => clearTimeout(timer);
  }, [keyedSwap]);
  const noticeHere = usePresence(noticeUp, SWAP_MS);
  // The row under the bar closes up once the line or notice in it has faded,
  // drawing the page up after it rather than letting it jump 52px (the UI
  // review, Nov 13).
  const underHere = usePresence(lineHere.mounted || noticeHere.mounted, COLLAPSE_MS);

  const input = useRef<HTMLInputElement>(null);
  // Which edges of a long search are out of sight, for the fade there
  // (data-cut, search-bar.module.css). Read a frame later: the field
  // scrolls to the caret after the letter is drawn, and back to the start
  // when it loses focus.
  const frame = useRef(0);
  const measureCut = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = input.current;
      if (!el) return;
      const hidden = el.scrollWidth - el.clientWidth;
      const cut = [el.scrollLeft > 1 && "start", el.scrollLeft < hidden - 1 && "end"]
        .filter(Boolean)
        .join(" ");
      if (cut) el.dataset.cut = cut;
      else delete el.dataset.cut;
    });
  }, []);
  useLayoutEffect(measureCut, [value, measureCut]);
  // And when the field's width changes (a phone turned, a window resized), so
  // an edge newly cut off fades (Greptile, Nov 13).
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    const sized = new ResizeObserver(measureCut);
    sized.observe(el);
    return () => sized.disconnect();
  }, [measureCut]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  // Where the ledger's card is put. Kept in state, not a ref: a ledger that is
  // open from the first render has no element to go into yet, and a ref's
  // late arrival redraws nothing, so its card stayed on <body>, outside the
  // font and the frame around the bar.
  const [under, setUnder] = useState<HTMLDivElement | null>(null);
  const row = useRef<HTMLDivElement>(null);
  // "Clear filters" was pressed: the card's close hands focus to nobody.
  const clearing = useRef(false);
  useEffect(() => {
    if (open) clearing.current = false;
  }, [open]);
  const line = useRef<HTMLButtonElement>(null);
  const undo = useRef<HTMLButtonElement>(null);

  // Focus follows the swap: to Undo when "Clear filters" goes, and back to the
  // line when Undo goes. Only for a press from the keyboard: after a tap or a
  // click, the focus outline would light up on a button nobody chose.
  const focusNext = useRef<"undo" | "line" | null>(null);
  useEffect(() => {
    if (focusNext.current === "undo" && noticeUp) undo.current?.focus({ preventScroll: true });
    else if (focusNext.current === "line" && filters.length > 0)
      line.current?.focus({ preventScroll: true });
    else return;
    focusNext.current = null;
  }, [noticeUp, filters.length]);

  // The icon follows the bar: idle and empty, the magnifier; tapped and still
  // empty, a fan of cards; with something typed, a stack of them, which
  // shuffles while the player types and while a search loads. When the typing
  // stops it says what came back (Ronny, Nov 11, 2026): with a match, the
  // cards half open and an Amber card pokes out, "it might be this one"; with
  // none, the stack is still. Once the player has left the bar (a search
  // sent, a match tapped), a result is the full fan with its card lifted.
  let icon: SearchIconState;
  if (focused || show === "focused") {
    if (status === "searching" || typing) icon = "load";
    else if (status === "found") icon = "hint";
    else if (value !== "") icon = "stack";
    else icon = "deck";
  } else if (status !== "idle") {
    icon = status === "searching" ? "load" : "found";
  } else {
    icon = value === "" ? "rest" : "stack";
  }

  const typed = value !== "";

  return (
    <form
      role="search"
      className={styles.search}
      data-show={show}
      onSubmit={(e) => {
        e.preventDefault();
        input.current?.blur();
        onSearch?.();
      }}
    >
      <div className={styles.row}>
        <div
          className={styles.bar}
          // A press on the icon or the bar's edge is a press on the field. It is
          // the mouse-down that would take focus away again, so that is the one stopped.
          onMouseDown={(e) => {
            if ((e.target as Element).closest("input, button")) return;
            e.preventDefault();
            input.current?.focus();
          }}
        >
          <SearchIcon state={icon} />
          <input
            {...fieldProps}
            ref={input}
            type="text"
            className={styles.input}
            value={value}
            onChange={(e) =>
              change(
                e.target.value,
                (e.nativeEvent as InputEvent).inputType?.startsWith("delete") ?? false,
              )
            }
            onScroll={measureCut}
            onSelect={measureCut}
            onFocus={() => {
              setFocused(true);
              measureCut();
            }}
            onBlur={() => {
              measureCut();
              clearTimeout(typingOver.current);
              setFocused(false);
              setTyping(false);
            }}
          />
          {value === "" && (
            <span className={styles.words} data-fade={wordsFade || undefined} aria-hidden="true">
              {fieldProps.placeholder}
            </span>
          )}
          {/* The press never takes focus, so the keyboard stays up. */}
          <button
            type="button"
            className={styles.clear}
            data-shown={typed || undefined}
            // Unseen, it is out of reach for screen readers too. A press on it
            // moves focus to the field first, so it never goes inert with focus.
            inert={!typed}
            aria-label="Clear search"
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              setWordsFade(true);
              change("");
              input.current?.focus();
            }}
          >
            <ClearIcon />
          </button>
        </div>
        <button
          ref={filterButton}
          type="button"
          className={styles.filterButton}
          aria-label={
            filters.length ? `Advanced search, ${filters.length} filters on` : "Advanced search"
          }
          onClick={onAdvancedSearch}
        >
          <AdvancedSearchIcon on={filters.length > 0} />
          {lineHere.mounted && (
            <span
              className={styles.badge}
              data-leaving={lineHere.leaving || undefined}
              aria-hidden="true"
            >
              {shown.length}
            </span>
          )}
        </button>
      </div>

      {/* Said aloud once; the words on screen are for the eyes. */}
      <span className={styles.srOnly} role="status">
        {noticeUp ? "Filters cleared" : ""}
      </span>

      {underHere.mounted && (
        <div className={styles.underShell} data-collapsing={underHere.leaving || undefined}>
          <div ref={setUnder} className={styles.under}>
            {/* The ledger is Base UI's popover (Ronny, Nov 13: building it
              ourselves "has just not gone the way that I've wanted it to").
              It opens and closes it, closes it on a press outside or Escape,
              hands focus back to the line, and keeps the card in the page
              until its close has played. The card is placed against the
              line's whole row, not its words, so it spans the row. */}
            <Popover.Root
              open={open}
              onOpenChange={(next, details) => {
                const target = details.event.target;
                // The motion inspector isn't the page: using it leaves an open ledger open.
                if (
                  details.reason === "outside-press" &&
                  target instanceof Element &&
                  target.closest("[data-feedback-toolbar]")
                ) {
                  details.cancel();
                  return;
                }
                // From the keyboard (Enter, Space, Escape) it opens and closes at once.
                setSnap(
                  details.reason === "escape-key" ||
                    (details.reason === "trigger-press" && fromKeyboard(details.event)),
                );
                setToggled(next);
              }}
            >
              <div ref={row} className={styles.lineRow}>
                {lineHere.mounted && shown.length > 0 && (
                  <Popover.Trigger
                    ref={line}
                    className={styles.line}
                    data-leaving={lineHere.leaving || undefined}
                    data-snap={keyedSwap || undefined}
                    inert={lineHere.leaving}
                  >
                    <span className={styles.lineWords}>Applied filters</span>
                    <span
                      className={styles.chevron}
                      data-turned={turned || undefined}
                      data-snap={snap || undefined}
                    >
                      <OpenArrow />
                    </span>
                  </Popover.Trigger>
                )}
              </div>
              <Popover.Portal container={under}>
                <Popover.Positioner
                  className={styles.positioner}
                  anchor={row}
                  side="bottom"
                  align="end"
                  sideOffset={4}
                >
                  <Popover.Popup
                    className={styles.panel}
                    // At once from the keyboard.
                    data-snap={(snap && !lineHere.leaving) || keyedSwap || undefined}
                    // Focus stays where it was when the card opens; after
                    // "Clear filters" it goes to Undo, not back to the line.
                    initialFocus={false}
                    // Base UI makes it a dialog; this is its name.
                    aria-label="Applied filters"
                    finalFocus={() => !clearing.current}
                  >
                    <div className={styles.body}>
                      <Ledger filters={shown} />
                    </div>
                    <div className={styles.foot}>
                      <button
                        type="button"
                        className={styles.textButton}
                        onClick={(e) => {
                          if (e.detail === 0) focusNext.current = "undo";
                          clearing.current = true;
                          setKeyedSwap(e.detail === 0);
                          setCleared(filters);
                          setToggled(false);
                          onClearFilters();
                        }}
                      >
                        Clear filters
                      </button>
                    </div>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
            {noticeHere.mounted && (
              <div
                ref={notice}
                className={styles.notice}
                data-leaving={noticeHere.leaving || undefined}
                data-snap={keyedSwap || undefined}
                inert={noticeHere.leaving}
                onFocus={() => setHeld((h) => ({ ...h, focus: true }))}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget))
                    setHeld((h) => ({ ...h, focus: false }));
                }}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setHeld((h) => ({ ...h, pointer: true }));
                }}
                onPointerLeave={() => setHeld((h) => ({ ...h, pointer: false }))}
              >
                <span aria-hidden="true">Filters cleared</span>
                <button
                  ref={undo}
                  type="button"
                  className={styles.textButton}
                  onClick={(e) => {
                    if (e.detail === 0) focusNext.current = "line";
                    setKeyedSwap(e.detail === 0);
                    setCleared(null);
                    onUndoClear(cleared ?? []);
                  }}
                >
                  Undo
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </form>
  );
}
