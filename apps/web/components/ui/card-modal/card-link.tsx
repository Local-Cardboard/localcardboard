"use client";

import Link from "next/link";
import type { ReactNode, RefObject } from "react";

let warmed = false;
const warmModal = () => {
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
export function CardLink({
  href,
  image,
  children,
}: {
  href: string;
  /** The result tile's card image. */
  image?: RefObject<HTMLImageElement | null>;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      onPointerEnter={warmModal}
      onFocus={warmModal}
      onNavigate={(event) => {
        event.preventDefault();
        const tile = image?.current;
        // One still on its way is fine, as the modal then waits for the same request. After a
        // failure, it would ask again.
        const failed = tile?.complete && tile.naturalWidth === 0;
        const picture = failed ? undefined : tile?.src;
        history.pushState({ fromResults: true, picture }, "", href);
      }}
      // The link's ::after covers the result tile, so the whole tile opens the card.
      className="outline-none after:absolute after:-inset-px after:rounded-panel after:outline-offset-2 after:outline-border-strong focus-visible:after:outline-2"
    >
      {children}
    </Link>
  );
}
