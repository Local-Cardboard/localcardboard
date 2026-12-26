"use client";

import type { FocusEvent, MouseEvent, PointerEvent, TouchEvent } from "react";
import { useEffect } from "react";
import {
  isPlainClick,
  openCardLink,
  setShownCardNames,
  warmModal,
} from "../components/ui/card-modal/card-link";
import { preloadContent } from "../components/ui/card-modal/load-content";
import { ResultTile } from "../components/ui/result-tile";
import type { ShopPrice } from "../components/ui/shop-prices";

export type GridCard = {
  cardKey: string;
  name: string;
  printing?: { id: string; label: string };
  image?: string;
  prices: ShopPrice[];
};

function cardLinkFrom(target: EventTarget | null): HTMLAnchorElement | null {
  return (
    (target as { closest?: (selector: string) => HTMLAnchorElement | null } | null)?.closest?.(
      "a[data-card-link]",
    ) ?? null
  );
}

/**
 * Single client boundary for the results grid: delegates clicks and modal bundle preloading across
 * all result tiles with one set of handlers instead of per-tile hooks and links.
 */
export function ResultsGrid({
  cards,
  query,
  mode,
}: {
  cards: GridCard[];
  query?: string;
  mode: "live" | "mock";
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
    preloadContent();
  };

  return (
    <div
      onClick={onClick}
      onPointerOver={onIntent}
      onTouchStart={onIntent}
      onFocus={onIntent}
      className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5"
    >
      {cards.map(({ cardKey, name, printing, image, prices }, index) => (
        <ResultTile
          key={printing?.id ?? cardKey}
          name={name}
          printing={printing?.label}
          image={image}
          first={index < 2}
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
