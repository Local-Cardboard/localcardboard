"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useState } from "react";
import { Button } from "./button";
import type { CardModalProps } from "./card-modal/context";
import { body, column, Header } from "./card-modal/frame";
import { useContent } from "./card-modal/load-content";
import { Loading } from "./card-modal/loading";

/** The first load, in the same places as the card that follows. */
function Waiting({ picture }: { picture?: string }) {
  return (
    <div className={body}>
      <div className="grid content-start justify-center px-6 pt-[calc(3.75rem+10px)] pb-6 xl:col-start-2 xl:border-s xl:border-transparent xl:pt-[calc(2.1375rem+8px)]">
        <div className="grid aspect-63/88 w-[186px] md:w-[217.5px] lg:w-[240px]">
          <div className="col-start-1 row-start-1 rounded-card-image bg-surface-sunken motion-safe:animate-pulse" />
          {picture && (
            // The title above already names the card. Without z-1, the pulsing box covers this.
            <img
              src={picture}
              alt=""
              className="z-1 col-start-1 row-start-1 size-full rounded-card-image object-contain"
            />
          )}
        </div>
      </div>
      <div className={column}>
        <Loading />
      </div>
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
export function CardModal(given: CardModalProps) {
  const [open, setOpen] = useState(true);
  const { Content, props } = useContent(given);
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
            className={`flex max-h-full w-full flex-col overflow-hidden rounded-panel border border-border bg-surface-raised text-content-primary shadow-modal outline-none transition-[opacity,scale] duration-modal ease-modal data-ending-style:opacity-0 motion-safe:data-ending-style:scale-97 starting:opacity-0 motion-safe:starting:scale-97 ${lost ? "max-w-xl" : "max-w-7xl"}`}
          >
            {lost ? (
              <Problem {...props} />
            ) : details && Content ? (
              <Content {...props} details={details} />
            ) : (
              <>
                <Header>
                  <Dialog.Title className="min-w-0 font-title text-title text-balance wrap-anywhere">
                    {details?.card.name ?? name ?? "Loading card…"}
                  </Dialog.Title>
                </Header>
                <Waiting picture={props.picture} />
              </>
            )}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
