"use client";

import { type ReactNode, Suspense, useState } from "react";

/**
 * Streams its content behind a fallback, unless the content was ready with the page. Keeps the
 * first render's choice, as changing it would replace the results on screen: closing a card
 * renders the page again, and that search can take longer or shorter than the first.
 */
export function Wait({
  ready,
  fallback,
  children,
}: {
  ready: boolean;
  fallback: ReactNode;
  children: ReactNode;
}) {
  const [whole] = useState(ready);
  return whole ? children : <Suspense fallback={fallback}>{children}</Suspense>;
}
