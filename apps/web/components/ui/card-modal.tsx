"use client";

import { Dialog } from "@base-ui/react/dialog";
import { type KeyboardEvent, useRef, useState } from "react";
import type { CardModalProps } from "./card-modal/context";
import { Header } from "./card-modal/frame";
import { heroImageSource } from "./card-modal/hero-image";
import { useContent } from "./card-modal/load-content";

function Waiting({
  picture,
  preloadHero,
  name,
}: {
  picture?: string;
  preloadHero?: { src?: string; srcSet?: string };
  name: string;
}) {
  return (
    <>
      {preloadHero?.src && (
        <link
          rel="preload"
          as="image"
          href={preloadHero.srcSet ? undefined : preloadHero.src}
          imageSrcSet={preloadHero.srcSet}
          fetchPriority="high"
        />
      )}
      <Header>
        <Dialog.Title>{name}</Dialog.Title>
      </Header>
      {picture && <img src={picture} alt="" width={244} />}
      <p role="status">Loading card…</p>
    </>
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
        <Dialog.Title>{title}</Dialog.Title>
      </Header>
      <div>
        {status === "failed" ? (
          <>
            <p>{message ?? "The connection may have dropped. Your search is still here."}</p>
            <button type="button" onClick={onRetry}>
              Try again
            </button>
          </>
        ) : (
          <>
            <p>
              The link may be incomplete, or the {status === "gone" ? "printing" : "card"} may have
              been removed.
            </p>
            {search && <div>{search}</div>}
            {other && (
              <button type="button" onClick={() => onPrintingChange(other.scryfallId)}>
                Open {other.setCode.toUpperCase()} #{other.collectorNumber}
              </button>
            )}
          </>
        )}
      </div>
    </>
  );
}

// Leave initial focus before Copy and Close, but scroll the ready card on keyboard input.
function scrollCard(event: KeyboardEvent<HTMLDivElement>) {
  if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey)
    return;
  const body = event.currentTarget.querySelector<HTMLElement>("[data-card-body]");
  if (!body) return;
  const page = body.clientHeight * 0.9;
  const steps: Record<string, number> = {
    ArrowDown: 40,
    ArrowUp: -40,
    PageDown: page,
    PageUp: -page,
    " ": event.shiftKey ? -page : page,
    Home: -body.scrollHeight,
    End: body.scrollHeight,
  };
  const step = steps[event.key];
  if (step === undefined) return;
  event.preventDefault();
  body.scrollTop += step;
}

/**
 * Open for as long as it is rendered, so the page's address decides which card shows.
 */
export function CardModal(given: CardModalProps) {
  const [open, setOpen] = useState(true);
  const { Content, props } = useContent(given);
  const { details, name, status, onClose } = props;
  const popup = useRef<HTMLDivElement>(null);
  const title = details?.card.name ?? name ?? "Loading card…";
  const lost = status === "gone" || status === "missing" || (status === "failed" && !details);
  const preloadUrls = details?.printing.images[0]?.urls;
  const preloadHero = preloadUrls ? heroImageSource(preloadUrls) : undefined;
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => setOpen(next)}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop data-backdrop="" />
        <Dialog.Viewport data-viewport="">
          <Dialog.Popup
            ref={popup}
            data-card-ready={!lost && details && Content ? "" : undefined}
            initialFocus={() => (lost ? true : popup.current)}
            onKeyDown={scrollCard}
          >
            {lost ? (
              <Problem {...props} />
            ) : details && Content ? (
              <Content {...props} details={details} />
            ) : (
              <Waiting picture={props.picture} preloadHero={preloadHero} name={title} />
            )}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
