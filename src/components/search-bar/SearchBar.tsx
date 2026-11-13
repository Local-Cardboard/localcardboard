import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AdvancedSearchIcon } from "./AdvancedSearchIcon";
import { ClearIcon } from "./ClearIcon";
import type { FilterGroup } from "./filters";
import { Ledger } from "./Ledger";
import { OpenArrow } from "./OpenArrow";
import { SearchIcon, type SearchIconState } from "./SearchIcon";
import styles from "./search-bar.module.css";

// The search bar (DESIGN.md § Components, Search). Kept by Ronny on Nov 9,
// 2026 ("Search bar", #235); not approved yet.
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
// - Filters from advanced search never go into the bar. One line under it says
//   what is filtered, by field: "Filtered by Type, Identity +3" (Ronny, Nov 13;
//   it showed the first filter in full until then). It reads as a state, not
//   a second filters button; the values are in the ledger.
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
//   every filter in plain words, and "Clear filters". The line is a card of
//   the ledger's ground; open, it becomes the top of one card with it, headed "Filters", and the panel slides down
//   out from under it; closing, it slides back up into it (Ronny's "Middle",
//   Nov 13). A press
//   outside or Escape closes it; from the keyboard it opens and closes at
//   once. The arrow at the line's end points down at it, and turns over to
//   point up while it is open, on the panel's clock (OpenArrow.tsx).
// - "Search cards" in the empty bar is our own words, not the field's
//   placeholder. Keys never move them: typing, pasting or deleting hides and
//   shows them in the same frame as the text (Ronny's "Instant", Nov 13). Only
//   the clear button, a press, brings them back with a short fade.
// - "Clear filters" can be undone: the line's place says "Filters cleared" with
//   an Undo button for eight seconds.
// - What leaves fades out (the line, the count, the notice), faster than it
//   came in; the ledger slides back up. Each stays in the page until it is gone.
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
/**
 * The ledger's panel slides back up into the line in 240ms (the stylesheet's
 * .panel[data-leaving]), its own time, not the bar's quick fade-out; it
 * stays in the page that long, plus a frame.
 */
const LEDGER_LEAVE_MS = 260;
/** The line and the notice trade places over 200ms (the stylesheet's crossfade), plus a frame. */
const SWAP_MS = 220;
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
  const open = (ledgerOpen ?? toggled) && filters.length > 0;
  const close = useCallback(() => setToggled(false), []);

  // The last filters that were on: what the line, the ledger and the count
  // show while they fade out.
  const [kept, setKept] = useState(filters);
  if (filters.length > 0 && filters !== kept) setKept(filters);
  const shown = filters.length > 0 ? filters : kept;

  // The filters "Clear filters" took off, while Undo can still bring them back.
  const [cleared, setCleared] = useState<FilterGroup[] | null>(null);
  if (cleared && filters.length > 0) setCleared(null);
  const noticeUp = filters.length === 0 && (cleared !== null || show === "cleared");
  useEffect(() => {
    if (!cleared) return;
    const timer = setTimeout(() => setCleared(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [cleared]);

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
  const panelHere = usePresence(open, LEDGER_LEAVE_MS);
  const noticeHere = usePresence(noticeUp, SWAP_MS);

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
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const under = useRef<HTMLDivElement>(null);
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

  // While the ledger is open, a press outside it or Escape closes it; Escape
  // also hands focus back to the line.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // The motion inspector isn't the page: using it leaves an open ledger open.
      if (target.closest("[data-feedback-toolbar]")) return;
      if (under.current?.contains(target)) return;
      setSnap(false);
      close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setSnap(true);
      close();
      line.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);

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

  // The fields filtered, each once, in order: the line names the first two
  // and counts the rest.
  const fields = [...new Set(shown.map((f) => f.field))];
  const named = fields.slice(0, 2).join(", ");
  const more = fields.length - 2;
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
            tabIndex={typed ? 0 : -1}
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

      {(lineHere.mounted || noticeHere.mounted) && (
        <div ref={under} className={styles.under}>
          {((lineHere.mounted && fields.length > 0) || panelHere.mounted) && (
            // The line and the ledger are one card: the panel slides out from
            // behind the line, and the card's edge is drawn round both at once.
            <div className={styles.card}>
              {lineHere.mounted && fields.length > 0 && (
                <button
                  ref={line}
                  type="button"
                  className={styles.line}
                  data-leaving={lineHere.leaving || undefined}
                  // The open look (the card, "Filters") follows the arrow: it holds
                  // while the line fades out after "Clear filters", rather than
                  // closing inside a line that is leaving.
                  data-open={turned || undefined}
                  // At once from the keyboard, but not as the line fades out: then
                  // it keeps its look and fades as one.
                  data-snap={(snap && !lineHere.leaving) || undefined}
                  // Read aloud as words, not "plus 3".
                  aria-label={`Filtered by ${named}${more > 0 ? `, and ${more} more` : ""}`}
                  inert={lineHere.leaving}
                  aria-expanded={open}
                  onClick={(e) => {
                    setSnap(e.detail === 0);
                    setToggled(!open);
                  }}
                >
                  {/* Open, the line is the ledger's heading; its name stays the summary. */}
                  <span className={styles.heading} aria-hidden="true">
                    Filters
                  </span>
                  <span className={styles.lineWords}>
                    <span className={styles.quiet}>Filtered by </span>
                    {named}
                  </span>
                  {more > 0 && <span className={styles.more}>+{more}</span>}
                  <span
                    className={styles.chevron}
                    data-turned={turned || undefined}
                    data-snap={snap || undefined}
                  >
                    <OpenArrow />
                  </span>
                </button>
              )}
              {panelHere.mounted && (
                // The drawer's frame holds still; the panel slides inside it.
                <div className={styles.drawer}>
                  <div
                    className={styles.panel}
                    data-leaving={panelHere.leaving || undefined}
                    // At once from the keyboard; only a fade when the line goes too.
                    data-snap={(snap && !lineHere.leaving) || undefined}
                    data-fade={lineHere.leaving || undefined}
                    inert={panelHere.leaving}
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
                          setCleared(filters);
                          setToggled(false);
                          onClearFilters();
                        }}
                      >
                        Clear filters
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          {noticeHere.mounted && (
            <div
              className={styles.notice}
              data-leaving={noticeHere.leaving || undefined}
              inert={noticeHere.leaving}
            >
              <span aria-hidden="true">Filters cleared</span>
              <button
                ref={undo}
                type="button"
                className={styles.textButton}
                onClick={(e) => {
                  if (e.detail === 0) focusNext.current = "line";
                  setCleared(null);
                  onUndoClear(cleared ?? []);
                }}
              >
                Undo
              </button>
            </div>
          )}
        </div>
      )}
    </form>
  );
}
