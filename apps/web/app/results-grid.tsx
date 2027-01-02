"use client";

import type { FocusEvent, MouseEvent, PointerEvent, TouchEvent } from "react";
import { useEffect } from "react";
import {
  isPlainClick,
  openCardLink,
  setShownCardNames,
  warmModal,
} from "../components/ui/card-modal/card-link";
import { loadContent } from "../components/ui/card-modal/load-content";
import { ResultTile } from "../components/ui/result-tile";
import type { ShopPrice } from "../components/ui/shop-prices";

export type GridCard = {
  cardKey: string;
  name: string;
  printing?: { id: string; label: string };
  image?: string;
  thumb?: string;
  prices: ShopPrice[];
};

/** Tiles above the fold on every screen; their card images preload at high priority. */
const HIGH_PRIORITY_TILES = 2;

function cardLinkFrom(target: EventTarget) {
  return (target as Element).closest<HTMLAnchorElement>("a[data-card-link]");
}

/**
 * Single client boundary for the results grid: delegates clicks and modal bundle preloading across
 * all result tiles with one set of handlers instead of per-tile hooks and links.
 */
export function ResultsGrid({
  cards,
  query,
  mode,
  background = false,
}: {
  cards: GridCard[];
  query?: string;
  mode: "live" | "mock";
  /** True when a shared card modal opens over the grid, so background tiles don't compete with it. */
  background?: boolean;
}) {
  useEffect(() => {
    setShownCardNames(cards);
  }, [cards]);

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!isPlainClick(event)) return;
    const link = cardLinkFrom(event.target);
    const href = link?.getAttribute("href");
    if (!link || !href) return;
    event.preventDefault();
    const tile = link.closest("article")?.querySelector("img");
    openCardLink(href, tile);
  };

  const onIntent = (
    event: PointerEvent<HTMLDivElement> | FocusEvent<HTMLDivElement> | TouchEvent<HTMLDivElement>,
  ) => {
    if (!cardLinkFrom(event.target)) return;
    warmModal();
    void loadContent();
  };

  return (
    <div
      onClick={onClick}
      onPointerOver={onIntent}
      onTouchStart={onIntent}
      onFocus={onIntent}
      data-results=""
    >
      {cards.map(({ cardKey, name, printing, image, thumb, prices }, index) => (
        <ResultTile
          key={printing?.id ?? cardKey}
          name={name}
          printing={printing?.label}
          image={image}
          thumb={thumb}
          first={!background && index < HIGH_PRIORITY_TILES}
          delegated
          href={`/?${new URLSearchParams({
            ...(query !== undefined && { q: query }),
            mode,
            card: cardKey,
            ...(printing && { printing: printing.id }),
          })}`}
          prices={prices}
        />
      ))}
    </div>
  );
}
