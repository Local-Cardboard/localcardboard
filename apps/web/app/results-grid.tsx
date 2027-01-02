"use client";

import type { FocusEvent, MouseEvent, PointerEvent, TouchEvent } from "react";
import { useEffect, useRef } from "react";
import {
  isPlainClick,
  openCardLink,
  setShownCardImages,
  setShownCardNames,
  shownCardImages,
  warmHeroImage,
  warmModal,
} from "../components/ui/card-modal/card-link";
import { loadContent } from "../components/ui/card-modal/load-content";
import { ResultTile } from "../components/ui/result-tile";
import type { ShopPrice } from "../components/ui/shop-prices";
import {
  cancelSpeculativeCardDetails,
  cardDetailsParamsFromHref,
  prefetchCardDetails,
} from "./card-details/cache";

export type GridCard = {
  cardKey: string;
  name: string;
  printing?: { id: string; label: string };
  image?: string;
  thumb?: string;
  displayImage?: string;
  prices: ShopPrice[];
};

type NetworkInformation = {
  saveData?: boolean;
  effectiveType?: string;
};

/** Tiles above the fold on every screen; their card images preload at high priority. */
const HIGH_PRIORITY_TILES = 2;

/** Hover/focus dwell before speculative prefetching, so fast mouse sweeps issue 0 wasted requests. */
const PREFETCH_DWELL_MS = 65;

function cardLinkFrom(target: EventTarget | null) {
  return target && "closest" in target
    ? (target as Element).closest<HTMLAnchorElement>("a[data-card-link]")
    : null;
}

function prefersReducedData(): boolean {
  if (typeof navigator === "undefined") return false;
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;
  if (!connection) return false;
  return (
    Boolean(connection.saveData) ||
    connection.effectiveType === "slow-2g" ||
    connection.effectiveType === "2g"
  );
}

/**
 * Single client boundary for the results grid: delegates clicks, modal bundle preloading, and
 * dwell-debounced card/hero prefetching across all result tiles with one set of handlers.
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
  const dwellTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dwellLink = useRef<HTMLAnchorElement | null>(null);
  /** The tile whose unclaimed speculative prefetch is active, if any. */
  const speculativeLink = useRef<HTMLAnchorElement | null>(null);
  /** A tile just clicked to open a modal, protected from blur/pointerout before the modal joins. */
  const openedLink = useRef<HTMLAnchorElement | null>(null);

  const cancelDwell = () => {
    if (dwellTimer.current !== undefined) {
      clearTimeout(dwellTimer.current);
      dwellTimer.current = undefined;
    }
    dwellLink.current = null;
  };

  const cancelUnclaimedFor = (link: HTMLAnchorElement | null) => {
    if (!link || link === openedLink.current) return;
    if (speculativeLink.current === link) speculativeLink.current = null;
    const href = link.getAttribute("href");
    if (!href) return;
    const params = cardDetailsParamsFromHref(href, mode);
    if (params) cancelSpeculativeCardDetails(params);
  };

  useEffect(() => {
    setShownCardNames(cards);
    setShownCardImages(cards);
    return () => {
      cancelDwell();
      cancelUnclaimedFor(speculativeLink.current);
      speculativeLink.current = null;
      openedLink.current = null;
    };
  }, [cards]);

  const prefetchLink = (link: HTMLAnchorElement, warmImage: boolean) => {
    const href = link.getAttribute("href");
    if (!href) return;
    const params = cardDetailsParamsFromHref(href, mode);
    if (!params) return;
    if (speculativeLink.current && speculativeLink.current !== link) {
      cancelUnclaimedFor(speculativeLink.current);
    }
    speculativeLink.current = link;
    prefetchCardDetails(params);
    if (warmImage) {
      const tile = link.closest("article")?.querySelector("img");
      warmHeroImage(shownCardImages(params.card, params.printing), tile);
    }
  };

  const scheduleDwell = (link: HTMLAnchorElement) => {
    warmModal();
    void loadContent();
    if (openedLink.current === link) openedLink.current = null;
    if (speculativeLink.current && speculativeLink.current !== link) {
      cancelUnclaimedFor(speculativeLink.current);
    }
    if (prefersReducedData()) return;
    if (dwellLink.current === link && dwellTimer.current !== undefined) return;
    cancelDwell();
    dwellLink.current = link;
    dwellTimer.current = setTimeout(() => {
      dwellTimer.current = undefined;
      dwellLink.current = null;
      prefetchLink(link, true);
    }, PREFETCH_DWELL_MS);
  };

  const leaveTile = (link: HTMLAnchorElement, relatedTarget: EventTarget | null) => {
    if (cardLinkFrom(relatedTarget) === link) return;
    if (dwellLink.current === link) cancelDwell();
    if (speculativeLink.current === link) cancelUnclaimedFor(link);
  };

  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!isPlainClick(event)) return;
    const link = cardLinkFrom(event.target);
    const href = link?.getAttribute("href");
    if (!link || !href) return;
    cancelDwell();
    openedLink.current = link;
    if (speculativeLink.current === link) speculativeLink.current = null;
    event.preventDefault();
    const tile = link.closest("article")?.querySelector("img");
    openCardLink(href, tile);
  };

  const onPointerOver = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const link = cardLinkFrom(event.target);
    if (!link) return;
    scheduleDwell(link);
  };

  const onPointerOut = (event: PointerEvent<HTMLDivElement>) => {
    const link = cardLinkFrom(event.target);
    if (!link) return;
    leaveTile(link, event.relatedTarget);
  };

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const link = cardLinkFrom(event.target);
    if (!link) return;
    scheduleDwell(link);
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const link = cardLinkFrom(event.target);
    if (!link) return;
    leaveTile(link, event.relatedTarget);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    // Only prefetch on non-touch primary press; touch contact may be a scroll swipe, so wait for
    // a confirmed tap instead of spending card-read slots or downloading display images.
    if (
      (event.pointerType !== "mouse" && event.pointerType !== "pen") ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const link = cardLinkFrom(event.target);
    if (!link) return;
    cancelDwell();
    if (openedLink.current === link) openedLink.current = null;
    warmModal();
    void loadContent();
    prefetchLink(link, !prefersReducedData());
  };

  const onTouchStart = (event: TouchEvent<HTMLDivElement>) => {
    if (!cardLinkFrom(event.target)) return;
    cancelDwell();
    // Warm the modal JS bundle once on touch contact without firing speculative data/image fetches.
    warmModal();
    void loadContent();
  };

  return (
    <div
      onClick={onClick}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onPointerDown={onPointerDown}
      onTouchStart={onTouchStart}
      onFocus={onFocus}
      onBlur={onBlur}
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
