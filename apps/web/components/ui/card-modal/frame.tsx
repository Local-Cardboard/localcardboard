"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { Button } from "../button";

/** The large card image. Beside its details from 64rem, and above them on narrower windows. */
export const cardWidth = "w-50 md:w-65 lg:w-100";

function Close({ className }: { className?: string }) {
  return (
    <Dialog.Close render={<Button variant="quiet" className={className} />}>Close</Dialog.Close>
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
    <Dialog.Title className="inline min-w-0 font-title text-title text-balance wrap-anywhere lg:text-name">
      {children}
    </Dialog.Title>
  );
}

/**
 * The card's name over everything else, then its printing, card image and details. Those are one
 * column that scrolls under the name. From 64rem the card image has its own column, and only the
 * details scroll.
 */
export function Layout({
  title,
  action,
  printings,
  card,
  children,
}: {
  title: ReactNode;
  action?: ReactNode;
  printings: ReactNode;
  card: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 grow flex-col lg:grid lg:grid-cols-[448px_minmax(0,1fr)] lg:grid-rows-[auto_auto_minmax(0,1fr)]">
      <div className="flex shrink-0 items-start border-b border-border py-2 ps-4 pe-1 md:ps-6 md:pe-3 lg:col-start-2 lg:row-start-1 lg:border-b-0 lg:pt-3">
        <div className="me-auto flex min-h-11 min-w-0 items-center">
          {/* One run of text, so a mana cost follows the last word of a name that wraps. */}
          <div className="min-w-0 font-title text-title text-balance lg:text-name">{title}</div>
        </div>
        {action}
        <Close />
      </div>
      <div className="min-h-0 grow overflow-y-auto overscroll-contain lg:contents">
        <div className="px-4 pt-2 md:px-6 lg:col-start-2 lg:row-start-2 lg:pt-1">{printings}</div>
        <div className="px-4 pt-2 md:px-6 lg:col-start-1 lg:row-span-3 lg:row-start-1 lg:overflow-y-auto lg:overscroll-contain lg:py-6">
          <div className="grid justify-items-center">{card}</div>
        </div>
        <div className="flex flex-col lg:col-start-2 lg:row-start-3 lg:overflow-y-auto lg:overscroll-contain">
          {children}
        </div>
      </div>
    </div>
  );
}
