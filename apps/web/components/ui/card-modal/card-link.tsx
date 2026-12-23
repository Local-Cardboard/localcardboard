"use client";

import Link from "next/link";
import type { ReactNode } from "react";

/**
 * Opens the card modal over the page. Only the address changes, so the search behind it isn't run
 * again. The modal reads `fromResults` to know that closing can go back.
 */
export function CardLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link
      href={href}
      prefetch={false}
      onNavigate={(event) => {
        event.preventDefault();
        history.pushState({ fromResults: true }, "", href);
      }}
      // The link's ::after covers the result tile, so the whole tile opens the card.
      className="outline-none after:absolute after:-inset-px after:rounded-panel after:outline-offset-2 after:outline-border-strong focus-visible:after:outline-2"
    >
      {children}
    </Link>
  );
}
