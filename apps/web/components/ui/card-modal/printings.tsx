"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "../button";
import { shopCount } from "./card-info";
import { type ModalPrinting, useCardSelection } from "./context";
import { Icon } from "./icon";
import { plural } from "./listings";
import { image } from "./picture";

/** Rows no longer than this are drawn whole. */
const WINDOW_MIN = 32;
/** How many tiles to draw past the screen, and how few may be left there before drawing more. */
const OVERSCAN = 6;
const MARGIN = 3;

function around(index: number, count: number, visible: number) {
  const half = Math.ceil(visible / 2);
  return {
    start: Math.max(0, index - half - OVERSCAN),
    end: Math.min(count, index + half + OVERSCAN + 1),
  };
}

/** Without context or state hooks, as a long row draws many. */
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
      <Button variant="quiet" onClick={onMore}>
        Show more
      </Button>
    </div>
  );
}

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

/**
 * Which tiles of a long row to draw: those near the ones on screen, or near the chosen one after
 * it changes or the player `returns` to it. `visible` says how many fit on screen.
 */
function useDrawnRange(count: number, at: number, returns: number, visible: () => number) {
  const windowed = count > WINDOW_MIN;
  // Counts the choices, as a player can come back to the same printing.
  const [choice, setChoice] = useState({ at, returns, number: 0 });
  if (at !== choice.at || returns !== choice.returns)
    setChoice({ at, returns, number: choice.number + 1 });
  // Remembers the choice and length it was made for. React can replay a scroll's update after a
  // later choice, and an old range on its own would then drop the chosen printing and its focus.
  const [range, setRange] = useState(() => ({
    ...around(Math.max(0, at), count, visible()),
    choice: 0,
    count,
  }));

  let start = 0;
  let end = count;
  if (windowed) {
    const grew = count > range.count && range.end >= range.count;
    end = Math.min(count, range.end + (grew ? OVERSCAN : 0));
    start = Math.min(range.start, Math.max(0, count - 1));
    if (choice.number !== range.choice && at >= 0) {
      const nearStart = at < start + MARGIN && start > 0;
      const nearEnd = at > end - 1 - MARGIN && end < count;
      if (at < start || at >= end || nearStart || nearEnd) {
        ({ start, end } = around(at, count, visible()));
      }
    }
    end = Math.max(end, start + 1);
  }

  /** Follows a scroll. Takes how many printings are before the screen. */
  const show = (before: number) => {
    const fit = visible();
    const first = Math.floor(before);
    const last = Math.min(count - 1, first + fit);
    const nearStart = first < start + MARGIN && start > 0;
    const nearEnd = last > end - 1 - MARGIN && end < count;
    if (!nearStart && !nearEnd) return;
    setRange({
      start: Math.max(0, first - OVERSCAN),
      end: Math.min(count, first + fit + OVERSCAN),
      choice: choice.number,
      count,
    });
  };
  return { windowed, start, end, show };
}

/** From one tile's left edge to the next, in a list long enough that every tile is as wide. */
const PITCH = 172;

const Tile = memo(function Tile({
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
  /** Set in a long list, where only the tiles near the ones on screen are drawn. */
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
      className={`relative flex shrink-0 cursor-pointer touch-manipulation items-center gap-2.5 rounded-control p-2 pe-3 -outline-offset-2 outline-border-strong hover:bg-surface-raised-hover has-focus-visible:outline-2 ${selected ? "bg-surface-sunken" : ""} ${position ? "w-42" : ""}`}
    >
      <span
        className={`w-8 shrink-0 rounded-card-image outline-offset-1 outline-border-strong ${selected ? "outline-2" : ""}`}
      >
        <Thumbnail src={printing.thumbnail} />
      </span>
      <span className="min-w-0 text-label whitespace-nowrap">
        <span className="block truncate">{label(printing)}</span>
        <span className="block text-content-tertiary">{shopCount(printing.shopCount)}</span>
      </span>
    </Choice>
  );
});

/**
 * Every printing in one row. The tiles, arrow keys and arrows all choose one. Phones have no room
 * for the arrows, and the row scrolls by touch there.
 */
export const Printings = memo(function Printings() {
  const { printings, printing, more, onMore, onPrintingChange } = useCardSelection();
  const name = useId();
  const row = useRef<HTMLDivElement>(null);
  const tiles = useRef<HTMLDivElement>(null);
  const [pitch, setPitch] = useState(PITCH);
  const started = useRef(false);
  const pendingFocus = useRef(false);
  /** Presses of Home or End for the printing already chosen, which can be off screen. */
  const [returns, setReturns] = useState(0);
  const count = printings.length;
  const at = printings.findIndex((one) => one.scryfallId === printing);
  const visible = () => Math.max(1, Math.ceil((row.current?.clientWidth || 440) / pitch));
  const { windowed, start, end, show } = useDrawnRange(count, at, returns, visible);

  // Brings the chosen printing to the middle, wherever it was chosen.
  useLayoutEffect(() => {
    const [first, second] = tiles.current?.children ?? [];
    if (windowed && first instanceof HTMLElement && second instanceof HTMLElement) {
      const measured = second.offsetLeft - first.offsetLeft;
      if (measured > 0 && Math.abs(measured - pitch) > 1) {
        setPitch(measured);
        return;
      }
    }
    const box = row.current;
    const input = box?.querySelector<HTMLInputElement>('input[type="radio"]:checked');
    const tile = input?.closest("label");
    if (!box || !input || !tile) return;
    const left = tile.offsetLeft - (box.clientWidth - tile.offsetWidth) / 2;
    // Scrolling past many tiles would draw and drop each of them on the way, and quick presses
    // would leave the row behind.
    const far = Math.abs(left - box.scrollLeft) > 3 * pitch;
    if (pendingFocus.current) {
      pendingFocus.current = false;
      input.focus({ preventScroll: true });
    }
    const still =
      !started.current ||
      far ||
      // Arrow keys repeat quickly.
      document.activeElement?.matches("input[type=radio]:focus-visible") ||
      matchMedia("(prefers-reduced-motion: reduce)").matches;
    started.current = true;
    box.scrollTo({ left, behavior: still ? "instant" : "smooth" });
  }, [printing, pitch, returns]);

  const go = (index: number) => {
    if (more && index >= count - 1) onMore?.();
    const next = printings[index];
    if (next) onPrintingChange(next.scryfallId);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = radioJump(event, at, count, windowed);
    if (target === undefined) return;
    event.preventDefault();
    pendingFocus.current = true;
    if (target === at) setReturns(returns + 1);
    else go(target);
  };

  const spacers = windowed
    ? ({
        "--before": `${start * pitch}px`,
        "--after": `${(count - end) * pitch}px`,
      } as CSSProperties)
    : undefined;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {/* One printing leaves nowhere to go. */}
      {(count > 1 || more) && (
        <Button
          variant="quiet"
          aria-label="Previous printing"
          disabled={at <= 0}
          onClick={() => go(at - 1)}
          className="w-11 max-md:hidden"
        >
          <Icon name="back" />
        </Button>
      )}
      <div
        ref={row}
        role="radiogroup"
        aria-label={`${plural(count, "printing")}${more ? " so far" : ""}`}
        onKeyDown={onKeyDown}
        onScroll={
          windowed ? ({ currentTarget }) => show(currentTarget.scrollLeft / pitch) : undefined
        }
        // Nothing here scrolls up and down, so a mouse wheel can move along the row.
        onWheel={({ currentTarget, deltaX, deltaY }) => {
          if (Math.abs(deltaY) > Math.abs(deltaX)) currentTarget.scrollLeft += deltaY;
        }}
        className="relative flex min-w-0 gap-1 overflow-x-auto overscroll-contain [scrollbar-width:none]"
      >
        <div
          ref={tiles}
          style={spacers}
          className={`flex shrink-0 gap-1 ${windowed ? "ps-(--before) pe-(--after)" : ""}`}
        >
          {(windowed ? printings.slice(start, end) : printings).map((one, offset) => (
            <Tile
              key={one.scryfallId}
              printing={one}
              name={name}
              selected={one.scryfallId === printing}
              position={windowed ? start + offset + 1 : undefined}
              total={windowed ? count : undefined}
              onSelect={onPrintingChange}
            />
          ))}
        </div>
        {end === count && <More className="grid shrink-0 place-items-center" />}
      </div>
      {(count > 1 || more) && (
        <Button
          variant="quiet"
          aria-label="Next printing"
          disabled={at === count - 1 && !more}
          onClick={() => go(at + 1)}
          className="w-11 max-md:hidden"
        >
          <Icon name="forward" />
        </Button>
      )}
    </div>
  );
});
