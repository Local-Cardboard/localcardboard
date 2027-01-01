"use client";

import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import { memo, useRef } from "react";
import { Cost, LegalityList, shownFormats } from "./card-info";
import { type CardDetails, type CardModalProps, CardProvider, useCardSelection } from "./context";
import { CopyMenu } from "./copy";
import { Header } from "./frame";
import { Notes } from "./notes";
import { SelectedCard } from "./picture";
import { Printings } from "./printings";
import { Shops } from "./shops";

function Legality() {
  const { legalities } = useCardSelection().details.printing;
  const formats = shownFormats(legalities);
  if (formats.length === 0) return <p>No format legality listed.</p>;
  return <LegalityList formats={formats} legalities={legalities} />;
}

const Tab = ({ children }: { children: string }) => (
  <Tabs.Tab value={children}>{children}</Tabs.Tab>
);

// The dialog can open before this chunk arrives. Leave focus alone if the player moved it.
function focusBody(body: HTMLDivElement | null) {
  if (body && body.parentElement === document.activeElement) body.focus({ preventScroll: true });
}

const Card = memo(function Card() {
  const { name } = useCardSelection().details.card;
  const tabs = useRef<HTMLDivElement>(null);
  // Opens a tab at its top after the last one was scrolled.
  const toTop = () => {
    const box = tabs.current;
    const list = box?.firstElementChild;
    if (box && list && list.getBoundingClientRect().top > box.getBoundingClientRect().top) {
      box.scrollIntoView({ block: "start", behavior: "instant" });
    }
  };
  return (
    <>
      <Header actions={<CopyMenu />}>
        <Dialog.Title>{name}</Dialog.Title>
        <Cost />
      </Header>
      <div data-card-body="" tabIndex={-1} ref={focusBody}>
        <Printings />
        <SelectedCard />
        <Tabs.Root data-card-tabs="" ref={tabs} defaultValue="Shops" onValueChange={toTop}>
          <Tabs.List data-tabs="">
            <Tab>Shops</Tab>
            <Tab>Notes & Rules</Tab>
            <Tab>Format legality</Tab>
          </Tabs.List>
          <Tabs.Panel value="Shops">
            <Shops />
          </Tabs.Panel>
          <Tabs.Panel value="Notes & Rules">
            <Notes />
          </Tabs.Panel>
          <Tabs.Panel value="Format legality">
            <Legality />
          </Tabs.Panel>
        </Tabs.Root>
      </div>
    </>
  );
});

/** The card modal once its card is here. It loads after the page, through `load-content.ts`. */
export function Content(props: CardModalProps & { details: CardDetails }) {
  return (
    <CardProvider {...props}>
      <Card />
    </CardProvider>
  );
}
