"use client";

import { Select } from "@base-ui/react/select";
import type { BaseUIEvent } from "@base-ui/react/types";
import { type KeyboardEvent, memo, useEffect, useMemo, useState } from "react";
import { Button } from "../button";
import { type ModalPrinting, useCardSelection } from "./context";
import { Caret } from "./icon";
import {
  byStock,
  everyWord,
  facts,
  searchText,
  setName,
  shopCount,
  spoken,
  when,
  years,
} from "./printing-list";

/** A list this short needs no search. */
const SHORT = 8;

type Matches = (text: string, query: string) => boolean;

function Picture({ of, className }: { of: ModalPrinting; className: string }) {
  return (
    <span className={`aspect-63/88 shrink-0 rounded-card-image bg-surface-sunken ${className}`}>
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

/** The selected printing, in the control. */
const Chosen = ({ printing }: { printing: ModalPrinting }) => (
  <>
    <Picture of={printing} className="block w-9" />
    <span className="min-w-0 grow text-start">
      <span className="line-clamp-2 font-semibold max-md:text-label md:line-clamp-1">
        {setName(printing)}
      </span>
      <span className="flex items-center gap-1.5 text-label text-content-tertiary">
        <SetSymbol of={printing} />
        <span className="truncate">{facts(printing)}</span>
      </span>
    </span>
  </>
);

type ChoiceProps = { printing: ModalPrinting; selected: boolean };

/** The only printing here from its set. Phones have no preview, so they get its facts here. */
const Line = memo(function Line({ printing, selected }: ChoiceProps) {
  return (
    <Select.Item
      value={printing.scryfallId}
      label={searchText(printing)}
      aria-label={spoken(printing)}
      className="flex min-h-9 cursor-pointer touch-manipulation items-center gap-3 rounded-inner px-2 py-1 outline-none select-none data-highlighted:bg-surface-raised-hover max-md:min-h-14"
    >
      <Picture of={printing} className="block w-9 md:hidden" />
      <span className="min-w-0 grow">
        <span className={`block text-pretty ${selected ? "font-semibold" : ""}`}>
          {setName(printing)}
        </span>
        <span className="block text-label text-content-tertiary md:hidden">{facts(printing)}</span>
      </span>
    </Select.Item>
  );
});

/** One of several printings from the same set, which only their pictures tell apart. */
const Tile = memo(function Tile({ printing, selected }: ChoiceProps) {
  return (
    <Select.Item
      value={printing.scryfallId}
      label={searchText(printing)}
      aria-label={spoken(printing)}
      className={`cursor-pointer touch-manipulation rounded-inner p-1 -outline-offset-2 select-none data-highlighted:bg-surface-raised-hover data-highlighted:outline-2 data-highlighted:outline-content-tertiary ${selected ? "outline-2 outline-border-strong" : ""}`}
    >
      <Picture of={printing} className="block w-9 max-md:w-11" />
    </Select.Item>
  );
});

/** Every printing that fits the search. Its own component, so moving the highlight redraws none. */
const Choices = memo(function Choices({ query, matches }: { query: string; matches: Matches }) {
  const { printings, printing } = useCardSelection();
  const sections = useMemo(() => byStock(printings), [printings]);
  return sections.map(({ title, sets }) => {
    const found = sets.flatMap(({ name, items }) => {
      const fits = items.filter((one) => matches(searchText(one), query));
      return fits.length > 0 ? [{ name, fits, several: items.length > 1 }] : [];
    });
    if (found.length === 0) return null;
    return (
      <Select.Group key={title}>
        <Select.GroupLabel className="sticky top-0 z-1 bg-surface-raised px-2 pt-3 pb-1.5 text-label text-content-tertiary">
          {title}
        </Select.GroupLabel>
        {found.map(({ name, fits, several }) =>
          several ? (
            <div key={name} role="group" aria-label={name} className="py-1">
              <p className="flex items-baseline justify-between gap-3 px-2 py-1">
                <span className="text-pretty">{name}</span>
                <span className="shrink-0 text-label text-content-tertiary tabular-nums">
                  <span className="md:hidden">{years(fits)} · </span>
                  {fits.length}
                </span>
              </p>
              <div className="flex flex-wrap px-1">
                {fits.map((one) => (
                  <Tile
                    key={one.scryfallId}
                    printing={one}
                    selected={one.scryfallId === printing}
                  />
                ))}
              </div>
            </div>
          ) : (
            fits.map((one) => (
              <Line key={one.scryfallId} printing={one} selected={one.scryfallId === printing} />
            ))
          ),
        )}
      </Select.Group>
    );
  });
});

/** The highlighted printing, large enough to recognize. Screen readers hear it from the list. */
const Preview = ({ printing }: { printing: ModalPrinting }) => (
  <div
    aria-hidden="true"
    className="w-50 shrink-0 content-start gap-3 border-s border-border p-4 max-md:hidden md:grid"
  >
    <Picture key={printing.scryfallId} of={printing} className="block w-full" />
    <div className="grid justify-items-start gap-1">
      <p className="font-semibold text-pretty">{setName(printing)}</p>
      <p className="flex items-center gap-1.5 text-label text-content-tertiary">
        <SetSymbol of={printing} />
        {when(printing)}
      </p>
      <p
        className={`mt-1 text-label tabular-nums ${printing.shopCount > 0 ? "rounded-inner bg-surface-shops px-2 py-0.5 text-content-on-shops" : "text-content-tertiary"}`}
      >
        {shopCount(printing.shopCount)}
      </p>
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
  "flex max-h-[min(560px,var(--available-height))] w-[calc(100vw-50px)] origin-(--transform-origin) flex-col overflow-hidden rounded-control border border-border bg-surface-raised text-content-primary shadow-menu outline-none transition-[opacity,scale] duration-feedback ease-feedback data-ending-style:opacity-0 data-starting-style:opacity-0 motion-safe:data-ending-style:scale-97 motion-safe:data-starting-style:scale-97 md:w-(--anchor-width)";

/** The selected printing, and the list of every other one. */
function Switcher({ selected }: { selected: ModalPrinting }) {
  const { printings, more, moreFailed, onMore, onPrintingChange } = useCardSelection();
  const { contains } = Select.useFilter();
  const matches = useMemo(() => everyWord(contains), [contains]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string>();
  // Set once the player reaches for the control, and then the rest of a long list loads.
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (wanted && more && !moreFailed) onMore?.();
    // A page can bring only printings already listed. That still makes a new list, so the pages
    // after it load too.
  }, [wanted, more, moreFailed, printings, onMore]);

  const searchable = more || printings.length > SHORT;
  const count = `${printings.length}${more ? "+" : ""} printings`;
  const empty = !printings.some((one) => matches(searchText(one), query));
  const shown = printings.find(({ scryfallId }) => scryfallId === highlighted) ?? selected;

  /** Without this, each letter typed on the control would switch to a printing starting with it. */
  const search = (event: BaseUIEvent<KeyboardEvent>) => {
    const { key, ctrlKey, metaKey, altKey } = event;
    if (!searchable || key.length !== 1 || ctrlKey || metaKey || altKey) return;
    // Space opens the list, unless it comes after a word typed before the search had focus.
    if (key === " " && !query) return;
    event.preventBaseUIHandler();
    event.preventDefault();
    setOpen(true);
    setQuery((typed) => typed + key);
  };

  const select = (
    <Select.Root
      value={selected.scryfallId}
      onValueChange={(id) => id && onPrintingChange(id)}
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setHighlighted(undefined);
        // Try again is out of the keyboard's reach, so opening the list tries too.
        if (next && moreFailed) onMore?.();
      }}
      onItemHighlighted={(id) => id && setHighlighted(id)}
    >
      <Select.Trigger
        aria-label={`Printing: ${spoken(selected)}. ${count}`}
        onKeyDown={search}
        onPointerEnter={() => setWanted(true)}
        onFocus={() => setWanted(true)}
        className="flex min-w-0 grow cursor-pointer touch-manipulation items-center gap-3 rounded-control border border-border-strong py-1 ps-1.5 pe-2 transition-colors duration-feedback ease-feedback select-none hover:bg-surface-raised-hover data-popup-open:bg-surface-raised-hover"
      >
        <Chosen printing={selected} />
        <span className="shrink-0 text-label text-content-tertiary tabular-nums max-md:hidden">
          {count}
        </span>
        <Caret />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner sideOffset={4} align="start" alignItemWithTrigger={false}>
          {/* As tall for every search, so it doesn't jump while the player types. */}
          <Select.Popup
            className={`${popup} ${searchable ? "md:h-[min(500px,var(--available-height))]" : ""}`}
          >
            {searchable && (
              <Select.Input
                aria-label="Find a printing"
                placeholder="Find by set, year or language"
                autoComplete="off"
                spellCheck={false}
                className="h-12 w-full shrink-0 border-b border-border bg-surface-raised px-4 outline-none placeholder:text-content-tertiary"
              />
            )}
            <div className={`min-h-0 grow ${empty ? "hidden" : "flex"}`}>
              <Select.List className="relative min-w-0 grow scroll-pt-10 overflow-y-auto overscroll-contain px-2 pb-2 outline-none">
                <Choices query={query} matches={matches} />
              </Select.List>
              <Preview printing={shown} />
            </div>
            <Notes empty={empty} />
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
  if (!searchable) return select;
  return (
    <Select.FilterProvider filter={matches} autoHighlight value={query} onValueChange={setQuery}>
      {select}
    </Select.FilterProvider>
  );
}

/** Beside Close. A card with one printing shows it without a list. */
export const Printings = memo(function Printings() {
  const { printings, selected, more } = useCardSelection();
  if (!selected) return null;
  if (printings.length > 1 || more) return <Switcher selected={selected} />;
  return (
    <div className="flex min-w-0 grow items-center gap-3">
      <Chosen printing={selected} />
    </div>
  );
});
