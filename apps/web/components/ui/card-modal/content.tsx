"use client";

import { memo } from "react";
import { CardText, ManaCost, MarketPrices } from "./card-info";
import { type CardDetails, type CardModalProps, CardProvider, useCardSelection } from "./context";
import { body, column, Header, Title } from "./frame";
import { Printings } from "./printings";
import { Shops } from "./shops";
import { useDesktop } from "./use-media";
import { Wide } from "./wide";

const Narrow = memo(function Narrow() {
  const { name } = useCardSelection().details.card;
  return (
    <>
      <Header>
        <Title>{name}</Title>
        <ManaCost />
      </Header>
      <div className={body}>
        <Printings />
        <div className={column}>
          <MarketPrices />
          <Shops />
          <CardText />
        </div>
      </div>
    </>
  );
});

/** The card modal once its card is here. It loads after the page, through `load-content.ts`. */
export function Content(props: CardModalProps & { details: CardDetails }) {
  const desktop = useDesktop();
  return <CardProvider {...props}>{desktop ? <Wide /> : <Narrow />}</CardProvider>;
}
