"use client";

import * as React from "react";
import { ArrowLeftIcon, ArrowUpRightIcon, XIcon } from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Suggestion } from "@/lib/search/suggest-types";
import {
  filterPrintings,
  formatAreaPhrase,
  formatConditionShort,
  formatCopies,
  formatFinish,
  formatReleaseYear,
  formatShopPrice,
  formatShortArea,
  moveSectionedGridIndex,
  printingLabel,
  representativeOf,
  shopNoun,
} from "./data";
import { PaletteShell, type CardPaneContext, type HintItem } from "./palette-shell";
import { Step1CardPane } from "./step1-card-pane";
import type {
  CardPrintingOption,
  CardPrintingsResponse,
  CardSelection,
  Distance,
  InitialPaletteSeed,
  Recent,
} from "./types";

const GRID_COLS = 3;
type StockTab = "stocked" | "unstocked";
type ShopSort = "nearest" | "price";

function TabsShopPane({
  card,
  data,
  distance,
  printing,
  stockedCount,
  onSwitchToStocked,
  onNavigate,
}: {
  card: Suggestion;
  data: CardPrintingsResponse;
  distance: Distance;
  printing: CardPrintingOption | null;
  stockedCount: number;
  onSwitchToStocked: () => void;
  onNavigate: (selection: CardSelection) => void;
}) {
  const [shopSort, setShopSort] = React.useState<ShopSort>("nearest");
  const shown = printing ?? representativeOf(data);

  const sortedShops = React.useMemo(() => {
    const list = [...shown.shops];
    if (shopSort === "price") {
      list.sort((a, b) => {
        const pa = a.lowestPriceCents ?? Number.POSITIVE_INFINITY;
        const pb = b.lowestPriceCents ?? Number.POSITIVE_INFINITY;
        if (pa !== pb) return pa - pb;
        return (a.distanceMiles ?? 999) - (b.distanceMiles ?? 999);
      });
    }
    return list;
  }, [shown.shops, shopSort]);

  const openSelection = (mode: "all-printings" | "specific-printing") => {
    const specific = mode === "specific-printing" && printing !== null;
    onNavigate({
      card,
      printing: specific ? printing : null,
      displayPrinting: shown,
      data,
      handoffMode: specific ? "specific-printing" : "all-printings",
      variant: "tabs",
    });
  };

  return (
    <aside data-pv="pane" data-pv-step2="standard">
      <div data-pv="step2-head">
        <div className="flex items-start gap-2">
          {shown.symbol && (
            <span data-pv="step2-symbol-box">
              {/* Original Scryfall set symbol SVG. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img src={shown.symbol} alt="" data-pv="set-symbol" />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-sm leading-tight font-medium text-foreground">
              {shown.setName}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
              {printingLabel(shown)} · {formatReleaseYear(shown.releasedAt)}
            </p>
          </div>
        </div>
        <p data-pv="artist-line" title={shown.artist}>
          {shown.artist}
        </p>
      </div>

      <div data-pv="step2-shops-scroll">
        <div data-pv="step2-shops-bar">
          <span className="flex items-center gap-1.5 text-xs font-medium text-foreground tabular-nums">
            <span
              data-pv="stock-dot"
              data-stocked={shown.shopCount > 0 ? "true" : "false"}
              aria-hidden="true"
            />
            {shown.shopCount > 0
              ? shown.lowestPrice
                ? `${shopNoun(shown.shopCount)} · ${shown.lowestPrice}`
                : shopNoun(shown.shopCount)
              : "Not in stock"}
          </span>
          {shown.shops.length > 1 ? (
            <div data-pv="mini-sort" role="group" aria-label="Sort shops">
              <ButtonBase
                type="button"
                data-pv="mini-sort-btn"
                data-active={shopSort === "nearest" ? "true" : undefined}
                onClick={() => setShopSort("nearest")}
              >
                Nearest
              </ButtonBase>
              <ButtonBase
                type="button"
                data-pv="mini-sort-btn"
                data-active={shopSort === "price" ? "true" : undefined}
                onClick={() => setShopSort("price")}
              >
                Price
              </ButtonBase>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatShortArea(distance)}
            </span>
          )}
        </div>

        {sortedShops.length > 0 ? (
          <ul data-pv="shop-card-list">
            {sortedShops.map((shop) => {
              const finishSummary = shop.finishes.map(formatFinish).join(", ");
              const condSummary = shop.conditions.map(formatConditionShort).join("/");
              return (
                <li key={shop.slug} data-pv="shop-card">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="truncate text-xs font-medium text-foreground" title={shop.name}>
                      {shop.name}
                    </p>
                    <span
                      data-pv="shop-price"
                      data-unpriced={shop.lowestPrice ? undefined : "true"}
                    >
                      {formatShopPrice(shop)}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground tabular-nums">
                    {finishSummary} · {condSummary} · {formatCopies(shop.copies)}
                    {shop.distanceMiles !== null ? ` · ${shop.distanceMiles} mi` : ""}
                  </p>
                </li>
              );
            })}
          </ul>
        ) : (
          <div data-pv="step2-empty-stock">
            <p className="text-xs font-medium text-foreground">
              0 shops have {printingLabel(shown)} {formatAreaPhrase(distance)}.
            </p>
            {stockedCount > 0 && (
              <ButtonBase type="button" data-pv="empty-switch-btn" onClick={onSwitchToStocked}>
                Browse {stockedCount} in-stock printings
              </ButtonBase>
            )}
          </div>
        )}
      </div>

      <div data-pv="step2-footer">
        <ButtonBase
          type="button"
          data-pv="gallery-cta"
          data-specific="true"
          onClick={() => openSelection("specific-printing")}
        >
          <span className="truncate">Open {printingLabel(shown)}</span>
          <ArrowUpRightIcon className="size-3.5 shrink-0" />
        </ButtonBase>
        {data.totalShopCount > shown.shopCount && (
          <ButtonBase
            type="button"
            data-pv="peek-all-link"
            onClick={() => openSelection("all-printings")}
          >
            All {data.totalShopCount}
          </ButtonBase>
        )}
      </div>
    </aside>
  );
}

export function VariantTabs({
  open,
  seed,
  recent,
  distance,
  autoFocusInput,
  initialDrilled,
  onDrillStateChange,
  onNavigate,
  onChooseOther,
  onAdvanced,
  onClose,
}: {
  open: boolean;
  seed: InitialPaletteSeed;
  recent: Recent[];
  distance: Distance;
  autoFocusInput: boolean;
  initialDrilled: { card: Suggestion; data: CardPrintingsResponse } | null;
  onDrillStateChange: (next: { card: Suggestion; data: CardPrintingsResponse } | null) => void;
  onNavigate: (selection: CardSelection) => void;
  onChooseOther: (r: Recent) => void;
  onAdvanced: () => void;
  onClose: () => void;
}) {
  const [drilledCard, setDrilledCard] = React.useState<{
    card: Suggestion;
    data: CardPrintingsResponse;
  } | null>(initialDrilled);
  const [drillQuery, setDrillQuery] = React.useState("");
  const [stockTab, setStockTab] = React.useState<StockTab>(() =>
    initialDrilled && initialDrilled.data.printings.some((p) => p.shopCount > 0)
      ? "stocked"
      : "unstocked",
  );
  const [gridIndex, setGridIndex] = React.useState(0);
  const drillInputRef = React.useRef<HTMLInputElement>(null);
  const tileRefs = React.useRef<(HTMLButtonElement | null)[]>([]);

  const enterDrill = React.useCallback(
    (card: Suggestion, data: CardPrintingsResponse) => {
      const next = { card, data };
      setDrilledCard(next);
      onDrillStateChange(next);
      setDrillQuery("");
      setStockTab(data.printings.some((p) => p.shopCount > 0) ? "stocked" : "unstocked");
      setGridIndex(0);
      requestAnimationFrame(() => drillInputRef.current?.focus({ preventScroll: true }));
    },
    [onDrillStateChange],
  );

  const exitDrill = React.useCallback(() => {
    setDrilledCard(null);
    onDrillStateChange(null);
    setDrillQuery("");
    setGridIndex(0);
  }, [onDrillStateChange]);

  const filteredPrintings = React.useMemo(
    () => (drilledCard ? filterPrintings(drilledCard.data.printings, drillQuery) : []),
    [drilledCard, drillQuery],
  );

  const stockedPrintings = React.useMemo(
    () => filteredPrintings.filter((p) => p.shopCount > 0),
    [filteredPrintings],
  );
  const unstockedPrintings = React.useMemo(
    () => filteredPrintings.filter((p) => p.shopCount === 0),
    [filteredPrintings],
  );

  const activePrintings = stockTab === "stocked" ? stockedPrintings : unstockedPrintings;
  const clampedIndex = Math.min(gridIndex, Math.max(0, activePrintings.length - 1));
  const highlightedPrinting: CardPrintingOption | null =
    drilledCard && activePrintings.length > 0 ? (activePrintings[clampedIndex] ?? null) : null;

  React.useEffect(() => {
    if (!drilledCard) return;
    tileRefs.current[clampedIndex]?.scrollIntoView({ block: "nearest" });
  }, [drilledCard, clampedIndex, stockTab]);

  const confirmSelection = React.useCallback(
    (printing: CardPrintingOption | null) => {
      if (!drilledCard) return;
      const rep = representativeOf(drilledCard.data);
      onNavigate({
        card: drilledCard.card,
        printing,
        displayPrinting: printing ?? rep,
        data: drilledCard.data,
        handoffMode: printing ? "specific-printing" : "all-printings",
        variant: "tabs",
      });
    },
    [drilledCard, onNavigate],
  );

  React.useEffect(() => {
    if (!open || !drilledCard) return;
    const onCaptureEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        exitDrill();
      }
    };
    document.addEventListener("keydown", onCaptureEsc, true);
    return () => document.removeEventListener("keydown", onCaptureEsc, true);
  }, [open, drilledCard, exitDrill]);

  const handlePaletteKeyDown = React.useCallback(
    (
      e: React.KeyboardEvent<HTMLDivElement>,
      ctx: {
        card: Suggestion | undefined;
        data: CardPrintingsResponse | null | undefined;
        inputFocused: boolean;
      },
    ) => {
      if (drilledCard) {
        const len = activePrintings.length;
        const editingText =
          document.activeElement === drillInputRef.current && drillQuery.length > 0;
        if (e.key === "Tab" && !e.shiftKey) {
          e.preventDefault();
          setStockTab((prev) => (prev === "stocked" ? "unstocked" : "stocked"));
          setGridIndex(0);
        } else if (e.key === "ArrowRight" && !editingText && len > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex([len], i, "right", GRID_COLS));
        } else if (e.key === "ArrowLeft" && !editingText && len > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex([len], i, "left", GRID_COLS));
        } else if (e.key === "ArrowDown" && len > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex([len], i, "down", GRID_COLS));
        } else if (e.key === "ArrowUp" && len > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex([len], i, "up", GRID_COLS));
        } else if (e.key === "Enter" && len > 0) {
          e.preventDefault();
          confirmSelection(highlightedPrinting);
        } else if (e.key === "Backspace" && drillQuery.length === 0) {
          e.preventDefault();
          exitDrill();
        }
        return;
      }

      if (
        e.key === "Tab" &&
        !e.shiftKey &&
        ctx.card &&
        ctx.data &&
        ctx.data.totalPrintingCount > 1
      ) {
        e.preventDefault();
        enterDrill(ctx.card, ctx.data);
      }
    },
    [
      drilledCard,
      activePrintings.length,
      drillQuery,
      confirmSelection,
      highlightedPrinting,
      exitDrill,
      enterDrill,
    ],
  );

  const handleOpenRow = React.useCallback(
    (card: Suggestion, data: CardPrintingsResponse | null) => {
      if (!data) return;
      onNavigate({
        card,
        printing: null,
        displayPrinting: representativeOf(data),
        data,
        handoffMode: "all-printings",
        variant: "tabs",
      });
    },
    [onNavigate],
  );

  const hints: HintItem[] = drilledCard
    ? [
        { keys: ["←", "↑", "↓", "→"], label: "Browse art" },
        { keys: ["Tab"], label: "Switch group" },
        {
          keys: ["Enter"],
          label: highlightedPrinting ? `Open ${printingLabel(highlightedPrinting)}` : "Open card",
        },
        { keys: ["Esc"], label: "Back" },
      ]
    : [
        { keys: ["↑", "↓"], label: "Move" },
        { keys: ["Tab"], label: "Browse art" },
        { keys: ["Enter"], label: "Open card" },
        { keys: ["Esc"], label: "Close" },
      ];

  const drillHeader = drilledCard ? (
    <div data-pv="drill-header">
      <ButtonBase
        type="button"
        data-pv="drill-back-btn"
        aria-label="Back to search results"
        onClick={exitDrill}
      >
        <ArrowLeftIcon className="size-3.5 shrink-0" />
        <span className="truncate font-heading text-sm font-medium text-foreground">
          {drilledCard.card.name}
        </span>
      </ButtonBase>
      <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />
      <Input
        ref={drillInputRef}
        value={drillQuery}
        onChange={(e) => {
          setDrillQuery(e.target.value);
          setGridIndex(0);
        }}
        placeholder="Filter by set or artist…"
        aria-label={`Filter printings of ${drilledCard.card.name}`}
        data-pv="drill-filter-input"
      />
      {drillQuery.length > 0 && (
        <ButtonBase
          type="button"
          aria-label="Clear art filter"
          data-pv="header-icon-btn"
          onClick={() => {
            setDrillQuery("");
            setGridIndex(0);
            drillInputRef.current?.focus({ preventScroll: true });
          }}
        >
          <XIcon className="size-4" />
        </ButtonBase>
      )}
    </div>
  ) : undefined;

  const otherTabCount =
    stockTab === "stocked" ? unstockedPrintings.length : stockedPrintings.length;

  const drillLeftBody = drilledCard ? (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div data-pv="tabs-strip">
        <div data-pv="filter-tabs" role="tablist" aria-label="Printing stock group">
          <ButtonBase
            type="button"
            role="tab"
            aria-selected={stockTab === "stocked"}
            data-pv="filter-tab"
            data-active={stockTab === "stocked" ? "true" : undefined}
            onClick={() => {
              setStockTab("stocked");
              setGridIndex(0);
            }}
          >
            <span data-pv="stock-dot" data-stocked="true" aria-hidden="true" />
            <span>In stock</span>
            <span className="tabular-nums opacity-75">{stockedPrintings.length}</span>
          </ButtonBase>
          <ButtonBase
            type="button"
            role="tab"
            aria-selected={stockTab === "unstocked"}
            data-pv="filter-tab"
            data-active={stockTab === "unstocked" ? "true" : undefined}
            onClick={() => {
              setStockTab("unstocked");
              setGridIndex(0);
            }}
          >
            <span data-pv="stock-dot" data-stocked="false" aria-hidden="true" />
            <span>Not in stock</span>
            <span className="tabular-nums opacity-75">{unstockedPrintings.length}</span>
          </ButtonBase>
        </div>
      </div>

      <div data-pv="visual-grid-wrap">
        {activePrintings.length > 0 ? (
          <div
            data-pv="visual-grid"
            role="listbox"
            aria-label={
              stockTab === "stocked"
                ? `In-stock printings of ${drilledCard.card.name}`
                : `Out-of-stock printings of ${drilledCard.card.name}`
            }
          >
            {activePrintings.map((p, idx) => {
              const isSelected = clampedIndex === idx;
              return (
                <ButtonBase
                  key={p.scryfallId}
                  ref={(el) => {
                    tileRefs.current[idx] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  data-pv="visual-tile"
                  data-selected={isSelected ? "true" : undefined}
                  onMouseEnter={() => setGridIndex(idx)}
                  onFocus={() => setGridIndex(idx)}
                  onClick={() => confirmSelection(p)}
                >
                  <div data-pv="visual-tile-art">
                    {p.thumb && (
                      <>
                        {/* Original Scryfall image keeps artist and copyright line intact. */}
                        {/* oxlint-disable-next-line next-plugin/no-img-element */}
                        <img
                          src={p.thumb}
                          alt={`${drilledCard.card.name} (${p.setName})`}
                          loading={idx >= 9 ? "lazy" : "eager"}
                          className="absolute inset-0 size-full object-contain"
                        />
                      </>
                    )}
                  </div>
                  <div data-pv="visual-tile-meta">
                    <span className="truncate text-xs font-medium uppercase tabular-nums">
                      {p.setCode} #{p.collectorNumber}
                    </span>
                    <span
                      data-pv="visual-tile-stock"
                      data-stocked={p.shopCount > 0 ? "true" : "false"}
                    >
                      {p.shopCount > 0 ? (
                        (p.lowestPrice ?? (
                          <>
                            <span data-pv="stock-dot" data-stocked="true" aria-hidden="true" />
                            {p.shopCount}
                          </>
                        ))
                      ) : (
                        <>
                          <span data-pv="stock-dot" data-stocked="false" aria-hidden="true" />0
                        </>
                      )}
                    </span>
                  </div>
                </ButtonBase>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
            <p className="text-sm text-muted-foreground">
              {drillQuery.trim()
                ? `No ${stockTab === "stocked" ? "in-stock" : "out-of-stock"} printings match "${drillQuery}".`
                : stockTab === "stocked"
                  ? "No printings in stock in this search area."
                  : "Every printing is in stock in this search area."}
            </p>
            {otherTabCount > 0 && (
              <ButtonBase
                type="button"
                data-pv="empty-switch-btn"
                onClick={() => {
                  setStockTab(stockTab === "stocked" ? "unstocked" : "stocked");
                  setGridIndex(0);
                }}
              >
                Show {otherTabCount} in {stockTab === "stocked" ? "Not in stock" : "In stock"}
              </ButtonBase>
            )}
          </div>
        )}
      </div>
    </div>
  ) : undefined;

  return (
    <PaletteShell
      open={open}
      seed={seed}
      recent={recent}
      distance={distance}
      autoFocusInput={autoFocusInput}
      paneSize="standard"
      hints={hints}
      overrideHeader={drillHeader}
      overrideLeftBody={drillLeftBody}
      onPaletteKeyDown={handlePaletteKeyDown}
      onOpenCardRow={handleOpenRow}
      onChooseOther={onChooseOther}
      onAdvanced={onAdvanced}
      onClose={onClose}
      renderCardPane={(ctx: CardPaneContext) =>
        drilledCard ? (
          <TabsShopPane
            card={drilledCard.card}
            data={drilledCard.data}
            distance={distance}
            printing={highlightedPrinting}
            stockedCount={stockedPrintings.length}
            onSwitchToStocked={() => {
              setStockTab("stocked");
              setGridIndex(0);
            }}
            onNavigate={onNavigate}
          />
        ) : (
          <Step1CardPane
            ctx={ctx}
            variant="tabs"
            onEnterDrill={() => {
              if (ctx.data) enterDrill(ctx.card, ctx.data);
            }}
            onNavigate={onNavigate}
          />
        )
      }
    />
  );
}
