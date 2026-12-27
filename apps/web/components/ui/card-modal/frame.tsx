"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { Button } from "../button";
import { useDesktop } from "./use-media";

/** Below 64rem, everything is in one column that scrolls. */
export const body = "min-h-0 overflow-y-auto overscroll-contain scroll-pt-22";
/** Tall enough for the bar to stay stuck, so Next doesn't move when a printing has fewer shops or a longer credit. */
export const column = "grid min-h-[calc(100dvh-130px)] min-w-0 content-start gap-4 p-4 md:p-6";

function Close({ className }: { className: string }) {
  const desktop = useDesktop();
  return (
    <Dialog.Close
      render={
        desktop ? <Button variant="quiet" className={className} /> : <Button variant="secondary" />
      }
    >
      Close
    </Dialog.Close>
  );
}

export function Header({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-4 py-3 md:px-6">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
      <Close className="-me-3" />
    </div>
  );
}

export function Title({ children }: { children: ReactNode }) {
  return (
    <Dialog.Title className="min-w-0 font-title text-title text-balance wrap-anywhere">
      {children}
    </Dialog.Title>
  );
}

/** The card's name in `Beside`, with what goes next to it. */
export const NameRow = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
);

/** From 64rem, the card on the left at full height, and its printings and details on the right. */
export function Beside({
  card,
  printings,
  children,
}: {
  card: ReactNode;
  printings?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="grid min-h-0 grow grid-cols-[404px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
      <div className="flex overflow-y-auto overscroll-contain px-8 py-4">
        {/* Unlike centering, auto margins keep the top in reach when a short window cuts this off. */}
        <div className="my-auto grid w-full justify-items-center">{card}</div>
      </div>
      <div className="flex min-h-0 flex-col border-s border-border">
        <div className="flex min-h-19.5 shrink-0 items-center gap-2 border-b border-border px-3 py-2">
          {printings}
          <Close className="ms-auto" />
        </div>
        <div className="min-h-0 grow overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
}
