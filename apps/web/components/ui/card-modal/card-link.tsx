"use client";

import type { MouseEvent, ReactNode } from "react";
import { preloadContent } from "./load-content";

type TileImage = Pick<HTMLImageElement, "complete" | "naturalWidth" | "src">;

let shownNames: ReadonlyMap<string, string> = new Map();

/** Records the card names currently rendered in the results grid so the modal shows them at once. */
export function setShownCardNames(cards: readonly { cardKey: string; name: string }[]) {
  shownNames = new Map(cards.map(({ cardKey, name }) => [cardKey, name]));
}

/** Looks up the name of a card already shown in the results grid behind the modal. */
export function shownCardName(cardKey: string) {
  return shownNames.get(cardKey);
}

/** True for an unmodified primary click that should open the card modal in place. */
export function isPlainClick(event: {
  defaultPrevented?: boolean;
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}) {
  return (
    !event.defaultPrevented &&
    (event.button === undefined || event.button === 0) &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

let warmed = false;
/** Starts loading the card modal's own code once a player shows they may open a card. */
export const warmModal = () => {
  if (warmed) return;
  warmed = true;
  void import("../card-modal").catch(() => {
    warmed = false;
  });
};

/**
 * Opens the card modal over the page. Only the address changes, so the search behind it isn't run
 * again. The modal reads `fromResults` to know that closing can go back, and shows `picture` until
 * its own large one is here.
 */
export function openCardLink(href: string, tile?: TileImage | null) {
  // One still on its way is fine, as the modal then waits for the same request. After a
  // failure, it would ask again.
  const failed = tile?.complete && tile.naturalWidth === 0;
  const picture = failed ? undefined : tile?.src;
  preloadContent();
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
      onPointerEnter={delegated ? undefined : warmModal}
      onFocus={delegated ? undefined : warmModal}
      onClick={onClick}
      // The link's ::after covers the result tile, so the whole tile opens the card.
      className="outline-none after:absolute after:-inset-px after:rounded-panel after:outline-offset-2 after:outline-border-strong focus-visible:after:outline-2"
    >
      {children}
    </a>
  );
}
