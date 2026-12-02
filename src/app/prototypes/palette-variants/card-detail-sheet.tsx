"use client";

import * as React from "react";
import { ArrowLeftIcon, CheckIcon, MapPinIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  formatAreaPhrase,
  formatCopies,
  formatFinish,
  formatShopPrice,
  printingLabel,
  shopNoun,
  slugifyCard,
} from "./data";
import type { CardSelection, Distance } from "./types";

export function CardDetailPreview({
  selection,
  distance,
  onBackToSearch,
}: {
  selection: CardSelection;
  distance: Distance;
  onBackToSearch: () => void;
}) {
  const [showAllPrintings, setShowAllPrintings] = React.useState(
    selection.handoffMode === "all-printings",
  );

  const { card, displayPrinting, data, handoffMode, selectedShopSlug } = selection;
  const slug = slugifyCard(card.name);
  const selectedShop = selectedShopSlug
    ? displayPrinting.shops.find((s) => s.slug === selectedShopSlug)
    : undefined;

  const queryParams = new URLSearchParams();
  if (handoffMode === "specific-printing" && !showAllPrintings) {
    queryParams.set("printing", `${displayPrinting.setCode}-${displayPrinting.collectorNumber}`);
    if (selectedShop) queryParams.set("shop", selectedShop.slug);
  }
  const routeUrl = queryParams.size > 0 ? `/cards/${slug}?${queryParams}` : `/cards/${slug}`;

  const shownShops = showAllPrintings ? data.allShops : displayPrinting.shops;
  const otherShopCount = Math.max(0, data.totalShopCount - displayPrinting.shopCount);

  return (
    <section
      aria-label="Card detail destination preview"
      data-pv="detail-stage"
      className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-5 py-6 sm:px-8 sm:py-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="outline" size="sm" onClick={onBackToSearch}>
            <ArrowLeftIcon className="size-3.5" />
            Back to search
          </Button>
          <div data-pv="detail-url" title={routeUrl}>
            <span className="truncate tabular-nums">{routeUrl}</span>
          </div>
        </div>
        <span data-pv="detail-handoff-tag">
          {handoffMode === "specific-printing" ? (
            <>
              <CheckIcon className="size-3" />
              {selectedShop
                ? `Arrived on ${printingLabel(displayPrinting)} · ${selectedShop.name}`
                : `Arrived with ${printingLabel(displayPrinting)} selected`}
            </>
          ) : (
            <>Arrived on all printings</>
          )}
        </span>
      </div>

      <div data-pv="detail-card">
        <div data-pv="detail-art-col">
          <div data-pv="card-frame">
            {displayPrinting.image && (
              <>
                {/* Original Scryfall image keeps artist and copyright line intact. */}
                {/* oxlint-disable-next-line next-plugin/no-img-element */}
                <img
                  src={displayPrinting.image}
                  alt={card.name}
                  className="absolute inset-0 size-full object-contain"
                />
              </>
            )}
          </div>
          <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              {displayPrinting.symbol && (
                <>
                  {/* Original Scryfall set symbol SVG. */}
                  {/* oxlint-disable-next-line next-plugin/no-img-element */}
                  <img src={displayPrinting.symbol} alt="" data-pv="set-symbol" />
                </>
              )}
              <span className="truncate">{displayPrinting.setName}</span>
            </span>
            <span className="tabular-nums">
              {printingLabel(displayPrinting)} · {displayPrinting.artist}
            </span>
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="font-heading text-2xl font-semibold text-foreground">{card.name}</h1>
            <p className="text-sm text-muted-foreground">{data.typeLine}</p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border py-2.5">
            <div className="flex items-center gap-2 text-sm">
              <span
                data-pv="stock-dot"
                data-stocked={shownShops.length > 0 ? "true" : "false"}
                aria-hidden="true"
              />
              <span className="font-medium text-foreground tabular-nums">
                {shownShops.length > 0
                  ? `${shopNoun(shownShops.length)} ${formatAreaPhrase(distance)}`
                  : `No shops ${formatAreaPhrase(distance)}`}
              </span>
              <span className="text-xs text-muted-foreground">
                {showAllPrintings ? "any printing" : `${printingLabel(displayPrinting)} only`}
              </span>
            </div>

            {handoffMode === "specific-printing" && (
              <div className="flex items-center gap-1.5">
                <Button
                  variant={!showAllPrintings ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setShowAllPrintings(false)}
                >
                  This printing ({displayPrinting.shopCount})
                </Button>
                <Button
                  variant={showAllPrintings ? "secondary" : "ghost"}
                  size="xs"
                  onClick={() => setShowAllPrintings(true)}
                >
                  All printings ({data.totalShopCount})
                </Button>
              </div>
            )}
          </div>

          {shownShops.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {shownShops.slice(0, 6).map((shop) => {
                const focused = !showAllPrintings && shop.slug === selectedShopSlug;
                return (
                  <li
                    key={shop.slug}
                    data-pv="detail-shop-row"
                    data-focused={focused ? "true" : undefined}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">{shop.name}</p>
                      <p className="flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
                        <MapPinIcon className="size-3 shrink-0" />
                        {shop.distanceMiles !== null ? `${shop.distanceMiles} mi` : "Listed shop"}
                        {` · ${formatCopies(shop.copies)}`}
                      </p>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-sm font-medium text-foreground">{formatShopPrice(shop)}</p>
                      <p className="text-xs text-muted-foreground">
                        {shop.finishes.map(formatFinish).join(", ")}
                      </p>
                    </div>
                  </li>
                );
              })}
              {shownShops.length > 6 && (
                <li className="px-1 text-xs text-muted-foreground tabular-nums">
                  +{shownShops.length - 6} more shops in stock
                </li>
              )}
            </ul>
          ) : (
            <div data-pv="detail-empty-stock">
              <p className="text-sm font-medium text-foreground">
                No counted shop has {printingLabel(displayPrinting)} in stock right now.
              </p>
              {otherShopCount > 0 ? (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <p className="text-xs text-muted-foreground">
                    {shopNoun(otherShopCount)} near Tulsa have other printings of {card.name}.
                  </p>
                  <Button variant="secondary" size="xs" onClick={() => setShowAllPrintings(true)}>
                    Show all {data.totalShopCount} shops
                  </Button>
                </div>
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">
                  Try widening your search area in the top-right corner.
                </p>
              )}
            </div>
          )}

          <div className="mt-auto flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
            <span>Simulated Card Detail screen to test the search palette handoff.</span>
            <Button variant="ghost" size="xs" onClick={onBackToSearch}>
              <SearchIcon className="size-3" />
              Search again
            </Button>
          </div>
        </div>
      </div>
    </section>
  );
}
