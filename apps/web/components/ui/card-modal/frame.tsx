"use client";

import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { Button } from "../button";

/** The large card image. Beside its details from 64rem, and above them on narrower windows. */
export const cardWidth = "w-50 md:w-65 lg:w-85";

function Close({ className }: { className: string }) {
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
    <Dialog.Title className="min-w-0 font-title text-title text-balance wrap-anywhere">
      {children}
    </Dialog.Title>
  );
}

/** The card's name and mana cost. A name of several lines keeps `action` beside it. */
export const NameRow = ({ children, action }: { children: ReactNode; action?: ReactNode }) => (
  <div className="flex items-start gap-3">
    <div className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
    {action}
  </div>
);

/**
 * The printings and Close over the card and its details. Those are one column that scrolls under
 * them, or side by side from 64rem, each scrolling on its own.
 */
export function Layout({
  printings,
  card,
  children,
}: {
  printings?: ReactNode;
  card: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="min-h-0 grow scroll-pt-19.5 overflow-y-auto overscroll-contain lg:grid lg:grid-cols-[380px_minmax(0,1fr)] lg:grid-rows-[auto_minmax(0,1fr)] lg:overflow-hidden">
      <div className="sticky top-0 z-2 flex h-19.5 items-center gap-2 border-b border-border bg-surface-raised ps-4 pe-2 md:ps-6 md:pe-3 lg:static lg:col-start-2 lg:border-s">
        {printings}
        <Close className="ms-auto" />
      </div>
      <div className="flex px-4 pt-4 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:overflow-y-auto lg:overscroll-contain lg:px-5 lg:pb-4">
        {/* Unlike centering, auto margins keep the top in reach when a short window cuts this off. */}
        <div className="my-auto grid w-full justify-items-center">{card}</div>
      </div>
      <div className="border-border lg:col-start-2 lg:overflow-y-auto lg:overscroll-contain lg:border-s">
        {children}
      </div>
    </div>
  );
}
