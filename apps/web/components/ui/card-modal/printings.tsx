"use client";

import {
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../button";
import { Credit, SetLine, shopCount } from "./card-info";
import { type ModalPrinting, useCardFace, useCardSelection, useCardShops } from "./context";
import { label as nameOf, plural } from "./listings";

const image = "col-start-1 row-start-1 aspect-63/88 w-full rounded-card-image object-contain";
const flip =
  "transform-3d transition-transform duration-[400ms] ease-modal motion-reduce:transition-none";

export function useMedia(query: string) {
  return useSyncExternalStore(
    (changed) => {
      const media = matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

/** Lightweight thumbnail for non-selected slides and printing rows; uses no hooks or context. */
function Thumbnail({ src }: { src: string | null }) {
  return (
    <span className="grid w-full rounded-card-image bg-surface-sunken">
      <span className="col-start-1 row-start-1 grid">
        {src ? (
          <img
            src={src}
            alt=""
            draggable={false}
            loading="lazy"
            className={`${image} backface-hidden`}
          />
        ) : (
          <span
            className={`${image} backface-hidden grid place-content-center text-center text-label text-content-tertiary`}
          />
        )}
      </span>
    </span>
  );
}

/** The large picture sits over the small one, which is there first. Mounted only for the selected slide. */
function SelectedPicture({ printing }: { printing: ModalPrinting }) {
  const { current, picture, onPictureDrawn } = useCardSelection();
  const { side } = useCardFace();
  const [state, setState] = useState<"loading" | "drawn" | "failed">("loading");
  const [front, back] = current ? current.printing.images : [];
  const small = front?.urls.thumb ?? printing.thumbnail;
  // If the large one fails, the browser draws a broken picture and the card's name in its place.
  // These then go over it, but not over the back once the card is turned.
  const under = `${image} backface-hidden ${front && side === 0 && state === "failed" ? "z-1" : ""}`;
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
            onLoad={({ currentTarget }) => {
              void currentTarget.decode().then(
                () => {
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
        {back && (
          <img
            src={back.urls.display}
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
  onSelect,
  className,
  children,
}: {
  printing: ModalPrinting;
  name: string;
  selected: boolean;
  onSelect: (id: string) => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <label className={className}>
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={selected}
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
      <Button variant="secondary" onClick={onMore}>
        Show more
      </Button>
    </div>
  );
}

const Slide = memo(function Slide({
  printing,
  name,
  selected,
  onSelect,
}: {
  printing: ModalPrinting;
  name: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <Choice
      printing={printing}
      name={name}
      selected={selected}
      onSelect={onSelect}
      className="group/slide relative shrink-0 basis-(--slide) cursor-pointer touch-manipulation snap-center text-center has-checked:cursor-default"
    >
      <span className="block rounded-card-image outline-offset-2 outline-border-strong duration-modal ease-modal group-has-checked/slide:scale-(--grow) group-has-focus-visible/slide:outline-2 motion-safe:transition-transform">
        {selected ? (
          <SelectedPicture printing={printing} />
        ) : (
          <Thumbnail src={printing.thumbnail} />
        )}
      </span>
      {/* The chosen card grows over its own note. The bar below says the same. */}
      <span className="block min-h-[calc(var(--reach)+4px)] pt-2 text-label group-has-checked/slide:invisible">
        {label(printing)}
        <span className="block text-content-tertiary">{shopCount(printing.shopCount)}</span>
      </span>
    </Choice>
  );
});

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
  /** True while the strip is on its way to a card chosen by a button, tap or key. */
  const driven = useRef(false);
  const at = printings.findIndex((one) => one.scryfallId === printing);
  /** The last card asked for, so quick presses add up. */
  const asked = useRef(at);

  /** How far to scroll to put a card in the middle. */
  const middle = (box: HTMLElement, index: number) => {
    const slide = box.children[index];
    return slide instanceof HTMLElement
      ? slide.offsetLeft + slide.offsetWidth / 2 - box.clientWidth / 2
      : 0;
  };

  // Bring the chosen card to the middle, unless a swipe already put it there.
  useLayoutEffect(() => {
    asked.current = at;
    const box = strip.current;
    if (!box || at < 0) return;
    if (swiped.current) {
      swiped.current = false;
      return;
    }
    const still =
      !started.current ||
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
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const box = strip.current;
      if (!box) return;
      const nearest = nearestSlide(box, printings.length);
      if (nearest === at) driven.current = false;
      const next = printings[nearest];
      if (!next || nearest === at || driven.current) return;
      swiped.current = true;
      onPrintingChange(next.scryfallId);
    }, 120);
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
    strip: {
      ref: strip,
      onScroll,
      onPointerDown: takeOver,
      onTouchStart: takeOver,
      onWheel: takeOver,
    },
  };
}

const PrintingRow = memo(function PrintingRow({
  printing,
  name,
  selected,
  onSelect,
}: {
  printing: ModalPrinting;
  name: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <Choice
      printing={printing}
      name={name}
      selected={selected}
      onSelect={onSelect}
      className="relative grid cursor-pointer touch-manipulation scroll-my-2 grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3 rounded-control p-2 -outline-offset-2 outline-border-strong hover:bg-surface-raised-hover has-checked:bg-surface-sunken has-focus-visible:outline-2"
    >
      <span className="rounded-card-image outline-offset-1 outline-border-strong in-[:has(>:checked)]:outline-2">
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

/** Isolated so toggling shop filters or sort never re-renders the printing rows. */
function PrintingListHeader({ id, labelled }: { id: string; labelled?: boolean }) {
  const { printings, more } = useCardSelection();
  const { filtering } = useCardShops();
  return (
    <p id={id} className="px-2 pt-1 pb-2 text-label text-content-tertiary empty:hidden">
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
  const { printings, printing, onPrintingChange } = useCardSelection();
  const name = useId();
  const list = useRef<HTMLDivElement>(null);
  // Keeps the chosen printing visible when it's chosen from somewhere else.
  useLayoutEffect(() => {
    list.current
      ?.querySelector(":checked")
      ?.closest("label")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [printing]);
  return (
    <div
      ref={list}
      role="radiogroup"
      aria-labelledby={`${name}-label`}
      className={`overflow-y-auto overscroll-contain [scrollbar-width:thin] ${className}`}
    >
      <PrintingListHeader id={`${name}-label`} labelled={labelled} />
      {printings.map((one) => (
        <PrintingRow
          key={one.scryfallId}
          printing={one}
          name={name}
          selected={one.scryfallId === printing}
          onSelect={onPrintingChange}
        />
      ))}
      <More className="grid place-items-center p-2" />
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
  if (!hasBack) return null;
  return (
    <Button variant="secondary" onClick={turn}>
      Turn over
    </Button>
  );
}

/**
 * The cards to swipe through, with the list beside them on wide windows and behind a switch on
 * others. Its two parts sit straight in the modal's layout.
 */
export const Printings = memo(function Printings({ children }: { children: ReactNode }) {
  const { printings, printing, more, onPrintingChange } = useCardSelection();
  const { at, step, strip } = useStrip();
  const [view, setView] = useState<View>("Cards");
  const listBeside = useMedia("(min-width: 80rem)");
  const listed = !listBeside && view === "List";
  const name = useId();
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
            className="relative flex snap-x snap-mandatory gap-11 overflow-x-auto overflow-y-hidden overscroll-x-contain px-[calc(50%-var(--slide)/2)] pt-[calc(var(--reach)+8px)] pb-3 [scrollbar-width:none] [--grow:1.5] [--reach:calc(var(--slide)*88/63*(var(--grow)-1)/2)] [--slide:124px] inert:invisible md:gap-13 md:[--grow:1.45] md:[--slide:150px] lg:gap-15 lg:[--grow:1.6]"
          >
            {printings.map((one) => (
              <Slide
                key={one.scryfallId}
                printing={one}
                name={name}
                selected={one.scryfallId === printing}
                onSelect={onPrintingChange}
              />
            ))}
            <More className="grid shrink-0 place-items-center" />
          </div>
          {listed && <PrintingList className="absolute inset-0 bottom-3 px-2" />}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 px-4 pb-3 text-center">
          <Credit />
          <TurnOverButton />
        </div>
        <div className="sticky top-0 z-1 grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 border-y border-border bg-surface-raised px-4 py-3 md:px-6">
          <Button
            variant="secondary"
            aria-label="Previous printing"
            disabled={at <= 0}
            onClick={() => step(-1)}
          >
            <span aria-hidden="true">←</span>
          </Button>
          <SetLine />
          <Button
            variant="secondary"
            aria-label="Next printing"
            disabled={at === printings.length - 1 && !more}
            onClick={() => step(1)}
          >
            <span aria-hidden="true">→</span>
          </Button>
        </div>
        {children}
      </div>
    </>
  );
});
