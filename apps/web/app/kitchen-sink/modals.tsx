"use client";

import { useState } from "react";
import { Button } from "../../components/ui/button";
import { CardModal } from "../../components/ui/card-modal";
import { cardModalMeta } from "../../components/ui/card-modal.meta";
import { Cell, Component } from "./cell";
import { listings, manyShops } from "./samples";

const cards = [
  { name: "Lightning Bolt", printing: "CLU #141", images: [], prices: listings },
  {
    name: "Asmoranomardicadaistinaculdacar",
    printing: "MH2 #186",
    images: [],
    prices: [...listings, ...manyShops],
  },
  { name: "Lightning Strike", printing: "M19 #152", images: [], prices: [] },
];

export function Modals() {
  const [shown, setShown] = useState<(typeof cards)[number]>();
  return (
    <Component meta={cardModalMeta}>
      <Cell label="a few listings, longest name with many shops, no shops">
        <div className="flex flex-wrap gap-3">
          {cards.map((card, index) => (
            <Button key={card.name} variant="secondary" onClick={() => setShown(card)}>
              Open sample {index + 1}
            </Button>
          ))}
        </div>
      </Cell>
      {shown && <CardModal {...shown} onClose={() => setShown(undefined)} />}
    </Component>
  );
}
