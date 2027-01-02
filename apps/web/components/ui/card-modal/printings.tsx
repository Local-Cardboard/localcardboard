"use client";

import { Popover } from "@base-ui/react/popover";
import {
  type CSSProperties,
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
import { type ModalPrinting, useCardPrintings, useCardSelection } from "./context";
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
/** Virtualize once the filtered list exceeds this many printings. */
const WINDOW_MIN = 24;
/** Extra rows rendered above and below the viewport to prevent blank gaps while scrolling. */
const OVERSCAN_ROWS = 2;
/** Minimum column width in rem, matching `[data-options]` CSS grid. */
const MIN_COLUMN_REM = 6;
/** Fallback geometry before layout measurement (and in non-layout test environments). */
const DEFAULT_COLUMNS = 5;
const DEFAULT_ROW_HEIGHT = 152;
const DEFAULT_HEADING_HEIGHT = 40;
const DEFAULT_VIEWPORT_HEIGHT = 480;

const SetSymbol = ({ of }: { of: ModalPrinting }) =>
  of.setSymbol && <img src={of.setSymbol} alt="" width={16} height={16} data-set-symbol="" />;

type TileProps = {
  printing: ModalPrinting;
  id: string;
  highlighted: boolean;
  selected: boolean;
  posInSet?: number;
  setSize?: number;
  onHighlight: (printing: string) => void;
  onPress: (printing: string) => void;
  onReach: (event: PointerEvent) => void;
};

/** Memoized, so moving the highlight redraws two tiles and not hundreds. */
const Tile = memo(function Tile(props: TileProps) {
  const { printing, id, highlighted, selected, posInSet, setSize, onHighlight, onPress, onReach } =
    props;
  return (
    <div
      id={id}
      role="option"
      data-highlighted={highlighted || undefined}
      aria-selected={selected}
      aria-posinset={posInSet}
      aria-setsize={setSize}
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
    >
      <div data-printing-label="">
        {setName(printing)} #{printing.collectorNumber}
        {selected && <span aria-hidden="true"> ✓</span>}
      </div>
      <span data-printing-image="">
        {printing.thumbnail && (
          <img
            src={printing.thumbnail}
            alt=""
            width={72}
            height={101}
            decoding="async"
            draggable={false}
            loading="lazy"
          />
        )}
      </span>
    </div>
  );
});

/** Details of the highlighted printing and a way to confirm a touch selection. */
const Caption = ({ of, onChoose }: { of: ModalPrinting; onChoose: () => void }) => (
  <div data-caption="">
    {/* Screen readers hear it from the list. */}
    <span aria-hidden="true" tabIndex={-1}>
      <SetSymbol of={of} /> {setName(of)} · {when(of)} · {shopCount(of.shopCount)}
    </span>
    <button type="button" onClick={onChoose}>
      Choose
    </button>
  </div>
);

/** Says why the list is empty, or that some of it is missing. */
function Notes({ empty }: { empty: boolean }) {
  const { more, moreFailed, onMore } = useCardPrintings();
  return (
    <div role="status">
      {empty && !moreFailed && (
        <p>
          {more ? "Still loading printings…" : "No printing matches. Try a set name or a year."}
        </p>
      )}
      {moreFailed && (
        <div>
          <p>{empty ? "No match so far. " : ""}Some printings didn’t load.</p>
          <button type="button" onClick={onMore}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

type Metrics = {
  columns: number;
  rowHeight: number;
  headingHeight: number;
  viewportHeight: number;
  measured: boolean;
};

type SectionLayout = {
  title: string;
  items: ModalPrinting[];
  isRest: boolean;
  startIndex: number;
  rows: number;
  top: number;
  gridTop: number;
  gridHeight: number;
};

function measureHeight(element: HTMLElement | null | undefined) {
  if (!element) return 0;
  const rect =
    typeof element.getBoundingClientRect === "function"
      ? element.getBoundingClientRect().height
      : 0;
  return rect > 0 ? rect : element.offsetHeight;
}

function findVisualOption(box: HTMLElement, id: string): HTMLElement | null {
  if (typeof document !== "undefined" && typeof document.getElementById === "function") {
    const element = document.getElementById(id);
    if (element && box.contains(element) && element.closest("[data-options]")) {
      return element;
    }
  }
  if (typeof box.querySelectorAll === "function") {
    for (const one of box.querySelectorAll<HTMLElement>('[data-options] > [role="option"]')) {
      if (one.id === id) return one;
    }
  }
  return null;
}

function itemBounds(
  sections: SectionLayout[],
  index: number,
  columns: number,
  rowHeight: number,
): { top: number; bottom: number } | undefined {
  for (const section of sections) {
    const offset = index - section.startIndex;
    if (offset >= 0 && offset < section.items.length) {
      const row = Math.floor(offset / columns);
      const top = section.gridTop + row * rowHeight;
      return { top, bottom: top + rowHeight };
    }
  }
  return undefined;
}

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
  const { printing } = useCardSelection();
  const { printings, more } = useCardPrintings();
  const [marked, setMarked] = useState<string>();
  // Left and right belong to the search text until up or down moves into the pictures.
  const [stepped, setStepped] = useState(false);
  const [windowScrollTop, setWindowScrollTop] = useState(0);
  const [metrics, setMetrics] = useState<Metrics>({
    columns: DEFAULT_COLUMNS,
    rowHeight: DEFAULT_ROW_HEIGHT,
    headingHeight: DEFAULT_HEADING_HEIGHT,
    viewportHeight: DEFAULT_VIEWPORT_HEIGHT,
    measured: false,
  });

  const list = useRef<HTMLDivElement>(null);
  const finger = useRef(false);
  const scrollTopRef = useRef(0);
  const windowScrollTopRef = useRef(0);
  const listId = useId();

  // Keep already-listed printings in place as pages arrive, without a render-phase setState loop.
  const orderedRef = useRef<ModalPrinting[]>([]);
  const ordered = useMemo(() => arrange(orderedRef.current, printings), [printings]);
  useLayoutEffect(() => {
    orderedRef.current = ordered;
  }, [ordered]);

  const sections = useMemo(() => byStock(search(ordered, query)), [ordered, query]);
  const shown = useMemo(() => sections.flatMap(({ items }) => items), [sections]);
  const indexById = useMemo(
    () => new Map(shown.map(({ scryfallId }, index) => [scryfallId, index])),
    [shown],
  );
  const sectionLengths = useMemo(() => sections.map(({ items }) => items.length), [sections]);
  const windowed = shown.length > WINDOW_MIN;

  const layout = useMemo(() => {
    const { columns, rowHeight, headingHeight } = metrics;
    let y = 0;
    let startIndex = 0;
    const entries: SectionLayout[] = [];
    for (const { title, items } of sections) {
      const rows = Math.ceil(items.length / columns);
      const gridTop = y + headingHeight;
      const gridHeight = rows * rowHeight;
      entries.push({
        title,
        items,
        isRest: items[0]?.shopCount === 0,
        startIndex,
        rows,
        top: y,
        gridTop,
        gridHeight,
      });
      y = gridTop + gridHeight;
      startIndex += items.length;
    }
    return { sections: entries, totalHeight: y };
  }, [sections, metrics]);

  const find = (id: string | undefined) => (id === undefined ? -1 : (indexById.get(id) ?? -1));
  const at = [find(marked), query.trim() ? -1 : find(printing), 0].find((one) => one >= 0)!;
  const highlighted = shown[at];
  const highlightedId = highlighted?.scryfallId;
  const optionId = (id: string) => `${listId}-${id}`;

  // Refs for stable callbacks and layout effects without triggering extra renders.
  const latest = useRef(highlightedId);
  const highlightedShopCount = useRef(highlighted?.shopCount);
  useLayoutEffect(() => {
    latest.current = highlightedId;
    highlightedShopCount.current = highlighted?.shopCount;
  }, [highlightedId, highlighted?.shopCount]);

  const measure = useCallback(() => {
    const box = list.current;
    if (!box) return;
    const width = box.clientWidth;
    const height = box.clientHeight;
    let columns = DEFAULT_COLUMNS;
    if (width > 0) {
      const rootFont =
        typeof getComputedStyle === "function"
          ? Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
          : 16;
      columns = Math.max(1, Math.floor(width / (MIN_COLUMN_REM * rootFont)));
    }
    const viewportHeight = height > 0 ? height : DEFAULT_VIEWPORT_HEIGHT;
    const tileHeight = measureHeight(
      box.querySelector<HTMLElement>('[data-options] > [role="option"]'),
    );
    const headingHeight = measureHeight(box.querySelector<HTMLElement>('[role="group"] > p'));
    setMetrics((old) => {
      const nextRow = tileHeight > 0 ? tileHeight : old.rowHeight;
      const nextHeading = headingHeight > 0 ? headingHeight : old.headingHeight;
      const nextMeasured = old.measured || width > 0 || height > 0 || tileHeight > 0;
      if (
        old.columns === columns &&
        old.viewportHeight === viewportHeight &&
        Math.abs(old.rowHeight - nextRow) <= 0.5 &&
        Math.abs(old.headingHeight - nextHeading) <= 0.5 &&
        old.measured === nextMeasured
      ) {
        return old;
      }
      return {
        columns,
        rowHeight: nextRow,
        headingHeight: nextHeading,
        viewportHeight,
        measured: nextMeasured,
      };
    });
  }, []);

  // Measure on mount, when columns change, and whenever the listbox resizes.
  const hasSections = sections.length > 0;
  useLayoutEffect(() => {
    measure();
  }, [measure, metrics.columns, hasSections]);

  useEffect(() => {
    const box = list.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(() => measure());
    resized.observe(box);
    return () => resized.disconnect();
  }, [measure]);

  const pendingReveal = useRef<{ id: string; block: "center" | "nearest" } | null>(null);

  const revealInPopup = useCallback(
    (box: HTMLElement, id: string, block: "center" | "nearest") => {
      const popup = box.closest<HTMLElement>("[data-printings]");
      if (!popup || !(popup.scrollHeight > popup.clientHeight)) return;
      const option = findVisualOption(box, `${listId}-${id}`);
      if (!option) return;
      const available = Math.min(box.clientHeight || Infinity, popup.clientHeight || Infinity);
      const measuredHeight = measureHeight(option);
      const optionHeight = measuredHeight > 0 ? measuredHeight : metrics.rowHeight;
      const target =
        optionHeight <= available
          ? option
          : (option.querySelector<HTMLElement>("[data-printing-label]") ?? option);
      if (typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ block });
        scrollTopRef.current = box.scrollTop;
      }
    },
    [listId, metrics.rowHeight],
  );

  const scrollToIndex = useCallback(
    (index: number, block: "center" | "nearest") => {
      const box = list.current;
      if (!box) return;
      const bounds = itemBounds(layout.sections, index, metrics.columns, metrics.rowHeight);
      if (!bounds) return;
      const targetId = shown[index]?.scryfallId;
      const viewHeight = metrics.measured
        ? metrics.viewportHeight
        : box.clientHeight || metrics.viewportHeight;
      const currentTop = box.scrollTop;
      let nextTop = currentTop;
      if (block === "center") {
        nextTop =
          metrics.rowHeight <= viewHeight
            ? bounds.top - (viewHeight - metrics.rowHeight) / 2
            : bounds.top;
      } else if (metrics.rowHeight > viewHeight) {
        nextTop = bounds.top;
      } else if (bounds.top < currentTop) {
        nextTop = bounds.top;
      } else if (bounds.bottom > currentTop + viewHeight) {
        nextTop = bounds.bottom - viewHeight;
      }
      const maxTop = Math.max(0, layout.totalHeight - viewHeight);
      nextTop = Math.max(0, Math.min(maxTop, Math.round(nextTop)));
      if (nextTop !== currentTop) {
        box.scrollTop = nextTop;
      }
      scrollTopRef.current = nextTop;
      let shiftedWindow = false;
      if (windowed) {
        // Only shift the virtual window if the target approaches the edge of the mounted overscan
        // buffer, avoiding DOM churn on single-row ArrowDown/ArrowUp steps.
        const curBandTop = windowScrollTopRef.current - OVERSCAN_ROWS * metrics.rowHeight;
        const curBandBottom =
          windowScrollTopRef.current + viewHeight + OVERSCAN_ROWS * metrics.rowHeight;
        const outOfSafeBand =
          bounds.top < curBandTop + metrics.rowHeight * 0.5 ||
          bounds.bottom > curBandBottom - metrics.rowHeight * 0.5;
        if (outOfSafeBand && nextTop !== windowScrollTopRef.current) {
          windowScrollTopRef.current = nextTop;
          setWindowScrollTop(nextTop);
          shiftedWindow = true;
        }
      }
      // On short viewports [data-printings] itself scrolls and can clip the listbox; reveal the
      // target (or its label when taller than the viewport) through the outer popup too.
      if (targetId) {
        const popup = box.closest<HTMLElement>("[data-printings]");
        if (popup && popup.scrollHeight > popup.clientHeight) {
          if (!shiftedWindow && findVisualOption(box, `${listId}-${targetId}`)) {
            revealInPopup(box, targetId, block);
          } else {
            pendingReveal.current = { id: targetId, block };
          }
        }
      }
    },
    [
      layout,
      listId,
      metrics.columns,
      metrics.measured,
      metrics.rowHeight,
      metrics.viewportHeight,
      revealInPopup,
      shown,
      windowed,
    ],
  );

  // Flush any deferred outer-popup reveal once React mounts the shifted target row.
  useLayoutEffect(() => {
    const pending = pendingReveal.current;
    const box = list.current;
    if (!pending || !box) return;
    pendingReveal.current = null;
    revealInPopup(box, pending.id, pending.block);
  }, [windowScrollTop, highlightedId, revealInPopup]);

  // Seed the virtual window from the real scrollTop if virtualization turns on after scrolling
  // an initially short filtered list past the top.
  const wasWindowed = useRef(windowed);
  useLayoutEffect(() => {
    const enteredWindow = windowed && !wasWindowed.current;
    wasWindowed.current = windowed;
    if (!enteredWindow) return;
    const box = list.current;
    if (!box) return;
    const top = box.scrollTop;
    scrollTopRef.current = top;
    if (top !== windowScrollTopRef.current) {
      windowScrollTopRef.current = top;
      setWindowScrollTop(top);
    }
  }, [windowed]);

  // Center the selected printing once when the list opens (and refine once layout is measured).
  const centeredAt = useRef<"none" | "fallback" | "measured">("none");
  useLayoutEffect(() => {
    const phase = metrics.measured ? "measured" : "fallback";
    if (centeredAt.current === "measured" || centeredAt.current === phase) return;
    const selectedIndex = printing === undefined ? -1 : (indexById.get(printing) ?? -1);
    if (selectedIndex < 0) return;
    centeredAt.current = phase;
    if (phase === "measured" && scrollTopRef.current > 0 && selectedIndex === 0) return;
    scrollToIndex(selectedIndex, "center");
  }, [metrics.measured, indexById, printing, scrollToIndex]);

  // Printings in shops that load late push the rest down. Scroll by as much using pure layout
  // math (no offsetTop forced reflow) if the player is looking at "None reported".
  const restTop = layout.sections.find((section) => section.isRest)?.top ?? 0;
  const prevRest = useRef({
    query,
    top: restTop,
    columns: metrics.columns,
    rowHeight: metrics.rowHeight,
    headingHeight: metrics.headingHeight,
  });
  useLayoutEffect(() => {
    const box = list.current;
    const last = prevRest.current;
    prevRest.current = {
      query,
      top: restTop,
      columns: metrics.columns,
      rowHeight: metrics.rowHeight,
      headingHeight: metrics.headingHeight,
    };
    if (!box) return;
    const sameGeometry =
      last.columns === metrics.columns &&
      last.rowHeight === metrics.rowHeight &&
      last.headingHeight === metrics.headingHeight;
    if (!sameGeometry || last.query !== query || last.top === 0 || restTop <= last.top) return;
    const curScroll = box.scrollTop;
    const viewHeight = box.clientHeight || metrics.viewportHeight;
    const seen = last.top < curScroll + viewHeight;
    const there = curScroll >= last.top || highlightedShopCount.current === 0;
    if (seen && there) {
      const nextScroll = curScroll + (restTop - last.top);
      box.scrollTop = nextScroll;
      scrollTopRef.current = nextScroll;
      windowScrollTopRef.current = nextScroll;
      setWindowScrollTop(nextScroll);
    }
  }, [
    restTop,
    query,
    metrics.columns,
    metrics.rowHeight,
    metrics.headingHeight,
    metrics.viewportHeight,
  ]);

  const onScroll = () => {
    const box = list.current;
    if (!box) return;
    const nextTop = box.scrollTop;
    scrollTopRef.current = nextTop;
    const viewHeight = box.clientHeight || metrics.viewportHeight;
    const atEdge = nextTop === 0 || nextTop + viewHeight >= layout.totalHeight - 1;
    // Wait until scrolled past 1.25 rows before shifting the window so OVERSCAN_ROWS (2 rows)
    // absorbs single-row steps without re-mounting tiles while still keeping >= 0.75 row buffer.
    // Keep syncing even before virtualization turns on so growing past WINDOW_MIN starts in place.
    if (
      (atEdge && nextTop !== windowScrollTopRef.current) ||
      Math.abs(nextTop - windowScrollTopRef.current) >= metrics.rowHeight * 1.25
    ) {
      windowScrollTopRef.current = nextTop;
      setWindowScrollTop(nextTop);
    }
  };

  const type = (next: string) => {
    onQuery(next);
    setMarked(undefined);
    setStepped(false);
    if (list.current) list.current.scrollTop = 0;
    scrollTopRef.current = 0;
    windowScrollTopRef.current = 0;
    setWindowScrollTop(0);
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
    if (!highlighted || nativeEvent.isComposing || target !== event.currentTarget) return;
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
    const next = stepTo(sectionLengths, metrics.columns, at, key);
    setMarked(shown[next]?.scryfallId);
    scrollToIndex(next, "nearest");
  };

  // Compute the visible slice per section when virtualized.
  const effectiveScrollTop = Math.min(
    windowScrollTop,
    Math.max(0, layout.totalHeight - metrics.viewportHeight),
  );
  const bandTop = effectiveScrollTop - OVERSCAN_ROWS * metrics.rowHeight;
  const bandBottom =
    effectiveScrollTop + metrics.viewportHeight + OVERSCAN_ROWS * metrics.rowHeight;
  const renderedSections = layout.sections.map((section) => {
    let startRow = 0;
    let endRow = section.rows;
    if (windowed) {
      const gridBottom = section.gridTop + section.gridHeight;
      if (gridBottom <= bandTop || section.gridTop >= bandBottom) {
        startRow = 0;
        endRow = 0;
      } else {
        startRow = Math.max(0, Math.floor((bandTop - section.gridTop) / metrics.rowHeight));
        endRow = Math.min(
          section.rows,
          Math.ceil((bandBottom - section.gridTop) / metrics.rowHeight),
        );
      }
    }
    const sliceStart = startRow * metrics.columns;
    const sliceEnd = Math.min(section.items.length, endRow * metrics.columns);
    const visibleItems = windowed ? section.items.slice(sliceStart, sliceEnd) : section.items;
    const highlightedInSection = Boolean(
      highlighted && at >= section.startIndex && at < section.startIndex + section.items.length,
    );
    const highlightedInSlice = Boolean(
      highlighted && at >= section.startIndex + sliceStart && at < section.startIndex + sliceEnd,
    );
    const gridStyle: CSSProperties = {
      ...(metrics.measured && {
        gridTemplateColumns: `repeat(${metrics.columns}, minmax(0, 1fr))`,
      }),
      ...(windowed && {
        paddingTop: startRow * metrics.rowHeight,
        paddingBottom: (section.rows - endRow) * metrics.rowHeight,
      }),
    };
    return {
      section,
      sliceStart,
      visibleItems,
      gridStyle,
      offscreenHighlight: highlightedInSection && !highlightedInSlice,
    };
  });

  const activeDescendant = highlighted ? optionId(highlighted.scryfallId) : undefined;

  return (
    <div data-choices="">
      {searchable && (
        <div>
          <input
            role="combobox"
            onKeyDown={onKeyDown}
            aria-label="Find a printing"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeDescendant}
            value={query}
            onChange={(event) => type(event.target.value)}
            placeholder={`Search ${count} printings`}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      )}
      <div
        ref={list}
        id={listId}
        role="listbox"
        onScroll={onScroll}
        onKeyDown={onKeyDown}
        hidden={!highlighted}
        aria-label="Printings"
        // Without a search, the list takes the focus and the arrow keys.
        tabIndex={searchable ? -1 : 0}
        aria-activedescendant={searchable ? undefined : activeDescendant}
      >
        {renderedSections.map(
          ({ section, sliceStart, visibleItems, gridStyle, offscreenHighlight }) => (
            <div
              key={section.title}
              role="group"
              aria-label={section.title}
              data-rest={section.isRest || undefined}
            >
              <p>
                {section.title} ({section.items.length})
              </p>
              <div data-options="" style={gridStyle}>
                {visibleItems.map((one, offset) => {
                  const index = section.startIndex + sliceStart + offset;
                  return (
                    <Tile
                      key={one.scryfallId}
                      printing={one}
                      id={optionId(one.scryfallId)}
                      highlighted={one === highlighted}
                      selected={one.scryfallId === printing}
                      posInSet={windowed ? index + 1 : undefined}
                      setSize={windowed ? (more ? -1 : shown.length) : undefined}
                      onHighlight={setMarked}
                      onPress={press}
                      onReach={reach}
                    />
                  );
                })}
              </div>
              {offscreenHighlight && highlighted && (
                <div
                  id={optionId(highlighted.scryfallId)}
                  role="option"
                  className="sr-only"
                  style={{ top: 0, left: 0, padding: 0, pointerEvents: "none" }}
                  aria-selected={highlighted.scryfallId === printing}
                  aria-posinset={windowed ? at + 1 : undefined}
                  aria-setsize={windowed ? (more ? -1 : shown.length) : undefined}
                  aria-label={spoken(highlighted)}
                  tabIndex={-1}
                />
              )}
            </div>
          ),
        )}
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
    <span>
      <span>{setName(of)} </span>
      <span>
        {of.setCode.toUpperCase()} {of.collectorNumber}
        {of.language !== "en" && `, ${label("language", of.language)}`}
      </span>
    </span>
  </>
);

/** The selected printing, and the list of every other one. */
function Switcher({ selected }: { selected: ModalPrinting }) {
  const { printings, more, moreFailed, onMore } = useCardPrintings();
  const { onPrintingChange } = useCardSelection();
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
      onOpenChangeComplete={(next) => !next && setQuery("")}
    >
      <Popover.Trigger
        aria-label={`Printing: ${spoken(selected)}. ${count} printings`}
        onKeyDown={type}
        onPointerEnter={() => setWanted(true)}
        onFocus={() => setWanted(true)}
      >
        <Selected of={selected} /> <span>{count} printings</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={6} align="start">
          <Popover.Popup data-printings="" aria-label="Printings">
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
  const { selected, current, status } = useCardSelection();
  const { printings, more } = useCardPrintings();
  if (!selected) return null;
  return (
    <>
      {printings.length > 1 || more ? (
        <Switcher selected={selected} />
      ) : (
        <div>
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
