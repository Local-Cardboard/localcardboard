"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { Button } from "../button";
import { useDesktop } from "./use-media";

/** One height on wide windows, so the window stays put while printings load and change. */
export const body =
  "min-h-0 overflow-y-auto overscroll-contain scroll-pt-22 lg:grid lg:h-190 lg:grid-cols-[minmax(0,1fr)_420px] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden xl:grid-cols-[320px_minmax(0,1fr)_420px]";
/** Tall enough for the bar to stay stuck, so Next doesn't move when a printing has fewer shops or a longer credit. */
export const column =
  "grid min-h-[calc(100dvh-130px)] min-w-0 content-start gap-4 p-4 md:p-6 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:border-s lg:border-border";

export function Header({ children }: { children: ReactNode }) {
  const desktop = useDesktop();
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-4 py-3 md:px-6">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
      <Dialog.Close
        render={
          desktop ? <Button variant="quiet" className="-me-3" /> : <Button variant="secondary" />
        }
      >
        Close
      </Dialog.Close>
    </div>
  );
}
