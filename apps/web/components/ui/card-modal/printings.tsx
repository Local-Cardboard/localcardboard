"use client";

import { Popover } from "@base-ui/react/popover";
import {
  type KeyboardEvent,
  memo,
  type PointerEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "../button";
import { type ModalPrinting, useCardSelection } from "./context";
import { Caret, Icon } from "./icon";
import { label } from "./listings";
import {
  arrange,
  byStock,
  search,
  setName,
  shopCount,
  spoken,
  stepTo,
  when,
} from "./printing-list";

/** A list this short needs no search. */
const SHORT = 8;

function Picture({ of, className }: { of: ModalPrinting; className: string }) {
  return (
    <span
      className={`block aspect-63/88 shrink-0 rounded-card-image bg-surface-sunken ${className}`}
    >
      {of.thumbnail && (
        <img
          src={of.thumbnail}
          alt=""
          draggable={false}
          loading="lazy"
          className="size-full rounded-card-image object-contain"
        />
      )}
    </span>
  );
}

const SetSymbol = ({ of }: { of: ModalPrinting }) =>
  of.setSymbol && (
    <img src={of.setSymbol} alt="" className="set-symbol size-4 shrink-0 object-contain" />
  );

type TileProps = {
  printing: ModalPrinting;
  id: string;
  highlighted: boolean;
  selected: boolean;
  onHighlight: (printing: string) => void;
  onPress: (printing: string) => void;
  onReach: (event: PointerEvent) => void;
};

/** Memoized, so moving the highlight redraws two tiles and not hundreds. */
const Tile = memo(function Tile(props: TileProps) {
  const { printing, id, highlighted, selected, onHighlight, onPress, onReach } = props;
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-label={spoken(printing)}
      tabIndex={-1}
      // The search keeps the focus, so the player can go on typing.
      onMouseDown={(event) => event.preventDefault()}
      // Not on enter: the list also moves under a resting pointer while the arrow keys scroll it.
      onPointerMove={(event: PointerEvent) => {
        if (event.pointerType !== "touch" && !highlighted) onHighlight(printing.scryfallId);
      }}
      onPointerDown={onReach}
      onClick={() => onPress(printing.scryfallId)}
      className={`cursor-pointer touch-manipulation scroll-mt-12 scroll-mb-2 relative rounded-inner p-1 -outline-offset-2 outline-border-strong select-none ${highlighted ? "outline-2" : ""}`}
    >
      <Picture of={printing} className="w-full" />
      {selected && (
        // Its light edge sets it apart from a card's black border.
        <span className="absolute end-2 bottom-2 grid size-7 place-content-center rounded-full border-2 border-surface-raised bg-surface-inverse text-content-inverse">
          <Icon name="done" />
        </span>
      )}
    </div>
  );
});

/** Names the highlighted printing, because the pictures have no captions. */
const Caption = ({ of, onChoose }: { of: ModalPrinting; onChoose: () => void }) => (
  <div className="flex min-h-21 shrink-0 items-center gap-3 border-t border-border px-4 py-2 md:min-h-17">
    {/* Screen readers hear it from the list. */}
    <div aria-hidden="true" className="min-w-0 grow">
      <p className="line-clamp-2 font-semibold">{setName(of)}</p>
      <p className="flex items-center gap-1.5 text-label text-content-tertiary tabular-nums">
        <SetSymbol of={of} />
        {when(of)}
        <span className="pointer-fine:hidden">· {shopCount(of.shopCount)}</span>
      </p>
    </div>
    <p
      aria-hidden="true"
      className={`shrink-0 text-label tabular-nums not-pointer-fine:hidden ${of.shopCount > 0 ? "rounded-inner bg-surface-shops px-2 py-0.5 text-content-on-shops" : "text-content-tertiary"}`}
    >
      {shopCount(of.shopCount)}
    </p>
    <div className="shrink-0 pointer-fine:hidden">
      <Button variant="secondary" onClick={onChoose}>
        Choose
      </Button>
    </div>
  </div>
);

/** Says why the list is empty, or that some of it is missing. */
function Notes({ empty }: { empty: boolean }) {
  const { more, moreFailed, onMore } = useCardSelection();
  return (
    <div role="status" className="shrink-0 empty:hidden">
      {empty && !moreFailed && (
        <p className="p-4 text-content-secondary">
          {more ? "Still loading printings…" : "No printing matches. Try a set name or a year."}
        </p>
      )}
      {moreFailed && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 border-t border-border px-4 py-2">
          <p>{empty ? "No match so far. " : ""}Some printings didn’t load.</p>
          <Button variant="quiet" onClick={onMore} className="-me-3">
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

const popup =
  "flex max-h-(--available-height) w-[calc(100vw-50px)] origin-(--transform-origin) flex-col overflow-hidden rounded-control border border-border bg-surface-raised text-content-primary shadow-menu outline-none transition-[opacity,scale] duration-feedback ease-feedback data-ending-style:opacity-0 data-starting-style:opacity-0 motion-safe:data-ending-style:scale-97 motion-safe:data-starting-style:scale-97 md:w-(--anchor-width)";

/** Every printing's picture, those in shops first. */
function Choices({
  query,
  onQuery,
  searchable,
  count,
  onChoose,
}: {
  query: string;
  onQuery: (next: string) => void;
  searchable: boolean;
  count: string;
  onChoose: (printing: string) => void;
}) {
  const { printings, printing } = useCardSelection();
  const [marked, setMarked] = useState<string>();
  // Left and right belong to the search text until up or down moves into the pictures.
  const [stepped, setStepped] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const finger = useRef(false);
  const listId = useId();
  const [order, setOrder] = useState(() => ({ of: printings, items: arrange([], printings) }));
  if (order.of !== printings) {
    setOrder({ of: printings, items: arrange(order.items, printings) });
  }
  const sections = useMemo(() => byStock(search(order.items, query)), [order, query]);
  const shown = useMemo(() => sections.flatMap(({ items }) => items), [sections]);

  const find = (id: string | undefined) => shown.findIndex(({ scryfallId }) => scryfallId === id);
  const at = [find(marked), query.trim() ? -1 : find(printing), 0].find((one) => one >= 0)!;
  const highlighted = shown[at];
  const highlightedId = highlighted?.scryfallId;
  const optionId = (id: string) => `${listId}-${id}`;
  // A ref, so moving the highlight doesn't give every tile a new handler.
  const latest = useRef(highlightedId);
  useLayoutEffect(() => {
    latest.current = highlightedId;
  }, [highlightedId]);

  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "center" });
  }, []);

  // Printings in shops that load late push the rest down. Scroll by as much if the player is there.
  const rest = useRef({ query, top: 0 });
  const restTop = () => list.current?.querySelector<HTMLElement>("[data-rest]")?.offsetTop ?? 0;
  useEffect(() => {
    // The list opens before it has its width, and turning a phone changes it too.
    const resized = new ResizeObserver(() => {
      rest.current.top = restTop();
    });
    resized.observe(list.current!);
    return () => resized.disconnect();
  }, []);
  useLayoutEffect(() => {
    const box = list.current;
    if (!box) return;
    const last = rest.current;
    const top = restTop();
    rest.current = { query, top };
    if (last.query !== query || last.top === 0 || top <= last.top) return;
    const seen = last.top < box.scrollTop + box.clientHeight;
    const there = box.scrollTop >= last.top || highlighted?.shopCount === 0;
    if (seen && there) box.scrollTop += top - last.top;
    // Only a new list moves it, not the highlight.
  }, [sections, query]);

  const type = (next: string) => {
    onQuery(next);
    setMarked(undefined);
    setStepped(false);
    list.current?.scrollTo({ top: 0 });
  };
  // Safari's click doesn't say what made it, so remember the press before it.
  const reach = useCallback((event: PointerEvent) => {
    finger.current = event.pointerType === "touch";
  }, []);
  const press = useCallback(
    (id: string) => {
      const touch = finger.current;
      finger.current = false;
      // A finger can't point at a picture first, so its first tap only names the printing.
      if (touch && id !== latest.current) setMarked(id);
      else onChoose(id);
    },
    [onChoose],
  );
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { key, nativeEvent, target } = event;
    if (!highlighted || nativeEvent.isComposing || (target as Element).tagName === "BUTTON") return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (key === "Enter") {
      event.preventDefault();
      onChoose(highlighted.scryfallId);
      return;
    }
    const sideways = key === "ArrowLeft" || key === "ArrowRight";
    if (!sideways && key !== "ArrowUp" && key !== "ArrowDown") return;
    if (sideways && query && !stepped) return;
    event.preventDefault();
    setStepped(true);
    const options = [...(list.current?.querySelectorAll('[role="option"]') ?? [])];
    const next = stepTo(
      options.map((one) => one.getBoundingClientRect()),
      at,
      key,
    );
    setMarked(shown[next]?.scryfallId);
    options[next]?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="contents" onKeyDown={onKeyDown}>
      {searchable && (
        <div className="relative shrink-0 border-b border-border">
          <span className="pointer-events-none absolute inset-y-0 start-4 flex items-center text-content-tertiary">
            <Icon name="search" />
          </span>
          <input
            role="combobox"
            aria-label="Find a printing"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={highlighted && optionId(highlighted.scryfallId)}
            value={query}
            onChange={(event) => type(event.target.value)}
            placeholder={`Search ${count} printings`}
            autoComplete="off"
            spellCheck={false}
            className="h-12 w-full bg-surface-raised ps-10 pe-4 outline-none placeholder:text-content-tertiary"
          />
        </div>
      )}
      <div
        ref={list}
        id={listId}
        role="listbox"
        aria-label="Printings"
        // Without a search, the list takes the focus and the arrow keys.
        tabIndex={searchable ? -1 : 0}
        aria-activedescendant={
          searchable || !highlighted ? undefined : optionId(highlighted.scryfallId)
        }
        className={`relative min-h-0 grow overflow-y-auto overscroll-contain px-3 pb-2 [overflow-anchor:none] outline-none ${highlighted ? "" : "hidden"}`}
      >
        {sections.map(({ title, items }) => (
          <div
            key={title}
            role="group"
            aria-label={title}
            data-rest={items[0]?.shopCount === 0 || undefined}
            className="not-first:mt-4"
          >
            <p className="sticky top-0 z-1 flex items-baseline gap-2 bg-surface-raised px-1 pt-3 pb-2">
              <span className="font-semibold">{title}</span>
              <span className="text-label text-content-tertiary tabular-nums">{items.length}</span>
            </p>
            <div className="grid grid-cols-3 md:grid-cols-5">
              {items.map((one) => (
                <Tile
                  key={one.scryfallId}
                  printing={one}
                  id={optionId(one.scryfallId)}
                  highlighted={one === highlighted}
                  selected={one.scryfallId === printing}
                  onHighlight={setMarked}
                  onPress={press}
                  onReach={reach}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
      {highlighted && (
        <Caption of={highlighted} onChoose={() => onChoose(highlighted.scryfallId)} />
      )}
      <Notes empty={!highlighted} />
    </div>
  );
}

/** The selected printing's set and number. Its card image is already beside or below this. */
const Selected = ({ of }: { of: ModalPrinting }) => (
  <>
    <SetSymbol of={of} />
    <span className="flex min-w-0 grow flex-wrap items-baseline gap-x-2">
      <span className="font-semibold">{setName(of)}</span>
      <span className="text-label text-content-secondary">
        {of.setCode.toUpperCase()} {of.collectorNumber}
        {of.language !== "en" && `, ${label("language", of.language)}`}
      </span>
    </span>
  </>
);

/** The selected printing, and the list of every other one. */
function Switcher({ selected }: { selected: ModalPrinting }) {
  const { printings, more, moreFailed, onMore, onPrintingChange } = useCardSelection();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Set once the player reaches for the control, and then the rest of a long list loads.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (wanted && more && !moreFailed) onMore?.();
    // A page can bring only printings already listed. That still makes a new list, so the pages
    // after it load too.
  }, [wanted, more, moreFailed, printings, onMore]);

  const searchable = more || printings.length > SHORT;
  const count = `${printings.length}${more ? "+" : ""}`;

  const change = (next: boolean) => {
    setOpen(next);
    if (next && moreFailed) onMore?.();
  };
  const choose = useCallback(
    (id: string) => {
      onPrintingChange(id);
      setOpen(false);
    },
    [onPrintingChange],
  );
  /** Typing on the control searches, also until the search has the focus. */
  const type = (event: KeyboardEvent) => {
    const { key, ctrlKey, metaKey, altKey } = event;
    if (!searchable || key.length !== 1 || ctrlKey || metaKey || altKey) return;
    // Space opens the list, unless it comes after a word.
    if (key === " " && !query) return;
    event.preventDefault();
    if (!open) change(true);
    setQuery((typed) => typed + key);
  };

  return (
    <Popover.Root
      // Otherwise a press outside the list closes the card too.
      modal
      open={open}
      onOpenChange={change}
      // Not sooner, or every printing would flash back while the list fades.
      onOpenChangeComplete={(next) => !next && setQuery("")}
    >
      <Popover.Trigger
        aria-label={`Printing: ${spoken(selected)}. ${count} printings`}
        onKeyDown={type}
        onPointerEnter={() => setWanted(true)}
        onFocus={() => setWanted(true)}
        className="-mx-3 flex min-h-11 w-[calc(100%+24px)] cursor-pointer touch-manipulation items-center gap-2 rounded-control px-3 py-1 text-start transition-colors duration-feedback ease-feedback select-none hover:bg-surface-raised-hover data-popup-open:bg-surface-raised-hover"
      >
        <Selected of={selected} />
        <span className="shrink-0 tabular-nums">{count} printings</span>
        <Caret />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="start">
          {/* As tall for every search, so it doesn't jump while the player types. */}
          <Popover.Popup
            aria-label="Printings"
            className={`${popup} ${searchable ? "md:h-[min(580px,var(--available-height))]" : ""}`}
          >
            <Choices
              query={query}
              onQuery={setQuery}
              searchable={searchable}
              count={count}
              onChoose={choose}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Under the card's name. A card with one printing shows it without a list. */
export const Printings = memo(function Printings() {
  const { printings, selected, more, current, status } = useCardSelection();
  if (!selected) return null;
  return (
    <>
      {printings.length > 1 || more ? (
        <Switcher selected={selected} />
      ) : (
        <div className="flex min-h-11 items-center gap-2">
          <Selected of={selected} />
        </div>
      )}
      {/* Tells screen readers when another printing is there. */}
      <p className="sr-only" aria-live="polite">
        {current && `${setName(selected)}, ${current.printing.finishes.join(", ")}`}
        {!current && status === "failed" && "Printing details unavailable"}
      </p>
    </>
  );
});
