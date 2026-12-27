"use client";

import { Tabs } from "@base-ui/react/tabs";
import { memo, type ReactNode, useRef } from "react";
import { LegalityList, ManaCost, MarketPrices, SetLine, shownFormats } from "./card-info";
import { type CardDetails, type CardModalProps, CardProvider, useCardSelection } from "./context";
import { CopyMenu } from "./copy";
import { Layout, NameRow, Title } from "./frame";
import { Notes } from "./notes";
import { SelectedCard } from "./picture";
import { Printings } from "./printings";
import { Shops } from "./shops";

function Legality() {
  const { legalities } = useCardSelection().details.printing;
  const formats = shownFormats(legalities);
  if (formats.length === 0) return <p>No format legality listed.</p>;
  return (
    <LegalityList
      formats={formats}
      legalities={legalities}
      className="*:border-b *:border-border *:py-2"
    />
  );
}

const Tab = ({ children }: { children: string }) => (
  <Tabs.Tab
    value={children}
    className="-mb-px min-h-11 cursor-pointer touch-manipulation border-b-2 border-transparent text-content-tertiary outline-offset-2 outline-border-strong transition-colors duration-feedback ease-feedback whitespace-nowrap select-none hover:text-content-primary focus-visible:outline-2 data-active:border-content-primary data-active:text-content-primary"
  >
    {children}
  </Tabs.Tab>
);
/** On narrow windows, tall enough for the tabs to stay stuck, so they don't move when a tab is short. */
const Panel = ({ name, children }: { name: string; children: ReactNode }) => (
  <Tabs.Panel
    value={name}
    className="grid content-start gap-6 px-4 pt-3 pb-6 max-lg:min-h-[calc(100dvh-140px)] md:px-6"
  >
    {children}
  </Tabs.Panel>
);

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
    <Layout printings={<Printings />} card={<SelectedCard />}>
      <div className="grid gap-3 px-4 py-2 md:px-6 lg:gap-4 lg:pt-4 lg:pb-3">
        <div className="grid gap-1">
          <NameRow action={<CopyMenu />}>
            <Title>{name}</Title>
            <ManaCost />
          </NameRow>
          <SetLine />
        </div>
        <div className="rounded-control border border-border px-4 py-2 empty:hidden lg:py-3">
          <MarketPrices />
        </div>
      </div>
      <Tabs.Root ref={tabs} defaultValue="Shops" onValueChange={toTop}>
        <Tabs.List className="sticky top-19.5 z-1 flex gap-4 border-b border-border bg-surface-raised px-4 md:gap-6 md:px-6 lg:top-0">
          <Tab>Shops</Tab>
          <Tab>Notes & Rules</Tab>
          <Tab>Format legality</Tab>
        </Tabs.List>
        <Panel name="Shops">
          <Shops />
        </Panel>
        <Panel name="Notes & Rules">
          <Notes />
        </Panel>
        <Panel name="Format legality">
          <Legality />
        </Panel>
      </Tabs.Root>
    </Layout>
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
