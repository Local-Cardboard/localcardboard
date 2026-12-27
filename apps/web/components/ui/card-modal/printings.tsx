"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../button";
import { Credit, SetLine, shopCount } from "./card-info";
import { type ModalPrinting, useCardFace, useCardSelection, useCardShops } from "./context";
import { Icon } from "./icon";
import { label as nameOf, plural } from "./listings";
import { useDesktop, useMedia } from "./use-media";

const image = "col-start-1 row-start-1 aspect-63/88 w-full rounded-card-image object-contain";
const flip =
  "transform-3d transition-transform duration-[400ms] ease-modal motion-reduce:transition-none";

const LIST_WINDOW_MIN = 32;
const LIST_ROW_HEIGHT = 78;
const LIST_OVERSCAN = 6;
const LIST_MARGIN = 3;

const STRIP_WINDOW_MIN = 24;
const STRIP_OVERSCAN = 5;
const STRIP_MARGIN = 2;

type Window = { start: number; end: number };

function windowAround(index: number, count: number, visible: number, overscan: number): Window {
  const half = Math.ceil(visible / 2);
  return {
    start: Math.max(0, index - half - overscan),
    end: Math.min(count, index + half + overscan + 1),
  };
}

function windowFromScroll(
  firstVisible: number,
  visible: number,
  count: number,
  overscan: number,
): Window {
  return {
    start: Math.max(0, firstVisible - overscan),
    end: Math.min(count, firstVisible + visible + overscan),
  };
}

/** A plain thumbnail for unselected slides and the printing list, without context or state hooks. */
function Thumbnail({ src }: { src: string | null }) {
  return (
    <span className="grid w-full rounded-card-image bg-surface-sunken">
      {src ? (
        <img src={src} alt="" draggable={false} loading="lazy" className={image} />
      ) : (
        <span className={image} />
      )}
    </span>
  );
}

/** The large picture sits over the small one, which is there first. */
function Picture({
  printing,
  isDrawn,
  onDrawn,
}: {
  printing: ModalPrinting;
  isDrawn: (src: string) => boolean;
  onDrawn: (src: string) => void;
}) {
  const { current, picture, onPictureDrawn } = useCardSelection();
  const { side } = useCardFace();
  const [front, back] = current ? current.printing.images : [];
  const frontSrc = front?.urls.display;
  const [state, setState] = useState<"loading" | "drawn" | "failed">(() =>
    frontSrc && isDrawn(frontSrc) ? "drawn" : "loading",
  );
  const [lastSrc, setLastSrc] = useState(frontSrc);
  if (frontSrc !== lastSrc) {
    setLastSrc(frontSrc);
    setState(frontSrc && isDrawn(frontSrc) ? "drawn" : "loading");
  }
  const small = front?.urls.thumb ?? printing.thumbnail;
  // If the large one fails, the browser draws a broken picture and the card's name in its place.
  // These then go over it, but not over the back once the card is turned.
  const under = `${image} backface-hidden ${front && side === 0 && state === "failed" ? "z-1" : ""}`;
  // Hold off on the back face until the player turns the card or the front has drawn.
  const showBack = back && (side === 1 || state === "drawn");
  return (
    <span className="grid w-full rounded-card-image bg-surface-sunken">
      <span
        className={`col-start-1 row-start-1 grid ${back ? flip : ""} ${back && side === 1 ? "rotate-y-180" : ""}`}
      >
        {small ? (
          <img src={small} alt="" draggable={false} loading="lazy" className={under} />
        ) : (
          <span
            className={`${image} grid place-content-center text-center text-label text-content-tertiary`}
          >
            No card image
          </span>
        )}
        {/* It leaves once the large one is drawn, or their edges would blend. */}
        {front && state !== "drawn" && picture && (
          <img src={picture} alt="" draggable={false} className={under} />
        )}
        {front && (
          <img
            src={front.urls.display}
            fetchPriority="high"
            onLoad={({ currentTarget }) => {
              void currentTarget.decode().then(
                () => {
                  onDrawn(front.urls.display);
                  setState("drawn");
                  onPictureDrawn?.(printing.scryfallId);
                },
                () => {},
              );
            }}
            onError={() => setState("failed")}
            alt={front.name}
            aria-hidden={side === 1}
            draggable={false}
            className={`${image} backface-hidden`}
          />
        )}
        {showBack && (
          <img
            src={back.urls.display}
            fetchPriority={side === 1 ? "high" : "low"}
            alt={back.name}
            aria-hidden={side === 0}
            draggable={false}
            className={`${image} rotate-y-180 backface-hidden`}
          />
        )}
      </span>
    </span>
  );
}

/** One way to choose a printing. The arrow keys move between them. */
function Choice({
  printing: one,
  name,
  selected,
  position,
  total,
  onSelect,
  className,
  children,
}: {
  printing: ModalPrinting;
  name: string;
  selected: boolean;
  position?: number;
  total?: number;
  onSelect: (id: string) => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <label data-selected={selected || undefined} className={className}>
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={selected}
        aria-posinset={position}
        aria-setsize={total}
        onChange={() => onSelect(one.scryfallId)}
      />
      {children}
    </label>
  );
}

const label = (one: ModalPrinting) => `${one.setCode.toUpperCase()} #${one.collectorNumber}`;

/** Loads more printings as it comes into view. Pressing it works too, such as after a failure. */
function More({ className }: { className: string }) {
  const { more, onMore, printings } = useCardSelection();
  const desktop = useDesktop();
  const box = useRef<HTMLDivElement>(null);
  const load = useEffectEvent(() => onMore?.());
  useEffect(() => {
    if (!more || !box.current) return;
    const watcher = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) load();
    });
    watcher.observe(box.current);
    return () => watcher.disconnect();
    // A page can bring only printings already listed. That still makes a new list, so the pages
    // after it load too.
  }, [more, printings]);
  if (!more) return null;
  return (
    <div ref={box} className={className}>
      <Button variant={desktop ? "quiet" : "secondary"} onClick={onMore}>
        Show more
      </Button>
    </div>
  );
}

const Slide = memo(function Slide({
  printing,
  name,
  selected,
  position,
  total,
  onSelect,
  isDrawn,
  onDrawn,
}: {
  printing: ModalPrinting;
  name: string;
  selected: boolean;
  position?: number;
  total?: number;
  onSelect: (id: string) => void;
  isDrawn: (src: string) => boolean;
  onDrawn: (src: string) => void;
}) {
  return (
    <Choice
      printing={printing}
      name={name}
      selected={selected}
      position={position}
      total={total}
      onSelect={onSelect}
      className={`group/slide relative shrink-0 basis-(--slide) touch-manipulation snap-center text-center ${selected ? "cursor-default" : "cursor-pointer"}`}
    >
      <span
        className={`block rounded-card-image outline-offset-2 outline-border-strong duration-modal ease-modal group-has-focus-visible/slide:outline-2 motion-safe:transition-transform ${selected ? "scale-(--grow)" : ""}`}
      >
        {selected ? (
          <Picture printing={printing} isDrawn={isDrawn} onDrawn={onDrawn} />
        ) : (
          <Thumbnail src={printing.thumbnail} />
        )}
      </span>
      {/* The chosen card grows over its own note. The bar below says the same. */}
      <span
        className={`block min-h-[calc(var(--reach)+4px)] pt-2 text-label ${selected ? "invisible" : ""}`}
      >
        {label(printing)}
        <span className="block text-content-tertiary">{shopCount(printing.shopCount)}</span>
      </span>
    </Choice>
  );
});

const PrintingRow = memo(function PrintingRow({
  printing,
  name,
  selected,
  position,
  total,
  onSelect,
}: {
  printing: ModalPrinting;
  name: string;
  selected: boolean;
  position?: number;
  total?: number;
  onSelect: (id: string) => void;
}) {
  return (
    <Choice
      printing={printing}
      name={name}
      selected={selected}
      position={position}
      total={total}
      onSelect={onSelect}
      className={`relative grid cursor-pointer touch-manipulation scroll-my-2 grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3 rounded-control p-2 -outline-offset-2 outline-border-strong hover:bg-surface-raised-hover has-focus-visible:outline-2 ${selected ? "bg-surface-sunken" : ""}`}
    >
      <span
        className={`rounded-card-image outline-offset-1 outline-border-strong ${selected ? "outline-2" : ""}`}
      >
        <Thumbnail src={printing.thumbnail} />
      </span>
      <span className="wrap-anywhere">
        {label(printing)}
        <span className="block text-label text-content-tertiary">
          {printing.releasedAt.slice(0, 4)}
          {printing.language !== "en" && ` · ${nameOf("language", printing.language)}`}
        </span>
      </span>
      <span className="text-end text-label text-content-tertiary tabular-nums">
        {shopCount(printing.shopCount)}
      </span>
    </Choice>
  );
});

/** Picks a jump target for Home, End, and wrap-around across a windowed radiogroup. */
function radioJump(
  event: KeyboardEvent<HTMLElement>,
  at: number,
  count: number,
  windowed: boolean,
) {
  if (count <= 1) return undefined;
  if (event.key === "Home") return 0;
  if (event.key === "End") return count - 1;
  if (!windowed) return undefined;
  if ((event.key === "ArrowLeft" || event.key === "ArrowUp") && at === 0) return count - 1;
  if ((event.key === "ArrowRight" || event.key === "ArrowDown") && at === count - 1) return 0;
  return undefined;
}

/** Finds the slide nearest the middle of the strip using O(1) uniform stride math. */
function nearestSlide(box: HTMLElement, count: number): number {
  if (count <= 1) return 0;
  const first = box.children[0];
  const second = box.children[1];
  if (!(first instanceof HTMLElement) || !(second instanceof HTMLElement)) return 0;
  const scrollLeft = box.scrollLeft;
  const halfBox = box.clientWidth / 2;
  const centerAt = (index: number) => {
    const slide = box.children[index];
    return slide instanceof HTMLElement ? slide.offsetLeft + slide.offsetWidth / 2 - halfBox : 0;
  };
  const firstLeft = first.offsetLeft;
  const firstCenter = firstLeft + first.offsetWidth / 2 - halfBox;
  const stride = second.offsetLeft - firstLeft;
  if (stride > 0) {
    const guess = Math.max(0, Math.min(count - 1, Math.round((scrollLeft - firstCenter) / stride)));
    const guessDist = Math.abs((guess === 0 ? firstCenter : centerAt(guess)) - scrollLeft);
    // For uniform slides, strictly within half a stride guarantees no other slide is closer.
    if (guessDist < stride / 2) return guess;
    let best = guess;
    let bestDist = guessDist;
    if (guess > 0) {
      const prevDist = Math.abs((guess - 1 === 0 ? firstCenter : centerAt(guess - 1)) - scrollLeft);
      if (prevDist <= bestDist) {
        best = guess - 1;
        bestDist = prevDist;
      }
    }
    if (guess + 1 < count) {
      const nextDist = Math.abs(centerAt(guess + 1) - scrollLeft);
      if (nextDist < bestDist) {
        best = guess + 1;
        bestDist = nextDist;
      }
    }
    if (bestDist <= stride) return best;
  } else if (stride === 0) {
    return 0;
  }
  // Safe binary search fallback if slide widths ever vary non-uniformly.
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (centerAt(mid) < scrollLeft) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(centerAt(lo - 1) - scrollLeft) <= Math.abs(centerAt(lo) - scrollLeft)) {
    return lo - 1;
  }
  return lo;
}

/** The swiping strip: which card is chosen, and moving to one from anywhere. */
function useStrip() {
  const { printings, printing, onPrintingChange, more, onMore } = useCardSelection();
  const strip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const swiped = useRef(false);
  const started = useRef(false);
  const pendingFocus = useRef(false);
  /** True while the strip is on its way to a card chosen by a button, tap or key. */
  const driven = useRef(false);
  const count = printings.length;
  const windowed = count > STRIP_WINDOW_MIN;
  const at = printings.findIndex((one) => one.scryfallId === printing);
  /** The last card asked for, so quick presses add up. */
  const asked = useRef(at);
  const prevAt = useRef(at);

  const [range, setRange] = useState<Window>(() =>
    windowAround(Math.max(0, at), count, 5, STRIP_OVERSCAN),
  );
  const [lastAt, setLastAt] = useState(at);
  const [lastCount, setLastCount] = useState(count);
  if (windowed && at !== lastAt) {
    setLastAt(at);
    setLastCount(count);
    if (at >= 0) {
      const nearStart = at < range.start + STRIP_MARGIN && range.start > 0;
      const nearEnd = at > range.end - 1 - STRIP_MARGIN && range.end < count;
      const outOfRange = at < range.start || at >= range.end;
      if (outOfRange || nearStart || nearEnd) {
        setRange(windowAround(at, count, 5, STRIP_OVERSCAN));
      }
    }
  } else if (windowed && count !== lastCount) {
    setLastCount(count);
    if (count > lastCount && range.end >= lastCount) {
      setRange({ start: range.start, end: Math.min(count, range.end + STRIP_OVERSCAN) });
    }
  }

  const start = windowed ? Math.min(range.start, Math.max(0, count - 1)) : 0;
  const end = windowed ? Math.min(count, Math.max(range.end, start + 1)) : count;

  /** Distance from one slide's left edge to the next. */
  const pitch = (box: HTMLElement) => {
    const first = box.children[0];
    const second = box.children[1];
    if (first instanceof HTMLElement && second instanceof HTMLElement) {
      const delta = second.offsetLeft - first.offsetLeft;
      if (delta > 0) return delta;
    }
    return first instanceof HTMLElement && first.offsetWidth > 0 ? first.offsetWidth : 1;
  };

  /** How far to scroll to put a card in the middle. */
  const middle = (box: HTMLElement, index: number) => {
    if (!windowed) {
      const slide = box.children[index];
      return slide instanceof HTMLElement
        ? slide.offsetLeft + slide.offsetWidth / 2 - box.clientWidth / 2
        : 0;
    }
    return index * pitch(box);
  };

  // Bring the chosen card to the middle, unless a swipe already put it there.
  useLayoutEffect(() => {
    const jumped = Math.abs(at - prevAt.current) > STRIP_OVERSCAN;
    prevAt.current = at;
    asked.current = at;
    const box = strip.current;
    if (!box || at < 0) return;
    if (pendingFocus.current) {
      pendingFocus.current = false;
      box.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
    }
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    const still =
      !started.current ||
      jumped ||
      // Arrow keys repeat quickly, and a hidden strip has nothing to show.
      document.activeElement?.matches("input[type=radio]:focus-visible") ||
      box.matches("[inert]") ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    started.current = true;
    // A rest that was about to be reported belongs to the last card.
    clearTimeout(timer.current);
    const left = middle(box, at);
    driven.current = Math.abs(left - box.scrollLeft) > 1;
    box.scrollTo({ left, behavior: still ? "instant" : "smooth" });
  }, [at]);

  // Resizing or turning a phone changes the card sizes, so put the chosen card back in the middle.
  const recentre = useEffectEvent((box: HTMLElement) => {
    clearTimeout(timer.current);
    driven.current = true;
    box.scrollTo({ left: middle(box, at), behavior: "instant" });
    timer.current = setTimeout(() => {
      driven.current = false;
    }, 200);
  });
  useEffect(() => {
    const box = strip.current;
    if (!box) return;
    let width = box.clientWidth;
    const watcher = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      recentre(box);
    });
    watcher.observe(box);
    return () => {
      watcher.disconnect();
      clearTimeout(timer.current);
    };
  }, []);

  // Choose once the strip rests, so the shops don't change for every card that passes.
  const onScroll = () => {
    const box = strip.current;
    if (windowed && box && !driven.current) {
      const stepPx = pitch(box);
      const approx = Math.max(0, Math.min(count - 1, Math.round(box.scrollLeft / stepPx)));
      const visible = Math.max(1, Math.ceil((box.clientWidth || stepPx) / stepPx));
      setRange((old) => {
        const needStart = approx < old.start + STRIP_MARGIN && old.start > 0;
        const needEnd = approx > old.end - 1 - STRIP_MARGIN && old.end < count;
        if (!needStart && !needEnd) return old;
        return windowAround(approx, count, visible, STRIP_OVERSCAN);
      });
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const current = strip.current;
      if (!current) return;
      const nearest = windowed
        ? Math.max(0, Math.min(count - 1, Math.round(current.scrollLeft / pitch(current))))
        : nearestSlide(current, count);
      if (nearest === at) driven.current = false;
      const next = printings[nearest];
      if (!next || nearest === at || driven.current) return;
      swiped.current = true;
      onPrintingChange(next.scryfallId);
    }, 120);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = radioJump(event, at, count, windowed);
    if (target === undefined) return;
    const next = printings[target];
    if (!next) return;
    event.preventDefault();
    pendingFocus.current = true;
    if (more && target >= count - 1) onMore?.();
    onPrintingChange(next.scryfallId);
  };

  const step = (by: number) => {
    const wanted = asked.current + by;
    if (more && wanted >= printings.length - 1) onMore?.();
    const next = printings[wanted];
    if (!next) return;
    asked.current = wanted;
    onPrintingChange(next.scryfallId);
  };
  const takeOver = () => {
    driven.current = false;
  };

  return {
    at,
    step,
    windowed,
    start,
    end,
    strip: {
      ref: strip,
      onScroll,
      onKeyDown,
      onPointerDown: takeOver,
      onTouchStart: takeOver,
      onWheel: takeOver,
    },
  };
}

/** Isolated so toggling shop filters or sort never re-renders the printing rows. */
function PrintingListHeader({
  id,
  labelled,
  ref,
}: {
  id: string;
  labelled?: boolean;
  ref: Ref<HTMLParagraphElement>;
}) {
  const { printings, more } = useCardSelection();
  const { filtering } = useCardShops();
  return (
    <p ref={ref} id={id} className="px-2 pt-1 pb-2 text-label text-content-tertiary empty:hidden">
      <span className={labelled ? "" : "sr-only"}>
        {plural(printings.length, "printing")}
        {more && " so far"}
        {filtering && ". "}
      </span>
      {filtering && "Shop counts here ignore your filters."}
    </p>
  );
}

const PrintingList = memo(function PrintingList({
  className,
  labelled,
}: {
  className: string;
  labelled?: boolean;
}) {
  const { printings, printing, more, onMore, onPrintingChange } = useCardSelection();
  const name = useId();
  const list = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLParagraphElement>(null);
  const items = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(LIST_ROW_HEIGHT);
  const pendingFocus = useRef(false);
  const count = printings.length;
  const windowed = count > LIST_WINDOW_MIN;
  const at = printings.findIndex((one) => one.scryfallId === printing);

  const [range, setRange] = useState<Window>(() =>
    windowAround(Math.max(0, at), count, 10, LIST_OVERSCAN),
  );
  const [lastAt, setLastAt] = useState(at);
  const [lastCount, setLastCount] = useState(count);
  if (windowed && at !== lastAt) {
    setLastAt(at);
    setLastCount(count);
    if (at >= 0) {
      const nearStart = at < range.start + LIST_MARGIN && range.start > 0;
      const nearEnd = at > range.end - 1 - LIST_MARGIN && range.end < count;
      const outOfRange = at < range.start || at >= range.end;
      if (outOfRange || nearStart || nearEnd) {
        const visible = Math.max(1, Math.ceil((list.current?.clientHeight || 760) / rowHeight));
        setRange(windowAround(at, count, visible, LIST_OVERSCAN));
      }
    }
  } else if (windowed && count !== lastCount) {
    setLastCount(count);
    if (count > lastCount && range.end >= lastCount) {
      setRange({ start: range.start, end: Math.min(count, range.end + LIST_OVERSCAN) });
    }
  }

  const start = windowed ? Math.min(range.start, Math.max(0, count - 1)) : 0;
  const end = windowed ? Math.min(count, Math.max(range.end, start + 1)) : count;
  const visibleRows = windowed ? printings.slice(start, end) : printings;

  // Keeps the chosen printing visible when it's chosen from somewhere else.
  useLayoutEffect(() => {
    const first = items.current?.firstElementChild;
    if (first instanceof HTMLElement && first.offsetHeight > 0) {
      const measured = first.offsetHeight;
      if (Math.abs(measured - rowHeight) > 1) {
        setRowHeight(measured);
        return;
      }
    }
    const box = list.current;
    if (!box) return;
    const input = box.querySelector<HTMLInputElement>('input[type="radio"]:checked');
    if (pendingFocus.current && input) {
      pendingFocus.current = false;
      input.focus();
    }
    const row = input?.closest("label");
    if (row) {
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [printing, rowHeight]);

  const onScroll = () => {
    if (!windowed) return;
    const box = list.current;
    if (!box) return;
    const offset = header.current?.offsetHeight ?? 0;
    const scroll = Math.max(0, box.scrollTop - offset);
    const visible = Math.max(1, Math.ceil((box.clientHeight || 760) / rowHeight));
    const first = Math.floor(scroll / rowHeight);
    const last = Math.min(count - 1, first + visible);
    setRange((old) => {
      const needStart = first < old.start + LIST_MARGIN && old.start > 0;
      const needEnd = last > old.end - 1 - LIST_MARGIN && old.end < count;
      if (!needStart && !needEnd) return old;
      return windowFromScroll(first, visible, count, LIST_OVERSCAN);
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = radioJump(event, at, count, windowed);
    if (target === undefined) return;
    const next = printings[target];
    if (!next) return;
    event.preventDefault();
    pendingFocus.current = true;
    if (more && target >= count - 1) onMore?.();
    onPrintingChange(next.scryfallId);
  };

  const rows = visibleRows.map((one, offset) => (
    <PrintingRow
      key={one.scryfallId}
      printing={one}
      name={name}
      selected={one.scryfallId === printing}
      position={windowed ? start + offset + 1 : undefined}
      total={windowed ? count : undefined}
      onSelect={onPrintingChange}
    />
  ));

  const spacerStyle = windowed
    ? ({
        "--before": `${start * rowHeight}px`,
        "--after": `${(count - end) * rowHeight}px`,
      } as CSSProperties)
    : undefined;

  return (
    <div
      ref={list}
      role="radiogroup"
      aria-labelledby={`${name}-label`}
      onScroll={windowed ? onScroll : undefined}
      onKeyDown={onKeyDown}
      className={`overflow-y-auto overscroll-contain [scrollbar-width:thin] ${className}`}
    >
      <PrintingListHeader ref={header} id={`${name}-label`} labelled={labelled} />
      {windowed ? (
        <div ref={items} style={spacerStyle} className="pt-(--before) pb-(--after)">
          {rows}
        </div>
      ) : (
        rows
      )}
      {end === count && <More className="grid place-items-center p-2" />}
    </div>
  );
});

const VIEWS = ["Cards", "List"] as const;
type View = (typeof VIEWS)[number];

function Switch({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label="Show printings as"
      className="flex rounded-control border border-border-strong"
    >
      {VIEWS.map((one) => (
        <label
          key={one}
          className="relative flex min-h-11 cursor-pointer touch-manipulation items-center px-4 outline-offset-2 outline-border-strong transition-colors duration-feedback ease-feedback select-none first:rounded-s-[7px] last:rounded-e-[7px] not-first:border-s not-first:border-border-strong not-has-checked:hover:bg-surface-raised-hover has-checked:bg-surface-inverse has-checked:text-content-inverse has-focus-visible:z-1 has-focus-visible:outline-2"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={one === view}
            onChange={() => onChange(one)}
          />
          {one}
        </label>
      ))}
    </div>
  );
}

/** Isolated so flipping a double-faced card doesn't re-render the printings strip or list. */
function TurnOverButton() {
  const { hasBack, turn } = useCardFace();
  const desktop = useDesktop();
  if (!hasBack) return null;
  return (
    <Button variant={desktop ? "quiet" : "secondary"} onClick={turn}>
      Turn over
    </Button>
  );
}

/** Stays in view while the page scrolls, with the set between the two steps. */
function Bar({ step, first, last }: { step: (by: number) => void; first: boolean; last: boolean }) {
  const desktop = useDesktop();
  const back = { "aria-label": "Previous printing", disabled: first, onClick: () => step(-1) };
  const forward = { "aria-label": "Next printing", disabled: last, onClick: () => step(1) };
  return (
    <div className="sticky top-0 z-1 grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 border-y border-border bg-surface-raised px-4 py-3 md:px-6">
      {desktop ? (
        <Button variant="quiet" className="-ms-3 w-11" {...back}>
          <Icon name="back" />
        </Button>
      ) : (
        <Button variant="secondary" {...back}>
          <span aria-hidden="true">←</span>
        </Button>
      )}
      <SetLine />
      {desktop ? (
        <Button variant="quiet" className="-me-3 w-11" {...forward}>
          <Icon name="forward" />
        </Button>
      ) : (
        <Button variant="secondary" {...forward}>
          <span aria-hidden="true">→</span>
        </Button>
      )}
    </div>
  );
}

/**
 * The cards to swipe through, with the list beside them on wide windows and behind a switch on
 * others. Its two parts sit straight in the modal's layout.
 */
export const Printings = memo(function Printings({ children }: { children: ReactNode }) {
  const { printings, printing, more, onPrintingChange } = useCardSelection();
  const drawn = useRef(new Set<string>());
  const isDrawn = useCallback((src: string) => drawn.current.has(src), []);
  const onDrawn = useCallback((src: string) => {
    drawn.current.add(src);
  }, []);
  const { at, step, windowed, start, end, strip } = useStrip();
  const [view, setView] = useState<View>("Cards");
  const listBeside = useMedia("(min-width: 80rem)");
  const listed = !listBeside && view === "List";
  const name = useId();
  const count = printings.length;
  const visibleSlides = windowed ? printings.slice(start, end) : printings;
  const stripStyle = windowed
    ? ({ "--before": start, "--after": count - end } as CSSProperties)
    : undefined;
  return (
    <>
      {listBeside && <PrintingList labelled className="p-3" />}
      {/* On narrow screens this box isn't there, so the bar below sticks for the whole page. */}
      <div className="contents min-w-0 scroll-pt-22 overflow-y-auto overscroll-contain lg:block xl:border-s xl:border-border">
        <div className="flex items-center justify-between gap-3 px-4 pt-3 pb-1 md:px-6 xl:justify-center">
          <p id={`${name}-label`} className="text-label text-content-tertiary">
            Printing <span className="tabular-nums">{at + 1}</span> of {printings.length}
            {more && "+"}
          </p>
          {!listBeside && <Switch view={view} onChange={setView} />}
        </div>
        {/* The strip keeps its space under the list, so nothing below moves when you switch. */}
        <div className="relative">
          <div
            {...strip}
            role="radiogroup"
            aria-labelledby={`${name}-label`}
            inert={listed}
            style={stripStyle}
            className="relative flex snap-x snap-mandatory gap-(--gap) overflow-x-auto overflow-y-hidden overscroll-x-contain ps-[calc(50%-var(--slide)/2+var(--before,0)*(var(--slide)+var(--gap)))] pe-[calc(50%-var(--slide)/2+var(--after,0)*(var(--slide)+var(--gap)))] pt-[calc(var(--reach)+8px)] pb-3 [scrollbar-width:none] [--gap:2.75rem] [--grow:1.5] [--reach:calc(var(--slide)*88/63*(var(--grow)-1)/2)] [--slide:124px] inert:invisible md:[--gap:3.25rem] md:[--grow:1.45] md:[--slide:150px] lg:[--gap:3.75rem] lg:[--grow:1.6]"
          >
            {visibleSlides.map((one, offset) => (
              <Slide
                key={one.scryfallId}
                printing={one}
                name={name}
                selected={one.scryfallId === printing}
                position={windowed ? start + offset + 1 : undefined}
                total={windowed ? count : undefined}
                onSelect={onPrintingChange}
                isDrawn={isDrawn}
                onDrawn={onDrawn}
              />
            ))}
            {end === count && <More className="grid shrink-0 place-items-center" />}
          </div>
          {listed && <PrintingList className="absolute inset-0 bottom-3 px-2" />}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 px-4 pb-3 text-center">
          <Credit />
          <TurnOverButton />
        </div>
        <Bar step={step} first={at <= 0} last={at === printings.length - 1 && !more} />
        {children}
      </div>
    </>
  );
});
