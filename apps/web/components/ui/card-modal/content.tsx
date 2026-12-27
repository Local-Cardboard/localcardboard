"use client";

import { Dialog } from "@base-ui/react/dialog";
import { memo } from "react";
import { CardText, ManaCost, MarketPrices } from "./card-info";
import { type CardDetails, type CardModalProps, CardProvider } from "./context";
import { CopyMenu } from "./copy";
import { body, column, Header } from "./frame";
import { Printings } from "./printings";
import { Shops } from "./shops";
import { useDesktop } from "./use-media";

const Details = memo(function Details() {
  // Shops fit beside the cards first, and the list needs more room still.
  const shopsBeside = useDesktop();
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
});

/** The card modal once its card is here. It loads after the page, through `load-content.ts`. */
export function Content(props: CardModalProps & { details: CardDetails }) {
  const desktop = useDesktop();
  return (
    <CardProvider {...props}>
      <Header>
        <Dialog.Title className="min-w-0 font-title text-title text-balance wrap-anywhere">
          {props.details.card.name}
        </Dialog.Title>
        <ManaCost />
        {desktop && <CopyMenu />}
      </Header>
      <Details />
    </CardProvider>
  );
}
