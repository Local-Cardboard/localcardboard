"use client";

import {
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
import { type ModalPrinting, useCard } from "./context";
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

/** Loads a picture the player may want next. Stops when they go elsewhere, but WebKit still finishes it. */
function LoadAhead({ src }: { src: string }) {
  useEffect(() => {
    const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (connection?.saveData) return;
    const image = new Image();
    image.fetchPriority = "low";
    image.src = src;
    return () => {
      image.src = "";
    };
  }, [src]);
  return null;
}

/** The large picture sits over the small one, which is there first. */
function Picture({ printing, large }: { printing: ModalPrinting; large?: boolean }) {
  const { current, side, picture, nextPicture } = useCard();
  const [state, setState] = useState<"loading" | "drawn" | "failed">("loading");
  const [front, back] = large && current ? current.printing.images : [];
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
            {large && "No card image"}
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
                () => setState("drawn"),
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
      {front && state === "drawn" && nextPicture && <LoadAhead src={nextPicture} />}
    </span>
  );
}

/** One way to choose a printing. The arrow keys move between them. */
function Choice({
  printing: one,
  name,
  className,
  children,
}: {
  printing: ModalPrinting;
  name: string;
  className: string;
  children: ReactNode;
}) {
  const { printing, onPrintingChange } = useCard();
  return (
    <label className={className}>
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={one.scryfallId === printing}
        onChange={() => onPrintingChange(one.scryfallId)}
      />
      {children}
    </label>
  );
}

const label = (one: ModalPrinting) => `${one.setCode.toUpperCase()} #${one.collectorNumber}`;

/** Loads more printings as it comes into view. Pressing it works too, such as after a failure. */
function More({ className }: { className: string }) {
  const { more, onMore, printings } = useCard();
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

function Slide({ printing, name }: { printing: ModalPrinting; name: string }) {
  const { printing: selected } = useCard();
  return (
    <Choice
      printing={printing}
      name={name}
      className="group/slide relative shrink-0 basis-(--slide) cursor-pointer touch-manipulation snap-center text-center has-checked:cursor-default"
    >
      <span className="block rounded-card-image outline-offset-2 outline-border-strong duration-modal ease-modal group-has-checked/slide:scale-(--grow) group-has-focus-visible/slide:outline-2 motion-safe:transition-transform">
        <Picture printing={printing} large={printing.scryfallId === selected} />
      </span>
      {/* The chosen card grows over its own note. The bar below says the same. */}
      <span className="block min-h-[calc(var(--reach)+4px)] pt-2 text-label group-has-checked/slide:invisible">
        {label(printing)}
        <span className="block text-content-tertiary">{shopCount(printing.shopCount)}</span>
      </span>
    </Choice>
  );
}

/** The swiping strip: which card is chosen, and moving to one from anywhere. */
function useStrip() {
  const { printings, printing, onPrintingChange, more, onMore } = useCard();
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
      const away = printings.map((_, index) => Math.abs(middle(box, index) - box.scrollLeft));
      const nearest = away.indexOf(Math.min(...away));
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

function PrintingList({ className, labelled }: { className: string; labelled?: boolean }) {
  const { printings, printing, more, filtering } = useCard();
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
      <p
        id={`${name}-label`}
        className="px-2 pt-1 pb-2 text-label text-content-tertiary empty:hidden"
      >
        <span className={labelled ? "" : "sr-only"}>
          {plural(printings.length, "printing")}
          {more && " so far"}
          {filtering && ". "}
        </span>
        {filtering && "Shop counts here ignore your filters."}
      </p>
      {printings.map((one) => (
        <Choice
          key={one.scryfallId}
          printing={one}
          name={name}
          className="relative grid cursor-pointer touch-manipulation scroll-my-2 grid-cols-[44px_minmax(0,1fr)_auto] items-center gap-3 rounded-control p-2 -outline-offset-2 outline-border-strong hover:bg-surface-raised-hover has-checked:bg-surface-sunken has-focus-visible:outline-2"
        >
          <span className="rounded-card-image outline-offset-1 outline-border-strong in-[:has(>:checked)]:outline-2">
            <Picture printing={one} />
          </span>
          <span className="wrap-anywhere">
            {label(one)}
            <span className="block text-label text-content-tertiary">
              {one.releasedAt.slice(0, 4)}
              {one.language !== "en" && ` · ${nameOf("language", one.language)}`}
            </span>
          </span>
          <span className="text-end text-label text-content-tertiary tabular-nums">
            {shopCount(one.shopCount)}
          </span>
        </Choice>
      ))}
      <More className="grid place-items-center p-2" />
    </div>
  );
}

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

/**
 * The cards to swipe through, with the list beside them on wide windows and behind a switch on
 * others. Its two parts sit straight in the modal's layout.
 */
export function Printings({ children }: { children: ReactNode }) {
  const { printings, more, details, turn } = useCard();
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
              <Slide key={one.scryfallId} printing={one} name={name} />
            ))}
            <More className="grid shrink-0 place-items-center" />
          </div>
          {listed && <PrintingList className="absolute inset-0 bottom-3 px-2" />}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 px-4 pb-3 text-center">
          <Credit />
          {details.printing.images.length > 1 && (
            <Button variant="secondary" onClick={turn}>
              Turn over
            </Button>
          )}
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
}
