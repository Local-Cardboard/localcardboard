"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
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
import { Choice, label, More, radioJump, Thumbnail, useListWindow } from "./printings";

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

/** Every printing in one row, for wide windows. The arrows, arrow keys and tiles all choose one. */
export const PrintingTiles = memo(function PrintingTiles() {
  const { printings, printing, more, onMore, onPrintingChange } = useCardSelection();
  const name = useId();
  const row = useRef<HTMLDivElement>(null);
  const tiles = useRef<HTMLDivElement>(null);
  const [pitch, setPitch] = useState(PITCH);
  const started = useRef(false);
  const pendingFocus = useRef(false);
  const count = printings.length;
  const at = printings.findIndex((one) => one.scryfallId === printing);
  const visible = () => Math.max(1, Math.ceil((row.current?.clientWidth || 440) / pitch));
  const { windowed, start, end, show } = useListWindow(count, at, visible);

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
  }, [printing, pitch]);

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
    go(target);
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
          className="w-11"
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
          className="w-11"
        >
          <Icon name="forward" />
        </Button>
      )}
    </div>
  );
});
