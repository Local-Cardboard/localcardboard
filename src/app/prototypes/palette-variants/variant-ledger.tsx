"use client";

import * as React from "react";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  MapPinIcon,
  XIcon,
} from "lucide-react";
import { ButtonBase } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Suggestion } from "@/lib/search/suggest-types";
import {
  filterPrintings,
  formatAreaPhrase,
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

function LedgerShopPane({
  card,
  data,
  distance,
  printing,
  onNavigate,
}: {
  card: Suggestion;
  data: CardPrintingsResponse;
  distance: Distance;
  printing: CardPrintingOption | null;
  onNavigate: (selection: CardSelection) => void;
}) {
  const shown = printing ?? representativeOf(data);

  const openSelection = (mode: "all-printings" | "specific-printing") => {
    const specific = mode === "specific-printing" && printing !== null;
    onNavigate({
      card,
      printing: specific ? printing : null,
      displayPrinting: shown,
      data,
      handoffMode: specific ? "specific-printing" : "all-printings",
      variant: "ledger",
    });
  };

  const finishes = [...new Set(shown.shops.flatMap((shop) => shop.finishes).map(formatFinish))];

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
            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground tabular-nums">
              <span>{printingLabel(shown)}</span>
              <span>·</span>
              <span>{formatReleaseYear(shown.releasedAt)}</span>
              {finishes.length > 0 && (
                <>
                  <span>·</span>
                  <span>{finishes.join(", ")}</span>
                </>
              )}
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
            {shown.shopCount > 0 ? `${shopNoun(shown.shopCount)} in stock` : "Not in stock"}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatShortArea(distance)}
          </span>
        </div>

        {shown.shops.length > 0 ? (
          <ul data-pv="ledger-list">
            {shown.shops.map((shop) => (
              <li key={shop.slug} data-pv="ledger-row">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-foreground" title={shop.name}>
                    {shop.name}
                  </p>
                  <p className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                    <MapPinIcon className="size-2.5 shrink-0" />
                    <span>
                      {shop.distanceMiles !== null ? `${shop.distanceMiles} mi` : "Listed"}
                    </span>
                    <span>·</span>
                    <span>{formatCopies(shop.copies)}</span>
                  </p>
                </div>
                <span data-pv="shop-price" data-unpriced={shop.lowestPrice ? undefined : "true"}>
                  {formatShopPrice(shop)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div data-pv="step2-empty-stock">
            <p className="text-xs font-medium text-foreground">
              No counted shop has {printingLabel(shown)} {formatAreaPhrase(distance)}.
            </p>
            {data.totalShopCount > 0 ? (
              <p className="mt-1 text-xs text-muted-foreground">
                {shopNoun(data.totalShopCount)} have other printings of {card.name}.
              </p>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                Try widening your search area in the top-right corner.
              </p>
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

export function VariantLedger({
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
  const [gridIndex, setGridIndex] = React.useState(0);
  const drillInputRef = React.useRef<HTMLInputElement>(null);
  const tileRefs = React.useRef<(HTMLButtonElement | null)[]>([]);
  const stockedHeadingRef = React.useRef<HTMLDivElement>(null);
  const unstockedHeadingRef = React.useRef<HTMLDivElement>(null);

  const enterDrill = React.useCallback(
    (card: Suggestion, data: CardPrintingsResponse) => {
      const next = { card, data };
      setDrilledCard(next);
      onDrillStateChange(next);
      setDrillQuery("");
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
  const orderedPrintings = React.useMemo(
    () => [...stockedPrintings, ...unstockedPrintings],
    [stockedPrintings, unstockedPrintings],
  );

  const clampedIndex = Math.min(gridIndex, Math.max(0, orderedPrintings.length - 1));
  const highlightedPrinting: CardPrintingOption | null =
    drilledCard && orderedPrintings.length > 0 ? (orderedPrintings[clampedIndex] ?? null) : null;

  React.useEffect(() => {
    if (!drilledCard) return;
    tileRefs.current[clampedIndex]?.scrollIntoView({ block: "nearest" });
  }, [drilledCard, clampedIndex]);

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
        variant: "ledger",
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
        const sectionLengths = [stockedPrintings.length, unstockedPrintings.length];
        const editingText =
          document.activeElement === drillInputRef.current && drillQuery.length > 0;
        if (e.key === "ArrowRight" && !editingText && orderedPrintings.length > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex(sectionLengths, i, "right", GRID_COLS));
        } else if (e.key === "ArrowLeft" && !editingText && orderedPrintings.length > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex(sectionLengths, i, "left", GRID_COLS));
        } else if (e.key === "ArrowDown" && orderedPrintings.length > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex(sectionLengths, i, "down", GRID_COLS));
        } else if (e.key === "ArrowUp" && orderedPrintings.length > 0) {
          e.preventDefault();
          setGridIndex((i) => moveSectionedGridIndex(sectionLengths, i, "up", GRID_COLS));
        } else if (e.key === "Enter" && orderedPrintings.length > 0) {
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
      stockedPrintings.length,
      unstockedPrintings.length,
      orderedPrintings.length,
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
        variant: "ledger",
      });
    },
    [onNavigate],
  );

  const hints: HintItem[] = drilledCard
    ? [
        { keys: ["←", "↑", "↓", "→"], label: "Browse art" },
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

  const renderTile = (p: CardPrintingOption, flatIdx: number) => {
    const isSelected = clampedIndex === flatIdx;
    return (
      <ButtonBase
        key={p.scryfallId}
        ref={(el) => {
          tileRefs.current[flatIdx] = el;
        }}
        type="button"
        role="option"
        aria-selected={isSelected}
        data-pv="visual-tile"
        data-selected={isSelected ? "true" : undefined}
        onMouseEnter={() => setGridIndex(flatIdx)}
        onFocus={() => setGridIndex(flatIdx)}
        onClick={() => confirmSelection(p)}
      >
        <div data-pv="visual-tile-art">
          {p.thumb && (
            <>
              {/* Original Scryfall image keeps artist and copyright line intact. */}
              {/* oxlint-disable-next-line next-plugin/no-img-element */}
              <img
                src={p.thumb}
                alt={`${drilledCard?.card.name ?? ""} (${p.setName})`}
                loading={flatIdx >= 9 ? "lazy" : "eager"}
                className="absolute inset-0 size-full object-contain"
              />
            </>
          )}
        </div>
        <div data-pv="visual-tile-meta">
          <span className="truncate text-xs font-medium uppercase tabular-nums">
            {p.setCode} #{p.collectorNumber}
          </span>
          <span data-pv="visual-tile-stock" data-stocked={p.shopCount > 0 ? "true" : "false"}>
            <span
              data-pv="stock-dot"
              data-stocked={p.shopCount > 0 ? "true" : "false"}
              aria-hidden="true"
            />
            {p.shopCount}
          </span>
        </div>
      </ButtonBase>
    );
  };

  const drillLeftBody = drilledCard ? (
    <div data-pv="visual-grid-wrap">
      {orderedPrintings.length > 0 ? (
        <div
          className="flex flex-col gap-3"
          role="listbox"
          aria-label={`Printings of ${drilledCard.card.name}`}
        >
          {stockedPrintings.length > 0 && (
            <section aria-label="In stock printings">
              <div ref={stockedHeadingRef} data-pv="group-heading-row">
                <span className="flex items-center gap-1.5 text-xs font-medium text-foreground tabular-nums">
                  <span data-pv="stock-dot" data-stocked="true" aria-hidden="true" />
                  In stock · {stockedPrintings.length}
                </span>
                {unstockedPrintings.length > 0 && (
                  <ButtonBase
                    type="button"
                    data-pv="group-jump-btn"
                    onClick={() => {
                      setGridIndex(stockedPrintings.length);
                      unstockedHeadingRef.current?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <span>{unstockedPrintings.length} not in stock</span>
                    <ArrowDownIcon className="size-3" />
                  </ButtonBase>
                )}
              </div>
              <div data-pv="visual-grid">
                {stockedPrintings.map((p, idx) => renderTile(p, idx))}
              </div>
            </section>
          )}

          {unstockedPrintings.length > 0 && (
            <section
              aria-label="Not in stock printings"
              data-pv={stockedPrintings.length > 0 ? "unstocked-section" : undefined}
            >
              <div ref={unstockedHeadingRef} data-pv="group-heading-row">
                <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground tabular-nums">
                  <span data-pv="stock-dot" data-stocked="false" aria-hidden="true" />
                  Not in stock · {unstockedPrintings.length}
                </span>
                {stockedPrintings.length > 0 && (
                  <ButtonBase
                    type="button"
                    data-pv="group-jump-btn"
                    onClick={() => {
                      setGridIndex(0);
                      stockedHeadingRef.current?.scrollIntoView({ block: "start" });
                    }}
                  >
                    <span>Back to in stock</span>
                    <ArrowUpIcon className="size-3" />
                  </ButtonBase>
                )}
              </div>
              <div data-pv="visual-grid">
                {unstockedPrintings.map((p, idx) => renderTile(p, stockedPrintings.length + idx))}
              </div>
            </section>
          )}
        </div>
      ) : (
        <p className="px-3 py-8 text-center text-sm text-muted-foreground">
          No printings match &ldquo;{drillQuery}&rdquo;.
        </p>
      )}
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
          <LedgerShopPane
            card={drilledCard.card}
            data={drilledCard.data}
            distance={distance}
            printing={highlightedPrinting}
            onNavigate={onNavigate}
          />
        ) : (
          <Step1CardPane
            ctx={ctx}
            variant="ledger"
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
