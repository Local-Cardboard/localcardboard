"use client";

import type { MouseEvent, ReactNode } from "react";
import { cardDetailsParamsFromHref, prefetchCardDetails } from "../../../app/card-details/cache";
import { loadContent, loadModal } from "./load-content";

type TileImage = Pick<HTMLImageElement, "complete" | "naturalWidth" | "src"> &
  Partial<Pick<HTMLImageElement, "currentSrc" | "srcset" | "getAttribute">>;

type CardImageUrls = { grid?: string; display?: string };

let shownNames: ReadonlyMap<string, string> = new Map();
let shownImages: ReadonlyMap<string, CardImageUrls> = new Map();

const MAX_WARMED_IMAGES = 48;
const warmedByScope = new WeakMap<object, Set<string>>();
let fallbackWarmed: Set<string> | undefined;

function imageKey(cardKey: string, printingId?: string) {
  return `${cardKey}\0${printingId ?? ""}`;
}

function getWarmedSet(): Set<string> {
  const scope =
    typeof document !== "undefined" ? document : typeof window !== "undefined" ? window : undefined;
  if (!scope) return (fallbackWarmed ??= new Set());
  let set = warmedByScope.get(scope);
  if (!set) {
    set = new Set();
    warmedByScope.set(scope, set);
  }
  return set;
}

/** Records the card names currently rendered in the results grid so the modal shows them at once. */
export function setShownCardNames(cards: readonly { cardKey: string; name: string }[]) {
  shownNames = new Map(cards.map(({ cardKey, name }) => [cardKey, name]));
}

/** Records each rendered tile's `grid` and `display` image URLs without bloating the visible DOM. */
export function setShownCardImages(
  cards: readonly {
    cardKey: string;
    printing?: { id: string };
    image?: string;
    displayImage?: string;
  }[],
) {
  shownImages = new Map(
    cards.map(({ cardKey, printing, image, displayImage }) => [
      imageKey(cardKey, printing?.id),
      { grid: image, display: displayImage },
    ]),
  );
}

/** Looks up the name of a card already shown in the results grid behind the modal. */
export function shownCardName(cardKey: string) {
  return shownNames.get(cardKey);
}

/** Looks up the `grid` and `display` image URLs recorded for a card tile in the results grid. */
export function shownCardImages(cardKey: string, printingId?: string): CardImageUrls | undefined {
  return shownImages.get(imageKey(cardKey, printingId));
}

/**
 * Warms the modal hero image that this display will actually select:
 * `display` on 3x screens, or `grid` only if the tile hasn't already finished loading `grid`
 * (e.g. a 1x tile that loaded `thumb` via srcSet, or an incomplete lazy tile).
 */
export function warmHeroImage(urls: CardImageUrls | undefined, tile?: TileImage | null) {
  if (typeof Image === "undefined") return;
  const loadedSrc = tile?.currentSrc || tile?.src || tile?.getAttribute?.("src") || undefined;
  const grid = urls?.grid ?? (tile?.getAttribute?.("src") || tile?.src || undefined);
  const display = urls?.display;
  const highDpr = typeof window !== "undefined" && window.devicePixelRatio > 2;

  let target: string | undefined;
  if (highDpr && display) {
    target = display;
  } else if (grid) {
    const alreadyLoaded = Boolean(
      tile && tile.complete && tile.naturalWidth > 0 && loadedSrc === grid,
    );
    if (!alreadyLoaded) target = grid;
  }
  if (!target) return;

  const warmedSet = getWarmedSet();
  if (warmedSet.has(target)) return;
  warmedSet.add(target);
  while (warmedSet.size > MAX_WARMED_IMAGES) {
    const oldest = warmedSet.values().next().value;
    if (oldest === undefined) break;
    warmedSet.delete(oldest);
  }
  const url = target;
  const img = new Image();
  img.decoding = "async";
  img.onerror = () => {
    warmedSet.delete(url);
  };
  img.src = url;
}

/** True for an unmodified primary click that should open the card modal in place. */
export function isPlainClick(event: MouseEvent) {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/** Starts loading the card modal's own code once a player shows they may open a card. */
export const warmModal = () => {
  void loadModal();
};

/**
 * Opens the card modal over the page. Only the address changes, so the search behind it isn't run
 * again. The modal reads `fromResults` to know that closing can go back, and shows `picture` until
 * its own large one is here.
 */
export function openCardLink(href: string, tile?: TileImage | null) {
  // One still on its way is fine for a plain src, as the modal then waits for the same request.
  // For a responsive srcset image whose currentSrc hasn't resolved yet, omit picture so the modal
  // doesn't start a full grid download while a 1x tile is loading thumb. After a failure, it would
  // ask again.
  const failed = tile?.complete && tile.naturalWidth === 0;
  const responsive = Boolean(tile?.srcset || tile?.getAttribute?.("srcset"));
  const picture = failed ? undefined : tile?.currentSrc || (responsive ? undefined : tile?.src);
  warmModal();
  void loadContent();
  const params = cardDetailsParamsFromHref(href);
  if (params) prefetchCardDetails(params);
  history.pushState({ fromResults: true, picture }, "", href);
}

export function CardLink({
  href,
  delegated = false,
  children,
}: {
  href: string;
  /** True when an ancestor grid delegates clicks, avoiding per-tile click closures. */
  delegated?: boolean;
  children: ReactNode;
}) {
  const onClick = delegated
    ? undefined
    : (event: MouseEvent<HTMLAnchorElement>) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        const tile = event.currentTarget?.closest?.("article")?.querySelector?.("img");
        openCardLink(href, tile);
      };
  return (
    <a
      href={href}
      data-card-link=""
      onClick={onClick}
      // The link's ::after covers the result tile, so the whole tile opens the card.
    >
      {children}
    </a>
  );
}
