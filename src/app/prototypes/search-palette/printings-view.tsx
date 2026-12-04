"use client";

import * as React from "react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import { CommandField, CommandRoot } from "@/components/ui/command";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import type {
  CardPrintingOption,
  CardPrintingsResponse,
  PaletteDistance,
  PrintingShopSummary,
} from "./printings-types";

type StockGroup = "in-stock" | "no-stock";
const STOCK_GROUPS: readonly StockGroup[] = ["in-stock", "no-stock"];

const CONDITION_LABEL: Record<string, string> = {
  NM: "NM",
  LP: "LP",
  MP: "MP",
  HP: "HP",
  DMG: "DMG",
  near_mint: "NM",
  lightly_played: "LP",
  moderately_played: "MP",
  heavily_played: "HP",
  damaged: "DMG",
};

const FINISH_LABEL: Record<string, string> = {
  nonfoil: "Nonfoil",
  foil: "Foil",
  etched: "Etched",
  glossy: "Glossy",
};

function formatFinish(raw: string): string {
  return FINISH_LABEL[raw.toLowerCase()] ?? raw;
}

// A printing that comes only in foil or etched finishes, such as SLD 1638★ beside the
// nonfoil SLD 1638 with the same art. Its card wears the foil shimmer.
export function isFoilOnly(printing: CardPrintingOption): boolean {
  return printing.finishes.length > 0 && !printing.finishes.includes("nonfoil");
}

// transitions-pro's organic shimmer over the card image (decision 156): a warped colour band
// sweeping over the card and an edge beam on the same clock. Render it after the card's image, inside
// a card that sets --shimmer-radius and --shimmer-scale, with ShimmerWarpFilter on the page.
export function FoilShimmer() {
  return (
    <span data-takeover="foil-shimmer" aria-hidden="true">
      <span data-foil-shimmer="band-wrap">
        <span data-foil-shimmer="band" />
      </span>
      <span data-foil-shimmer="edge">
        <span data-foil-shimmer="bloom" />
        <span data-foil-shimmer="glow" />
        <span data-foil-shimmer="ring" />
      </span>
    </span>
  );
}

// The fractal-noise field that waves the shimmer's band, once per page. Its knobs are the
// --shimmer-warp-* tokens in prototype.css, mirrored onto the filter as it mounts.
export function ShimmerWarpFilter() {
  const turbulenceRef = React.useRef<SVGFETurbulenceElement>(null);
  const displacementRef = React.useRef<SVGFEDisplacementMapElement>(null);
  React.useEffect(() => {
    const tokens = getComputedStyle(document.documentElement);
    const frequency = tokens.getPropertyValue("--shimmer-warp-frequency").trim();
    const scale = tokens.getPropertyValue("--shimmer-warp-scale").trim();
    if (frequency) turbulenceRef.current?.setAttribute("baseFrequency", frequency);
    if (scale) displacementRef.current?.setAttribute("scale", scale);
  }, []);
  return (
    <svg width={0} height={0} className="absolute" aria-hidden="true" focusable="false">
      <filter id="t-shimmer-warp" x="-40%" y="-40%" width="180%" height="180%">
        <feTurbulence
          ref={turbulenceRef}
          type="fractalNoise"
          baseFrequency="0.009 0.015"
          numOctaves={2}
          seed={7}
          result="n"
        />
        <feDisplacementMap
          ref={displacementRef}
          in="SourceGraphic"
          in2="n"
          scale={46}
          xChannelSelector="R"
          yChannelSelector="G"
        />
      </filter>
    </svg>
  );
}

function formatCondition(raw: string): string {
  return CONDITION_LABEL[raw] ?? CONDITION_LABEL[raw.toLowerCase()] ?? raw.toUpperCase();
}

function printingMetaLine(printing: CardPrintingOption): string {
  const year = printing.releasedAt.slice(0, 4);
  const parts = [`${printing.setCode.toUpperCase()} #${printing.collectorNumber}`];
  if (year) parts.push(year);
  if (printing.finishes.length === 1 && printing.finishes[0]) {
    parts.push(formatFinish(printing.finishes[0]));
  } else if (printing.shops.length > 0 && printing.shops[0]?.finishes[0]) {
    parts.push(formatFinish(printing.shops[0].finishes[0]));
  }
  return parts.join(" · ");
}

// A shop's copies can differ in finish and condition, so the line names every one, and
// the price reads as the lowest of them.
function shopDetailLine(shop: PrintingShopSummary): string {
  const parts: string[] = [];
  if (shop.finishes.length > 0) parts.push(shop.finishes.map(formatFinish).join(" / "));
  if (shop.conditions.length > 0) parts.push(shop.conditions.map(formatCondition).join(" / "));
  if (shop.copies !== null) {
    parts.push(shop.copies === 1 ? "1 copy" : `${shop.copies} copies`);
  }
  if (shop.distanceMiles !== null) {
    parts.push(`${shop.distanceMiles.toFixed(1)} mi`);
  }
  return parts.join(" · ");
}

function shopPriceLabel(shop: PrintingShopSummary): string | null {
  if (!shop.lowestPrice) return null;
  const mixed = shop.finishes.length > 1 || shop.conditions.length > 1;
  return mixed ? `from ${shop.lowestPrice}` : shop.lowestPrice;
}

// checkVisibility() came in Safari 17.4. On Safari 16.4 (decision 91), a tile with no box is hidden.
function isRendered(el: HTMLElement): boolean {
  const checkable = el as Partial<Pick<HTMLElement, "checkVisibility">>;
  return checkable.checkVisibility ? el.checkVisibility() : el.getClientRects().length > 0;
}

function areaLabel(distance: PaletteDistance): string {
  return distance === "any" ? "Anywhere" : `Tulsa · ${distance} mi`;
}

function matchesFilter(printing: CardPrintingOption, query: string): boolean {
  if (!query) return true;
  const hay =
    `${printing.setName} ${printing.setCode} #${printing.collectorNumber} ${printing.collectorNumber} ${printing.artist} ${printing.releasedAt.slice(0, 4)}`.toLowerCase();
  return hay.includes(query);
}

// Spatial candidate selection from live bounding geometry (Modern Web Guidance: spatial-navigation).
function findSpatialNeighbor(
  current: HTMLElement,
  candidates: HTMLElement[],
  direction: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
): HTMLElement | null {
  const cur = current.getBoundingClientRect();
  const curCx = cur.left + cur.width / 2;
  const curCy = cur.top + cur.height / 2;
  const tolerance = 2;

  const aligned: { el: HTMLElement; gap: number; offset: number }[] = [];
  const fallback: { el: HTMLElement; score: number }[] = [];

  for (const el of candidates) {
    if (el === current || !isRendered(el)) continue;
    const rect = el.getBoundingClientRect();
    let gap: number;
    let overlaps: boolean;
    let offset: number;

    if (direction === "ArrowRight") {
      if (rect.left < cur.right - tolerance) continue;
      gap = Math.max(0, rect.left - cur.right);
      overlaps = rect.bottom > cur.top + tolerance && rect.top < cur.bottom - tolerance;
      offset = Math.abs(rect.top + rect.height / 2 - curCy);
    } else if (direction === "ArrowLeft") {
      if (rect.right > cur.left + tolerance) continue;
      gap = Math.max(0, cur.left - rect.right);
      overlaps = rect.bottom > cur.top + tolerance && rect.top < cur.bottom - tolerance;
      offset = Math.abs(rect.top + rect.height / 2 - curCy);
    } else if (direction === "ArrowDown") {
      if (rect.top < cur.bottom - tolerance) continue;
      gap = Math.max(0, rect.top - cur.bottom);
      overlaps = rect.right > cur.left + tolerance && rect.left < cur.right - tolerance;
      offset = Math.abs(rect.left + rect.width / 2 - curCx);
    } else {
      if (rect.bottom > cur.top + tolerance) continue;
      gap = Math.max(0, cur.top - rect.bottom);
      overlaps = rect.right > cur.left + tolerance && rect.left < cur.right - tolerance;
      offset = Math.abs(rect.left + rect.width / 2 - curCx);
    }

    if (overlaps) aligned.push({ el, gap, offset });
    else fallback.push({ el, score: gap + 2.5 * offset });
  }

  if (aligned.length > 0) {
    aligned.sort((a, b) => a.gap - b.gap || a.offset - b.offset);
    return aligned[0]?.el ?? null;
  }
  if (fallback.length > 0) {
    fallback.sort((a, b) => a.score - b.score);
    return fallback[0]?.el ?? null;
  }
  return null;
}

export function PrintingHeader({ printing }: { printing: CardPrintingOption | undefined }) {
  return (
    <div data-takeover="printing-header">
      <div data-takeover="printing-header-stack">
        <div data-takeover="printing-title-row">
          {printing?.symbol && (
            <>
              {/* Original Scryfall set symbol SVG. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img src={printing.symbol} alt="" data-takeover="set-symbol" />
            </>
          )}
          <span data-takeover="printing-set-name">{printing ? printing.setName : "\u00a0"}</span>
        </div>
        <p data-takeover="printing-meta">{printing ? printingMetaLine(printing) : "\u00a0"}</p>
        <p data-takeover="printing-artist">{printing ? `Illus. ${printing.artist}` : "\u00a0"}</p>
      </div>
    </div>
  );
}

export function pickDefaultPrinting(
  data: CardPrintingsResponse | null | undefined,
): CardPrintingOption | undefined {
  if (!data || data.printings.length === 0) return undefined;
  const stocked = data.printings.find((p) => p.shopCount > 0);
  if (stocked) return stocked;
  return data.printings.find((p) => p.scryfallId === data.representativeId) ?? data.printings[0];
}

export function PrintingsDrillIn({
  cardName,
  data,
  loading,
  failed,
  onRetry,
  distance,
  headerRef,
  hasAdvanced,
  onBack,
  onConfirmPrinting,
  onViewAllPrintings,
}: {
  cardName: string;
  data: CardPrintingsResponse | null | undefined;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  distance: PaletteDistance;
  headerRef: React.RefObject<HTMLDivElement | null>;
  hasAdvanced: boolean;
  onBack: () => void;
  onConfirmPrinting: (printing: CardPrintingOption, shopSlug?: string) => void;
  onViewAllPrintings: () => void;
}) {
  const [filter, setFilter] = React.useState("");
  const [groupOverride, setGroupOverride] = React.useState<StockGroup | null>(null);
  const [selectedId, setSelectedId] = React.useState<string>("");
  // A click selects a printing and animates the lift and the settle; arrow keys and focus select
  // instantly, so keyboard browsing never lags (DESIGN.md). Hovering only shows the lift's
  // shadow: it doesn't select, so a pointer crossing the grid never sets every tile moving.
  const [selectAnimates, setSelectAnimates] = React.useState(false);
  const selectInstantly = React.useCallback((id: string) => {
    setSelectAnimates(false);
    setSelectedId(id);
  }, []);
  // A filter or group change can move the selection to another printing; that never animates.
  const changeFilter = React.useCallback((next: string) => {
    setSelectAnimates(false);
    setFilter(next);
  }, []);
  // Keyboard selection scrolls its tile into view after React commits it, so the scroll measures
  // the tile lifted and at full size, not still settled to --unselected-card-scale.
  const scrollSelectedIntoView = React.useRef(false);
  const [tabAnimated, setTabAnimated] = React.useState(false);

  const filterInputRef = React.useRef<HTMLInputElement>(null);
  const gridRef = React.useRef<HTMLDivElement>(null);
  const tileRefs = React.useRef<Map<string, HTMLButtonElement>>(new Map());
  const tabRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const query = filter.trim().toLowerCase();
  const allPrintings = React.useMemo(() => data?.printings ?? [], [data]);
  const filteredPrintings = React.useMemo(
    () => allPrintings.filter((p) => matchesFilter(p, query)),
    [allPrintings, query],
  );
  const inStock = React.useMemo(
    () => filteredPrintings.filter((p) => p.shopCount > 0),
    [filteredPrintings],
  );
  const noStock = React.useMemo(
    () => filteredPrintings.filter((p) => p.shopCount === 0),
    [filteredPrintings],
  );

  const defaultGroup: StockGroup = inStock.length > 0 ? "in-stock" : "no-stock";
  const group: StockGroup = groupOverride ?? defaultGroup;
  const shown = group === "in-stock" ? inStock : noStock;

  // Nothing is selected when the filter or group shows no printings.
  const activePrinting: CardPrintingOption | undefined =
    shown.find((p) => p.scryfallId === selectedId) ?? shown[0];
  const activeId = activePrinting?.scryfallId;

  React.useLayoutEffect(() => {
    if (!scrollSelectedIntoView.current || !activeId) return;
    scrollSelectedIntoView.current = false;
    tileRefs.current.get(activeId)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  const switchGroup = React.useCallback((next: StockGroup) => {
    setSelectAnimates(false);
    setGroupOverride((prev) => {
      if (prev !== next) setTabAnimated(true);
      return next;
    });
  }, []);

  const toggleGroup = React.useCallback(() => {
    setSelectAnimates(false);
    setTabAnimated(true);
    setGroupOverride((prev) => {
      const current = prev ?? (inStock.length > 0 ? "in-stock" : "no-stock");
      return current === "in-stock" ? "no-stock" : "in-stock";
    });
  }, [inStock.length]);

  const rootRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const id = requestAnimationFrame(() => {
      filterInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
  }, []);

  React.useEffect(() => {
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
      const root = rootRef.current;
      const popup = root?.closest('[role="dialog"]');
      if (!popup) return;
      // Tab switches the group from the filter. From the grid, the shops and the actions,
      // it moves focus as usual.
      const active = document.activeElement;
      const fromFilter =
        !active ||
        active === document.body ||
        active === popup ||
        active === filterInputRef.current;
      if (!fromFilter) return;
      e.preventDefault();
      e.stopPropagation();
      toggleGroup();
    };
    document.addEventListener("keydown", onDocKeyDown, true);
    return () => document.removeEventListener("keydown", onDocKeyDown, true);
  }, [toggleGroup]);

  const focusTile = React.useCallback(
    (printing: CardPrintingOption) => {
      const el = tileRefs.current.get(printing.scryfallId);
      el?.focus({ preventScroll: true });
      // Already selected: nothing re-renders, so scroll now. Otherwise after the commit.
      if (printing.scryfallId === activeId)
        el?.scrollIntoView({ block: "nearest", inline: "nearest" });
      else {
        scrollSelectedIntoView.current = true;
        selectInstantly(printing.scryfallId);
      }
    },
    [activeId, selectInstantly],
  );

  const handleContainerKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onBack();
      return;
    }

    const target = e.target as HTMLElement | null;
    const inInput = target === filterInputRef.current;

    if (
      (e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      if (inInput) {
        if ((e.key === "ArrowDown" || e.key === "ArrowRight") && shown.length > 0) {
          if (
            e.key === "ArrowDown" ||
            (e.key === "ArrowRight" && filterInputRef.current?.selectionStart === filter.length)
          ) {
            e.preventDefault();
            const first = activePrinting ?? shown[0];
            if (first) focusTile(first);
          }
        }
        return;
      }

      if (target && gridRef.current?.contains(target)) {
        const candidates = [...tileRefs.current.values()];
        const neighbor = findSpatialNeighbor(target, candidates, e.key);
        if (neighbor) {
          e.preventDefault();
          const nextId = neighbor.dataset.printingId;
          neighbor.focus({ preventScroll: true });
          if (nextId && nextId !== activeId) {
            scrollSelectedIntoView.current = true;
            selectInstantly(nextId);
          } else neighbor.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      }
      return;
    }

    if (e.key === "Enter" && !e.nativeEvent.isComposing && activePrinting) {
      if (inInput || (target && gridRef.current?.contains(target))) {
        e.preventDefault();
        onConfirmPrinting(activePrinting);
      }
    }
  };

  const handleTabsKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const index = STOCK_GROUPS.indexOf(group);
    let nextIndex: number | undefined;
    if (e.key === "ArrowRight") nextIndex = (index + 1) % STOCK_GROUPS.length;
    else if (e.key === "ArrowLeft")
      nextIndex = (index - 1 + STOCK_GROUPS.length) % STOCK_GROUPS.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = STOCK_GROUPS.length - 1;
    const next = nextIndex === undefined ? undefined : STOCK_GROUPS[nextIndex];
    if (nextIndex === undefined || !next) return;
    e.preventDefault();
    e.stopPropagation();
    switchGroup(next);
    tabRefs.current[nextIndex]?.focus();
  };

  const activeTabIndex = group === "in-stock" ? 0 : 1;
  const pillStyle = {
    "--tab-count": 2,
    "--tab-index": activeTabIndex,
  } as React.CSSProperties;

  const shops = activePrinting?.shops ?? [];
  const stockCountLabel =
    shops.length === 0
      ? "No shops in stock"
      : shops.length === 1
        ? "1 shop in stock"
        : `${shops.length} shops in stock`;

  return (
    <div
      ref={rootRef}
      className="relative z-10 flex size-full flex-col"
      onKeyDownCapture={handleContainerKeyDown}
    >
      <CommandRoot shouldFilter={false} className="flex size-full flex-col">
        <div
          ref={headerRef}
          data-takeover="header"
          data-step="printings"
          data-has-advanced={hasAdvanced ? "true" : undefined}
        >
          <ButtonBase
            type="button"
            data-takeover="back-btn"
            aria-label="Back to search"
            onClick={onBack}
          >
            <span data-takeover="back-icon" aria-hidden="true">
              <ArrowLeftIcon className="size-3.5" />
            </span>
            <span>Back to search</span>
          </ButtonBase>
          <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <SearchIcon aria-hidden="true" className="size-4 shrink-0 opacity-50" />
            <CommandField
              ref={filterInputRef}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              value={filter}
              onValueChange={changeFilter}
              placeholder="Filter by set or artist…"
              aria-label={`Filter ${cardName} printings by set or artist`}
              data-takeover="input"
            />
          </div>
          <div data-takeover="printings-header-actions">
            <ButtonBase
              type="button"
              aria-label="Clear filter"
              tabIndex={filter.length > 0 ? 0 : -1}
              aria-hidden={filter.length === 0}
              data-takeover="filter-clear-btn"
              data-empty={filter.length === 0 ? "true" : "false"}
              onClick={() => {
                changeFilter("");
                filterInputRef.current?.focus({ preventScroll: true });
              }}
            >
              <XIcon className="size-4" />
            </ButtonBase>
            {hasAdvanced && <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />}
          </div>
        </div>

        <div data-takeover="body">
          <div data-takeover="split">
            <div data-takeover="main-col">
              <div data-takeover="tabs-row">
                <div
                  role="tablist"
                  aria-label="Stock filter"
                  data-t-tabs=""
                  data-tabs-mode="palette"
                  style={pillStyle}
                  onKeyDown={handleTabsKeyDown}
                >
                  <span
                    data-t-tabs-pill=""
                    data-animate={tabAnimated ? "true" : undefined}
                    aria-hidden="true"
                  />
                  <ButtonBase
                    ref={(el) => {
                      tabRefs.current[0] = el;
                    }}
                    type="button"
                    role="tab"
                    tabIndex={group === "in-stock" ? 0 : -1}
                    aria-selected={group === "in-stock"}
                    data-t-tab=""
                    data-tab-kind="stock"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => switchGroup("in-stock")}
                  >
                    <span data-takeover="stock-dot" data-stocked="true" aria-hidden="true" />
                    <span>In stock</span>
                    <span data-takeover="tab-count">{inStock.length}</span>
                  </ButtonBase>
                  <ButtonBase
                    ref={(el) => {
                      tabRefs.current[1] = el;
                    }}
                    type="button"
                    role="tab"
                    tabIndex={group === "no-stock" ? 0 : -1}
                    aria-selected={group === "no-stock"}
                    data-t-tab=""
                    data-tab-kind="stock"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => switchGroup("no-stock")}
                  >
                    <span data-takeover="stock-dot" data-stocked="false" aria-hidden="true" />
                    <span>No stock</span>
                    <span data-takeover="tab-count">{noStock.length}</span>
                  </ButtonBase>
                </div>
              </div>

              <div
                ref={gridRef}
                role="grid"
                aria-label={`${cardName} printings`}
                aria-busy={loading && allPrintings.length === 0}
                data-takeover="printings-grid-scroll"
              >
                {failed ? (
                  <div data-takeover="grid-empty">
                    <p className="text-palette-card-title text-foreground">
                      Couldn’t load the printings.
                    </p>
                    <p className="text-palette-body text-muted-foreground">
                      Check your connection and try again.
                    </p>
                    <ButtonBase type="button" data-takeover="empty-action" onClick={onRetry}>
                      Try again
                    </ButtonBase>
                  </div>
                ) : loading && allPrintings.length === 0 ? (
                  <div data-takeover="printings-grid">
                    {Array.from({ length: 6 }, (_, idx) => (
                      <div key={idx} data-takeover="printing-skeleton" aria-hidden="true" />
                    ))}
                  </div>
                ) : shown.length > 0 ? (
                  <div
                    data-takeover="printings-grid"
                    data-select-motion={selectAnimates ? "animate" : undefined}
                  >
                    {shown.map((printing) => {
                      const isSelected = activePrinting?.scryfallId === printing.scryfallId;
                      const foil = isFoilOnly(printing);
                      return (
                        <ButtonBase
                          key={printing.scryfallId}
                          ref={(el) => {
                            if (el) tileRefs.current.set(printing.scryfallId, el);
                            else tileRefs.current.delete(printing.scryfallId);
                          }}
                          type="button"
                          role="gridcell"
                          aria-selected={isSelected}
                          aria-label={`${printing.setName} #${printing.collectorNumber}, ${printing.artist}${foil ? ", foil" : ""}`}
                          tabIndex={isSelected ? 0 : -1}
                          data-printing-id={printing.scryfallId}
                          data-takeover="printing-tile"
                          data-selected={isSelected ? "true" : undefined}
                          onFocus={(e) => {
                            // A click focuses the tile first; leave that selection to onClick
                            // so it animates. Keyboard focus selects at once.
                            if (!e.currentTarget.matches(":focus-visible")) return;
                            if (!isSelected) selectInstantly(printing.scryfallId);
                          }}
                          onClick={() => {
                            // Compare with the shown selection: before any click it falls back
                            // to the first printing while selectedId is still empty.
                            if (isSelected) return;
                            setSelectAnimates(true);
                            setSelectedId(printing.scryfallId);
                          }}
                          onDoubleClick={() => onConfirmPrinting(printing)}
                        >
                          {(printing.thumb ?? printing.image) && (
                            <>
                              {/* Original Scryfall image keeps artist and copyright line intact. */}
                              {/* oxlint-disable-next-line next-plugin/no-img-element */}
                              <img
                                src={printing.thumb ?? printing.image ?? ""}
                                alt=""
                                loading="lazy"
                                className="absolute inset-0 size-full object-contain"
                              />
                            </>
                          )}
                          {foil && <FoilShimmer />}
                        </ButtonBase>
                      );
                    })}
                  </div>
                ) : (
                  <div data-takeover="grid-empty">
                    <p className="text-palette-card-title text-foreground">
                      {query
                        ? "No printings match that filter."
                        : group === "in-stock"
                          ? "No printings in stock locally."
                          : "Every printing is in stock locally."}
                    </p>
                    <p className="text-palette-body text-muted-foreground">
                      {query
                        ? "Try another set name, set code, or artist."
                        : group === "in-stock"
                          ? "Browse unstocked printings or widen the search area."
                          : "Switch back to In stock to compare shop prices."}
                    </p>
                    {query ? (
                      <ButtonBase
                        type="button"
                        data-takeover="empty-action"
                        onClick={() => changeFilter("")}
                      >
                        Clear filter
                      </ButtonBase>
                    ) : (
                      <ButtonBase
                        type="button"
                        data-takeover="empty-action"
                        onClick={() => switchGroup(group === "in-stock" ? "no-stock" : "in-stock")}
                      >
                        {group === "in-stock"
                          ? `View No stock (${noStock.length})`
                          : `View In stock (${inStock.length})`}
                      </ButtonBase>
                    )}
                  </div>
                )}
              </div>
            </div>

            <aside data-takeover="pane" data-step="printings">
              <PrintingHeader printing={activePrinting} />
              <div data-takeover="stock-pane">
                <div data-takeover="stock-status-row">
                  <div className="flex items-center gap-1">
                    <span
                      data-takeover="stock-dot"
                      data-stocked={shops.length > 0 ? "true" : "false"}
                      aria-hidden="true"
                    />
                    <span className="text-palette-label-sm text-foreground tabular-nums">
                      {stockCountLabel}
                    </span>
                  </div>
                  <span className="text-palette-caption text-muted-foreground tabular-nums">
                    {areaLabel(distance)}
                  </span>
                </div>

                {shops.length > 0 ? (
                  <div data-takeover="shop-cards">
                    {shops.map((shop) => (
                      <ButtonBase
                        key={shop.slug}
                        type="button"
                        data-takeover="shop-card"
                        onClick={() =>
                          activePrinting && onConfirmPrinting(activePrinting, shop.slug)
                        }
                      >
                        <span data-takeover="shop-card-top">
                          <span data-takeover="shop-card-name">{shop.name}</span>
                          {shop.lowestPrice && (
                            <span data-takeover="shop-card-price">{shopPriceLabel(shop)}</span>
                          )}
                        </span>
                        <span data-takeover="shop-card-detail">{shopDetailLine(shop)}</span>
                      </ButtonBase>
                    ))}
                  </div>
                ) : !activePrinting ? (
                  <div data-takeover="stock-empty-card">
                    <p className="text-palette-card-title text-foreground">No printing selected</p>
                    <p className="text-palette-body text-muted-foreground">
                      Clear the filter or switch groups to pick a printing.
                    </p>
                  </div>
                ) : (
                  <div data-takeover="stock-empty-card">
                    <p className="text-palette-card-title text-foreground">
                      Not stocked in {areaLabel(distance)}
                    </p>
                    <p className="text-palette-body text-muted-foreground">
                      Pick another printing or widen your search area to see local shops.
                    </p>
                  </div>
                )}
              </div>

              <div data-takeover="actions-bar">
                <ButtonBase
                  type="button"
                  data-takeover="primary-cta"
                  disabled={!activePrinting}
                  onClick={() => activePrinting && onConfirmPrinting(activePrinting)}
                >
                  <span>View printing</span>
                  <ArrowUpRightIcon aria-hidden="true" className="size-4 shrink-0" />
                </ButtonBase>
                <ButtonBase type="button" data-takeover="link-cta" onClick={onViewAllPrintings}>
                  View all printings
                </ButtonBase>
              </div>
            </aside>
          </div>

          <div data-takeover="hints">
            <span className="flex items-center gap-2">
              <KbdGroup>
                <Kbd size="palette" aria-label="Left arrow">
                  <ArrowLeftIcon />
                </Kbd>
                <Kbd size="palette" aria-label="Up arrow">
                  <ArrowUpIcon />
                </Kbd>
                <Kbd size="palette" aria-label="Down arrow">
                  <ArrowDownIcon />
                </Kbd>
                <Kbd size="palette" aria-label="Right arrow">
                  <ArrowRightIcon />
                </Kbd>
              </KbdGroup>
              <span>Browse art</span>
            </span>
            <span className="flex items-center gap-2">
              <Kbd size="palette">Tab</Kbd>
              <span>Switch group</span>
            </span>
            <span className="flex items-center gap-2">
              <Kbd size="palette">Enter</Kbd>
              <span>Open</span>
            </span>
            <span className="flex items-center gap-2">
              <Kbd size="palette">Esc</Kbd>
              <span>Back</span>
            </span>
          </div>
        </div>
      </CommandRoot>
    </div>
  );
}
