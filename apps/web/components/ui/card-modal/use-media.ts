"use client";

import { useSyncExternalStore } from "react";

export function useMedia(query: string) {
  return useSyncExternalStore(
    (changed) => {
      const media = matchMedia(query);
      media.addEventListener("change", changed);
      return () => media.removeEventListener("change", changed);
    },
    () => matchMedia(query).matches,
    () => false,
  );
}

/** Wide enough for the card's details to sit beside it, where the card modal's buttons are quiet. */
export const useDesktop = () => useMedia("(min-width: 64rem)");
