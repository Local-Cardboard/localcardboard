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
  prices: ShopPrice[];
};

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
