// Desktop search (1024px and wider): the search bar, centred in the Home screen's sticky header,
// opens a command palette (shadcn's Command inside its Dialog) on a click or ⌘K / Ctrl+K. The bar
// morphs into the palette: it grows in place into the palette's field while the list unfolds
// below, and closing plays it back (motion.module.css, "The morph"). The palette keeps one width.
// When a fine mouse pointer highlights a name its content splits down the middle: the column
// holding the field and the list narrows to the left half, and the card, lying under that column,
// slides right into the right half and is uncovered as it clears the column's edge. Keyboard
// highlights split and join with no motion, and pointer leaves never cancel a keyboard highlight.

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogOverlay, DialogPortal, DialogTitle } from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import type { Card } from "./cards";
import { CardThumb, imageAt, MatchedName, setLine, warm, type Match } from "./shared";
import styles from "./motion.module.css";

export const isMac = () =>
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

// Cached media query so pointermove never allocates a new MediaQueryList per event.
const hoverQuery =
  typeof window !== "undefined" ? window.matchMedia("(hover: hover) and (pointer: fine)") : null;
const canHover = () => hoverQuery?.matches ?? false;

// Where a row's right edge lands once the palette splits: the card panel's layout box (its
// transform aside) starts where the split column ends, and the row keeps its inset from the column.
// Measured as a share of the content's layout width, so the open animation's scale doesn't skew it.
function splitRight(row: HTMLElement) {
  const column = row.closest<HTMLElement>("[data-column]");
  const content = column?.parentElement;
  const panel = content?.querySelector<HTMLElement>("[data-card-panel]");
  if (!column || !content || !panel || !content.offsetWidth) return Infinity;
  const box = content.getBoundingClientRect();
  const inset = column.getBoundingClientRect().right - row.getBoundingClientRect().right;
  return box.left + (box.width * panel.offsetLeft) / content.offsetWidth - inset;
}

// The morph's "at the bar" state: where the bar is, written as custom properties on the palette's
// frame for motion.module.css. Relative to the frame (the surface and the content's clip), to the
// field (its fill), and the bar's icon and label relative to the field's own, for their FLIP. The
// palette's parts are read from layout boxes, which the morph's transforms don't move, so this can
// run mid-morph; the bar is read as drawn, pressed or not, so the morph starts where it is seen.
function writeBarGeometry(frame: HTMLElement, bar: HTMLElement) {
  const field = frame.querySelector<HTMLElement>('[data-slot="input-group"]');
  const addon = field?.querySelector<HTMLElement>('[data-slot="input-group-addon"]');
  const icon = addon?.querySelector("svg");
  const input = field?.querySelector("input");
  const barIcon = bar.querySelector("svg");
  const barLabel = bar.querySelector("[data-bar-label]");
  const barKeys = bar.querySelector('[data-slot="kbd-group"]');
  if (!field || !addon || !icon || !input || !barIcon || !barLabel || !barKeys) return;

  const b = bar.getBoundingClientRect();
  const f = frame.getBoundingClientRect();
  const fd = field.getBoundingClientRect();
  // The icon only moves (both are 16px), so its offset inside the moving addon is exact.
  const addonBox = addon.getBoundingClientRect();
  const iconBox = icon.getBoundingClientRect();
  const barIconBox = barIcon.getBoundingClientRect();
  const iconLeft = fd.left + addon.offsetLeft + iconBox.left - addonBox.left;
  const iconTop = fd.top + addon.offsetTop + iconBox.top - addonBox.top;
  // The text scales around the input's left edge; its first glyph starts after the padding.
  const label = barLabel.getBoundingClientRect();
  const inputStyle = getComputedStyle(input);
  const scale = parseFloat(getComputedStyle(barLabel).fontSize) / parseFloat(inputStyle.fontSize);
  const textLeft =
    label.left - (fd.left + input.offsetLeft) - parseFloat(inputStyle.paddingLeft) * scale;
  const textY = label.top + label.height / 2 - (fd.top + input.offsetTop + input.offsetHeight / 2);
  const barStyle = getComputedStyle(bar);

  const px = {
    "--bar-top": b.top - f.top,
    "--bar-right": f.right - b.right,
    "--bar-bottom": f.bottom - b.bottom,
    "--bar-left": b.left - f.left,
    "--bar-radius": parseFloat(barStyle.borderTopLeftRadius),
    "--fill-top": b.top - fd.top,
    "--fill-right": fd.right - b.right,
    "--fill-bottom": fd.bottom - b.bottom,
    "--fill-left": b.left - fd.left,
    "--icon-x": barIconBox.left - iconLeft,
    "--icon-y": barIconBox.top - iconTop,
    "--text-x": textLeft,
    "--text-y": textY,
    "--keys-r": b.right - barKeys.getBoundingClientRect().right,
  };
  for (const [name, value] of Object.entries(px)) frame.style.setProperty(name, `${value}px`);
  frame.style.setProperty("--text-scale", String(scale));
  frame.style.setProperty("--bar-bg", barStyle.backgroundColor);
}

// cmdk selects its first item whenever its value is empty; a sentinel keeps nothing highlighted
// until the mouse or keyboard explicitly picks a row.
const NONE = "\u0000none";

const STEPS = [
  ["Search for a card", "Type any card's name, from Lightning Bolt to the newest set."],
  [
    "See which shops have it",
    "Each shop near you that has the card in stock, with its printings and shop prices.",
  ],
  ["Go and get it", "Head to the shop, or reserve copies there when the shop offers that."],
];

// The ⌘K keys, on the bar and on the palette's field fill, which carries them as the bar grows.
function ShortcutKeys({ className }: { className?: string }) {
  return (
    <KbdGroup className={className}>
      <Kbd className="bg-background">{isMac() ? "⌘" : "Ctrl"}</Kbd>
      <Kbd className="bg-background">K</Kbd>
    </KbdGroup>
  );
}

export function DesktopHome({
  onOpenSearch,
  barRef,
  barCovered,
  inert,
}: {
  onOpenSearch: (byKey?: boolean) => void;
  barRef: Ref<HTMLButtonElement>;
  barCovered: boolean;
  inert?: boolean;
}) {
  return (
    <div inert={inert} className="mx-auto min-h-dvh w-full max-w-5xl bg-background px-10">
      {/* A 1fr auto 1fr grid centres the bar on the page whatever the two labels' widths. The bar
          is shadcn's large size (36px, 14px text), smaller than the palette's field, and looks like
          that field (its fill, the palette's ring) so the morph starts on what is drawn here. */}
      <header
        className={cn(
          styles.header,
          "sticky top-0 z-10 -mx-10 grid grid-cols-[1fr_auto_1fr] items-center bg-background px-10",
        )}
      >
        <span className="justify-self-start font-heading text-lg">Local Cardboard</span>
        <Button
          ref={barRef}
          variant="secondary"
          data-demo="bar"
          data-covered={barCovered ? "" : undefined}
          onClick={(e) => onOpenSearch(e.detail === 0)}
          className={cn(
            styles.tappable,
            styles.press,
            styles.bar,
            "h-9 w-96 justify-start gap-2 rounded-lg px-3 text-sm font-normal ring-1 ring-foreground/10",
          )}
        >
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
          <span data-bar-label className="text-muted-foreground">
            Search for a card
          </span>
          <ShortcutKeys className="ml-auto" />
        </Button>
        <span className="justify-self-end text-sm text-muted-foreground">Tulsa</span>
      </header>
      <section className="mx-auto max-w-2xl pt-20 pb-16 text-center">
        <h1 className="font-heading text-5xl leading-tight text-balance">
          Find a card at a shop near you
        </h1>
        <p className="mt-4 text-base text-pretty text-muted-foreground">
          Local Cardboard shows which game shops in Tulsa have a Magic card in stock, then sends you
          to the shop.
        </p>
      </section>
      <section className="grid grid-cols-3 gap-4 pb-36">
        {STEPS.map(([title, text], i) => (
          <div key={title} className="rounded-xl border p-5">
            <p className="text-xs text-muted-foreground">Step {i + 1}</p>
            <h2 className="mt-0.5 font-heading text-lg">{title}</h2>
            <p className="mt-1 text-sm text-pretty text-muted-foreground">{text}</p>
          </div>
        ))}
      </section>
    </div>
  );
}

// The rows and their descriptions render only when the suggestions change. A highlight re-renders
// the palette, and cmdk marks the highlighted row on its own, so the rows stay as they are.
const PaletteRows = memo(function PaletteRows({
  shown,
  descPrefix,
  onPick,
}: {
  shown: Match[];
  descPrefix: string;
  onPick: (card: Card, byKey: boolean) => void;
}) {
  return shown.map((m, i) => (
    <CommandItem
      key={m.card.name}
      value={m.card.name}
      data-palette-item={i}
      aria-describedby={`${descPrefix}-${i}`}
      onClickCapture={(e) => {
        // Bypass cmdk's internal click handler so picking an unselected row never
        // triggers onValueChange and snaps the closing palette to a split mid-exit.
        e.stopPropagation();
        onPick(m.card, e.detail === 0);
      }}
      onSelect={() => onPick(m.card, true)}
      className={cn(styles.paletteRow, "h-[2.25em] min-w-0 px-3 font-heading text-(length:--fs)")}
    >
      <span data-name className={cn(styles.paletteRowName, "min-w-0 truncate")}>
        <MatchedName match={m} />
      </span>
    </CommandItem>
  ));
});

const RowDescriptions = memo(function RowDescriptions({
  shown,
  descPrefix,
}: {
  shown: Match[];
  descPrefix: string;
}) {
  return (
    <div hidden>
      {shown.map((m, i) => (
        <span key={m.card.name} id={`${descPrefix}-${i}`}>
          {setLine(m.card)}
        </span>
      ))}
    </div>
  );
});

export function SearchPalette({
  open,
  onOpenChange,
  onOpenChangeComplete,
  query,
  onQueryChange,
  matches,
  onPick,
  onSubmit,
  finalFocus,
  bar,
  exit,
  onBarCover,
  onStopDemo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  query: string;
  onQueryChange: (query: string) => void;
  matches: Match[];
  onPick: (card: Card, byKey: boolean) => void;
  onSubmit: (byKey: boolean) => void;
  finalFocus: RefObject<HTMLButtonElement | null> | false;
  /** The header bar the palette morphs from and back into. */
  bar: RefObject<HTMLButtonElement | null>;
  /** How the next close plays: back into the bar, or a fade under a destination page. */
  exit: "morph" | "fade";
  /** Hide the bar while the morph covers it; show it once nothing does. */
  onBarCover: (covered: boolean) => void;
  onStopDemo?: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  // The palette's frame mounts with the popup. Each open and close starts by measuring the bar, so
  // the first frame of either is drawn on it; the bar hides then, unless the close is a fade, and
  // shows again if the palette leaves the page mid-morph (the window narrowed below 1024px).
  const frameRef = useRef<HTMLDivElement | null>(null);
  const setFrame = useCallback(
    (node: HTMLDivElement | null) => {
      frameRef.current = node;
      if (node && bar.current) {
        writeBarGeometry(node, bar.current);
        onBarCover(true);
      }
    },
    [bar, onBarCover],
  );
  useLayoutEffect(() => {
    if (!frameRef.current || !bar.current) return;
    writeBarGeometry(frameRef.current, bar.current);
    onBarCover(open || exit === "morph");
  }, [open, exit, bar, onBarCover]);
  useEffect(() => () => onBarCover(false), [onBarCover]);
  const listRef = useRef<HTMLDivElement>(null);
  const descPrefix = useId();
  const hintId = useId();
  const q = query.trim();
  const shown = useMemo(() => matches.slice(0, 50), [matches]);

  // Highlighted card name ("" for none), whether its reveal skips motion, and which input owns it.
  const [value, setValue] = useState("");
  const [instant, setInstant] = useState(true);
  const [noneTick, setNoneTick] = useState(0);
  const selectionSource = useRef<"mouse" | "key" | null>(null);
  // Track the mouse pointer's last viewport coordinates so WebKit's synthetic scroll-induced
  // pointermove under a stationary cursor never steals a keyboard highlight.
  const lastPt = useRef({ x: Number.NaN, y: Number.NaN });
  // True only during an ArrowUp/ArrowDown keydown so cmdk's internal unmount/click re-selections
  // cannot masquerade as keyboard navigation.
  const keyNav = useRef(false);
  // The frame that follows a wheel scroll until the list settles.
  const wheelFrame = useRef(0);
  // Keep the last highlighted card so the image stays painted while sliding back under the column.
  // Set with the highlight, in the same update, so a highlight renders the palette once.
  const [lastCard, setLastCard] = useState<Card | null>(null);

  const activeIndex = value ? shown.findIndex((m) => m.card.name === value) : -1;
  const highlighted = activeIndex >= 0 ? shown[activeIndex]?.card : undefined;

  // Reopening mid-exit (before onOpenChangeComplete fires) clears any lingering split highlight so
  // the palette never reappears stuck split while the cursor is outside it.
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open && value) {
      // Prototype: resetting who owns the highlight alongside the state it describes.
      // eslint-disable-next-line react-hooks/refs
      selectionSource.current = null;
      setValue("");
      setInstant(true);
      setNoneTick((t) => t + 1);
    }
  }

  // When typing narrows results while open, keep the highlight if the card is still in `shown`;
  // clear it cleanly only if it dropped out. Closing never mutates state until exit finishes.
  const [prevQuery, setPrevQuery] = useState(query);
  if (query !== prevQuery) {
    setPrevQuery(query);
    if (open && value && !shown.some((m) => m.card.name === value)) {
      // eslint-disable-next-line react-hooks/refs -- as above
      selectionSource.current = null;
      setValue("");
      setInstant(true);
      setNoneTick((t) => t + 1);
    }
  }

  // Callback ref: captures cmdk's listbox id the instant FloatingPortal mounts the list. cmdk hands
  // its list a new ref function on every render, so this runs on every commit; it sets state only
  // when the id is new (each opening makes a new list), or every highlight would render the palette
  // twice.
  const [listboxId, setListboxId] = useState<string | undefined>(undefined);
  const listboxIdRef = useRef<string | undefined>(undefined);
  const setListRef = useCallback((node: HTMLDivElement | null) => {
    listRef.current = node;
    if (node?.id && node.id !== listboxIdRef.current) {
      listboxIdRef.current = node.id;
      setListboxId(node.id);
    }
  }, []);

  useEffect(() => warm(shown.slice(0, 20).map((m) => imageAt(m.card, "normal"))), [shown]);

  // Record mouse coordinates outside the list so a cursor resting over the list before open
  // already has a baseline for stationary-pointer detection.
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      if (listRef.current?.contains(e.target as Node)) return;
      lastPt.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);

  // Reset the list scroll position on text changes (keeping a surviving active option in view)
  // and on reopen when nothing is highlighted.
  const scrolledQueryRef = useRef(query);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) {
      scrolledQueryRef.current = query;
      return;
    }
    if (scrolledQueryRef.current !== query) {
      scrolledQueryRef.current = query;
      list.scrollTop = 0;
      if (activeIndex >= 0) {
        list
          .querySelector<HTMLElement>(`[data-palette-item="${activeIndex}"]`)
          ?.scrollIntoView({ block: "nearest" });
      }
    }
  }, [query, activeIndex]);

  // Reopening starts at the top. Only on opening: a pointer leaving the palette keeps its place.
  useLayoutEffect(() => {
    if (open && listRef.current) listRef.current.scrollTop = 0;
  }, [open]);

  // `aria-activedescendant` names cmdk's own id for the highlighted option, which exists only in its
  // DOM, so it is written there after commit. Kept out of state: a second render per highlight
  // costs a frame.
  useLayoutEffect(() => {
    const input = inputRef.current;
    const item =
      open && activeIndex >= 0
        ? listRef.current?.querySelector<HTMLElement>(`[data-palette-item="${activeIndex}"]`)
        : null;
    if (item?.id) input?.setAttribute("aria-activedescendant", item.id);
    else input?.removeAttribute("aria-activedescendant");
  }, [open, activeIndex, shown]);

  // The card of the row at `el`. Unsplit, only the part of a row left of its split edge counts, so
  // the split never pulls a row out from under the pointer; past it the row only tints
  // (motion.module.css). `x` null skips the measurement (synthetic moves without coordinates).
  const cardAt = (el: Element | null, x: number | null) => {
    const row = el?.closest<HTMLElement>("[data-palette-item]");
    if (!row || (x !== null && x > splitRight(row))) return undefined;
    return shown[Number(row.dataset.paletteItem)]?.card;
  };
  // Make `card` the mouse highlight, or clear a mouse highlight when there is none.
  const highlightByMouse = (card: Card | undefined) => {
    if (card) {
      if (value === card.name && selectionSource.current === "mouse") return;
      selectionSource.current = "mouse";
    } else {
      if (selectionSource.current !== "mouse") return;
      selectionSource.current = null;
    }
    setInstant(false);
    setValue(card?.name ?? "");
    if (card) setLastCard(card);
  };
  // The wheel's frames run after this render; they call the latest of both.
  const mouse = useRef({ cardAt, highlightByMouse });
  useLayoutEffect(() => {
    mouse.current = { cardAt, highlightByMouse };
  });

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) {
          selectionSource.current = null;
          setValue("");
          setInstant(true);
          setNoneTick((t) => t + 1);
          onBarCover(false);
        }
        onOpenChangeComplete?.(nextOpen);
      }}
    >
      <DialogPortal>
        {/* Ronny's exception: the palette morphs from the bar and the backdrop fades, however it opened. */}
        <DialogOverlay className={cn(styles.tokens, styles.backdrop, "z-40")} />
        {/* The frame holds the palette's resting box and the --bar-* geometry. Base UI unmounts the
            popup when the popup's own transitions end, so the popup carries the clip, and the
            surface, which the clip would cut the shadow off, follows it as a sibling. */}
        <div ref={setFrame} data-palette-frame className={cn(styles.tokens, styles.paletteFrame)}>
          <DialogPrimitive.Popup
            data-slot="dialog-content"
            data-palette
            data-exit={exit}
            inert={!open}
            finalFocus={finalFocus}
            data-split={highlighted ? "" : undefined}
            data-instant={instant ? "" : undefined}
            className={cn(styles.palette, "outline-none")}
          >
            <DialogTitle className="sr-only">Search for a card</DialogTitle>
            <Command
              shouldFilter={false}
              loop={false}
              vimBindings={false}
              disablePointerSelection
              value={value || `${NONE}${noneTick}`}
              onValueChange={(v) => {
                // Accept cmdk's value changes only from explicit arrow-key navigation; bump the
                // sentinel on any internal unmount/click re-selection so cmdk resets to none.
                if (!keyNav.current) {
                  setNoneTick((t) => t + 1);
                  return;
                }
                keyNav.current = false;
                const next = v.startsWith(NONE) ? "" : v;
                selectionSource.current = next ? "key" : null;
                setInstant(true);
                setValue(next);
                const card = shown.find((m) => m.card.name === next)?.card;
                if (card) setLastCard(card);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  keyNav.current = true;
                  queueMicrotask(() => {
                    keyNav.current = false;
                  });
                }
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (highlighted) onPick(highlighted, true);
                  else if (q) onSubmit(true);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  onOpenChange(false);
                }
              }}
              onPointerLeave={(e) => {
                // Only clear a mouse-owned highlight, never a keyboard arrow selection or closing popup.
                if (
                  !open ||
                  e.pointerType !== "mouse" ||
                  selectionSource.current !== "mouse" ||
                  !value
                )
                  return;
                selectionSource.current = null;
                setInstant(false);
                setValue("");
              }}
              className="relative h-auto rounded-xl! p-0"
            >
              {/* The card lies under the column (z-10 below its z-20). Unsplit it sits just left of
                the right half, covered; split, it has slid right into the right half (motion.module.css). */}
              <div
                data-card-panel
                aria-hidden
                className={cn(
                  styles.cardPanel,
                  "absolute top-0 left-1/2 z-10 flex w-1/2 flex-col items-center justify-center",
                )}
              >
                {lastCard && (
                  <>
                    <CardThumb
                      key={lastCard.name}
                      card={lastCard}
                      width="var(--card-w)"
                      size="normal"
                    />
                    {/* Name and set on their own lines, wrapping, so a long set name shows in full. */}
                    <div
                      data-card-caption
                      className={cn(
                        styles.caption,
                        "mt-1.5 w-full text-center text-xs text-muted-foreground",
                      )}
                    >
                      <p className="font-heading text-foreground">{lastCard.name}</p>
                      <p data-set-line>{setLine(lastCard)}</p>
                    </div>
                  </>
                )}
              </div>
              {/* The column: opaque, above the card, its width animated (styles.column). */}
              <div data-column className={cn(styles.column, "relative z-20 bg-popover")}>
                <div className="p-2 pb-1">
                  {/* The fill draws the field (its colour, focus ring and the bar's keys), so it can
                    grow from the bar's box while the field's own box stays put. */}
                  <InputGroup
                    className={cn(
                      styles.field,
                      "isolate h-(--field-h) rounded-lg border-0 bg-transparent text-(length:--fs) shadow-none transition-none has-[[data-slot=input-group-control]:focus-visible]:ring-0",
                    )}
                  >
                    <span data-field-fill aria-hidden className={styles.fieldFill}>
                      <ShortcutKeys className={styles.fieldKeys} />
                    </span>
                    <InputGroupAddon className={styles.fieldIcon}>
                      <SearchIcon className="size-4" />
                    </InputGroupAddon>
                    <InputGroupInput
                      ref={inputRef}
                      autoFocus
                      role="combobox"
                      aria-autocomplete="list"
                      aria-expanded={shown.length > 0}
                      aria-controls={shown.length > 0 ? listboxId : undefined}
                      aria-describedby={q ? undefined : hintId}
                      aria-label="Card name"
                      placeholder="Search for a card"
                      autoComplete="off"
                      spellCheck={false}
                      data-1p-ignore
                      value={query}
                      onKeyDown={(e) => {
                        // Keep native caret movement and Shift+Home/End text selection on the input, and
                        // modified arrows (selecting, jumping) too: only a plain ↑ or ↓ moves the highlight.
                        const arrow = e.key === "ArrowUp" || e.key === "ArrowDown";
                        const modified = e.shiftKey || e.altKey || e.metaKey || e.ctrlKey;
                        if (e.key === "Home" || e.key === "End" || (arrow && modified))
                          e.stopPropagation();
                      }}
                      onChange={(e) => onQueryChange(e.target.value)}
                      className={cn(styles.fieldText, "text-(length:--fs) md:text-(length:--fs)")}
                    />
                  </InputGroup>
                </div>
                {/* The listbox exists only with options; the hint and the no-match line sit outside it. */}
                {shown.length === 0 ? (
                  <div className="h-(--list-h) px-2 py-1 text-sm text-muted-foreground">
                    {q ? (
                      <p className="py-10 text-center">No card name starts with “{q}”.</p>
                    ) : (
                      <p id={hintId} className="px-2 py-3">
                        Type the start of a card’s name.
                      </p>
                    )}
                  </div>
                ) : (
                  <CommandList
                    ref={setListRef}
                    aria-label="Suggestions"
                    className="h-(--list-h) max-h-none scroll-py-2 px-2 py-1"
                    onPointerEnter={(e) => {
                      if (e.pointerType === "mouse" && canHover()) {
                        warm(shown.map((m) => imageAt(m.card, "normal")));
                      }
                    }}
                    onPointerMove={(e) => {
                      if (!open || e.pointerType !== "mouse" || !canHover()) return;
                      const prevX = lastPt.current.x;
                      const prevY = lastPt.current.y;
                      if (e.clientX === prevX && e.clientY === prevY) return;
                      lastPt.current = { x: e.clientX, y: e.clientY };
                      if (Number.isNaN(prevX) && selectionSource.current === "key" && e.isTrusted)
                        return;
                      const card = cardAt(
                        e.target as Element,
                        e.clientX !== 0 || e.clientY !== 0 ? e.clientX : null,
                      );
                      if (card) highlightByMouse(card);
                    }}
                    onWheel={(e) => {
                      // A wheel scroll moves rows under a still pointer: once the list has moved, the
                      // row under the pointer becomes the mouse highlight, or none. Not onScroll, so a
                      // reset on typing or an arrow key's scroll never fakes a hover.
                      if (!open || !canHover()) return;
                      lastPt.current = { x: e.clientX, y: e.clientY };
                      cancelAnimationFrame(wheelFrame.current);
                      let top = Number.NaN;
                      let still = 0;
                      const step = () => {
                        const list = listRef.current;
                        if (!list || selectionSource.current === "key") return;
                        const { x, y } = lastPt.current;
                        mouse.current.highlightByMouse(
                          mouse.current.cardAt(document.elementFromPoint(x, y), x),
                        );
                        // Follow a smooth scroll until the list has held still for three frames.
                        still = list.scrollTop === top ? still + 1 : 0;
                        top = list.scrollTop;
                        if (still < 3) wheelFrame.current = requestAnimationFrame(step);
                      };
                      wheelFrame.current = requestAnimationFrame(step);
                    }}
                  >
                    <PaletteRows shown={shown} descPrefix={descPrefix} onPick={onPick} />
                  </CommandList>
                )}
                <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
                  {q
                    ? shown.length === 0
                      ? `No card name starts with ${q}.`
                      : `${shown.length} ${shown.length === 1 ? "suggestion" : "suggestions"}`
                    : ""}
                </p>
                <RowDescriptions shown={shown} descPrefix={descPrefix} />
              </div>
              <footer
                className={cn(
                  styles.paletteFooter,
                  "relative z-20 flex items-center gap-4 border-t px-4 py-2.5 text-xs text-muted-foreground",
                )}
              >
                <span data-hint className="flex items-center gap-1.5">
                  <KbdGroup>
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd>
                  </KbdGroup>
                  Move
                </span>
                <span data-hint className="flex items-center gap-1.5">
                  <Kbd>Enter</Kbd>
                  Choose
                </span>
                <span data-hint className="flex items-center gap-1.5">
                  <Kbd>Esc</Kbd>
                  Close
                </span>
                {onStopDemo && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-demo-stop=""
                    onKeyDown={(e) => {
                      // Stop Enter/Space from bubbling to cmdk's Command keydown so native button
                      // activation fires instead of selecting a highlighted card.
                      if (e.key === "Enter" || e.key === " ") e.stopPropagation();
                    }}
                    onClick={() => {
                      inputRef.current?.focus({ preventScroll: true });
                      onStopDemo();
                    }}
                    className={cn(
                      styles.tappable,
                      styles.press,
                      "-my-2 ml-auto text-xs text-muted-foreground",
                    )}
                  >
                    Stop demo
                  </Button>
                )}
              </footer>
            </Command>
          </DialogPrimitive.Popup>
          <div data-palette-surface aria-hidden className={styles.surface} />
        </div>
      </DialogPortal>
    </Dialog>
  );
}
