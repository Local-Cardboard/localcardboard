"use client";

import { ChevronRightIcon, Grid2x2Icon } from "lucide-react";
import { Button, ButtonBase } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { formatShortArea, representativeOf, shopNoun } from "./data";
import type { CardPaneContext } from "./palette-shell";
import type { CardSelection, VariantId } from "./types";

export function Step1CardPane({
  ctx,
  variant,
  onEnterDrill,
  onNavigate,
}: {
  ctx: CardPaneContext;
  variant: VariantId;
  onEnterDrill: () => void;
  onNavigate: (selection: CardSelection) => void;
}) {
  const { card, data, distance } = ctx;

  if (!data) {
    return (
      <aside data-pv="pane">
        <div data-pv="card-frame" />
        {ctx.failed ? (
          <div className="flex flex-col items-start gap-2">
            <p className="text-xs text-muted-foreground">Printings didn’t load.</p>
            <Button variant="outline" size="sm" onClick={ctx.retry}>
              Try again
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div data-pv="skeleton-line" data-width="long" />
            <div data-pv="skeleton-line" data-width="short" />
          </div>
        )}
      </aside>
    );
  }

  const shown = representativeOf(data);

  return (
    <aside data-pv="pane">
      <div data-pv="whisper-top">
        <ButtonBase
          type="button"
          data-pv="card-click"
          aria-label={`Open ${card.name}`}
          onClick={() =>
            onNavigate({
              card,
              printing: null,
              displayPrinting: shown,
              data,
              handoffMode: "all-printings",
              variant,
            })
          }
        >
          <div data-pv="card-frame">
            {shown.image && (
              <>
                {/* Original Scryfall image keeps artist and copyright line intact. */}
                {/* oxlint-disable-next-line next-plugin/no-img-element */}
                <img
                  key={shown.scryfallId}
                  src={shown.image}
                  alt={card.name}
                  className="absolute inset-0 size-full object-contain"
                />
              </>
            )}
          </div>
        </ButtonBase>

        <div data-pv="drill-meta">
          <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
            {shown.symbol && (
              <>
                {/* Original Scryfall set symbol SVG. */}
                {/* oxlint-disable-next-line next-plugin/no-img-element */}
                <img src={shown.symbol} alt="" data-pv="set-symbol" />
              </>
            )}
            <span className="truncate">{shown.setName}</span>
            <span className="shrink-0 text-muted-foreground uppercase">{shown.setCode}</span>
          </p>
          <p data-pv="artist-line" title={shown.artist}>
            {shown.artist}
          </p>
        </div>
      </div>

      <div data-pv="drill-footer">
        <div className="flex items-center gap-1.5 text-xs">
          <span
            data-pv="stock-dot"
            data-stocked={data.totalShopCount > 0 ? "true" : "false"}
            aria-hidden="true"
          />
          <span className="truncate font-medium text-foreground tabular-nums">
            {data.totalShopCount > 0
              ? `${shopNoun(data.totalShopCount)} near Tulsa`
              : `Not in stock · ${formatShortArea(distance)}`}
          </span>
        </div>

        {data.totalPrintingCount > 1 && (
          <ButtonBase type="button" data-pv="drill-trigger" onClick={onEnterDrill}>
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <Grid2x2Icon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">Browse art ({data.totalPrintingCount})</span>
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Tab</Kbd>
              <ChevronRightIcon className="size-3.5 text-muted-foreground" />
            </span>
          </ButtonBase>
        )}
      </div>
    </aside>
  );
}
