"use client";

import { Dialog } from "@base-ui/react/dialog";
import { type ReactNode, useState } from "react";
import { Button } from "./button";
import { CardText, ManaCost, MarketPrices } from "./card-modal/card-info";
import { type CardModalProps, CardProvider } from "./card-modal/context";
import { Printings, useMedia } from "./card-modal/printings";
import { Loading, Shops } from "./card-modal/shops";

/** One height on wide windows, so the window stays put while printings load and change. */
const body =
  "min-h-0 overflow-y-auto overscroll-contain scroll-pt-22 lg:grid lg:h-190 lg:grid-cols-[minmax(0,1fr)_420px] lg:grid-rows-[minmax(0,1fr)] lg:overflow-hidden xl:grid-cols-[320px_minmax(0,1fr)_420px]";
/** Tall enough for the bar to stay stuck, so Next doesn't move when a printing has fewer shops or a longer credit. */
const column =
  "grid min-h-[calc(100dvh-130px)] min-w-0 content-start gap-4 p-4 md:p-6 lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:border-s lg:border-border";

function Details() {
  // Shops fit beside the cards first, and the list needs more room still.
  const shopsBeside = useMedia("(min-width: 64rem)");
  return (
    <div className={body}>
      <Printings>
        {shopsBeside && <CardText className="min-h-[calc(min(760px,100dvh-170px)-72px)] p-6" />}
      </Printings>
      <div className={column}>
        <MarketPrices />
        <Shops />
        {!shopsBeside && <CardText className="" />}
      </div>
    </div>
  );
}

/** The first load, in the same places as the card that follows. */
function Waiting() {
  return (
    <div className={body}>
      <div className="grid place-content-center p-6 max-lg:min-h-80 xl:col-span-2">
        <div className="aspect-63/88 w-46.5 rounded-card-image bg-surface-sunken motion-safe:animate-pulse lg:w-60" />
      </div>
      <div className={column}>
        <Loading />
      </div>
    </div>
  );
}

function Header({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 border-b border-border px-4 py-3 md:px-6">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">{children}</div>
      <Dialog.Close render={<Button variant="secondary" />}>Close</Dialog.Close>
    </div>
  );
}

/** Nothing to show for this link, or nothing yet. */
function Problem(props: CardModalProps) {
  const { status, name, message, printings, onPrintingChange, onRetry, search } = props;
  const [other] = printings;
  const title = {
    gone: "We couldn’t find that printing",
    missing: "We couldn’t find that card",
    failed: name ? `${name} didn’t load` : "This card didn’t load",
  }[status === "gone" || status === "missing" ? status : "failed"];
  return (
    <>
      <Header>
        <Dialog.Title className="text-heading wrap-anywhere">{title}</Dialog.Title>
      </Header>
      <div className="grid min-h-0 justify-items-start gap-4 overflow-y-auto p-4 md:p-6">
        {status === "failed" ? (
          <>
            <p className="text-content-secondary">
              {message ?? "The connection may have dropped. Your search is still here."}
            </p>
            <Button variant="secondary" onClick={onRetry}>
              Try again
            </Button>
          </>
        ) : (
          <>
            <p className="text-content-secondary">
              The link may be incomplete, or the {status === "gone" ? "printing" : "card"} may have
              been removed.
            </p>
            {search && <div className="w-full">{search}</div>}
            {other && (
              <Button variant="secondary" onClick={() => onPrintingChange(other.scryfallId)}>
                Open {other.setCode.toUpperCase()} #{other.collectorNumber}
              </Button>
            )}
          </>
        )}
      </div>
    </>
  );
}

/**
 * Open for as long as it is rendered, so the page's address decides which card shows. Swiping,
 * the list and the arrows all choose the same selected printing.
 */
export function CardModal(props: CardModalProps) {
  const [open, setOpen] = useState(true);
  const { details, name, status, onClose } = props;
  const lost = status === "gone" || status === "missing" || (status === "failed" && !details);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => setOpen(next)}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 bg-backdrop transition-opacity duration-modal ease-modal data-ending-style:opacity-0 starting:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 flex items-center justify-center p-2 md:p-4">
          <Dialog.Popup
            className={`flex max-h-full w-full flex-col overflow-hidden rounded-panel border border-border bg-surface-raised text-content-primary shadow-modal outline-none transition duration-modal ease-modal data-ending-style:opacity-0 motion-safe:data-ending-style:scale-97 starting:opacity-0 motion-safe:starting:scale-97 ${lost ? "max-w-xl" : "max-w-7xl"}`}
          >
            {lost ? (
              <Problem {...props} />
            ) : details ? (
              <CardProvider {...props} details={details}>
                <Header>
                  <Dialog.Title className="min-w-0 font-title text-title text-balance wrap-anywhere">
                    {details.card.name}
                  </Dialog.Title>
                  <ManaCost />
                </Header>
                <Details />
              </CardProvider>
            ) : (
              <>
                <Header>
                  <Dialog.Title className="min-w-0 font-title text-title text-balance wrap-anywhere">
                    {name ?? "Loading card…"}
                  </Dialog.Title>
                </Header>
                <Waiting />
              </>
            )}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
