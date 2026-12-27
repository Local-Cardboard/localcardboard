"use client";

import { Tabs } from "@base-ui/react/tabs";
import { memo, type ReactNode, useCallback, useRef } from "react";
import {
  Credit,
  LegalityList,
  Links,
  ManaCost,
  MarketPrices,
  SetLine,
  shownFormats,
} from "./card-info";
import { useCardSelection } from "./context";
import { CopyMenu } from "./copy";
import { Beside, NameRow, Title } from "./frame";
import { Notes } from "./notes";
import { PrintingTiles } from "./printing-tiles";
import { Picture, TurnOverButton } from "./printings";
import { Shops } from "./shops";

/** The selected printing's large card image, who made it, and where else to read about the card. */
const SelectedCard = memo(function SelectedCard() {
  const { selected } = useCardSelection();
  const drawn = useRef(new Set<string>());
  const isDrawn = useCallback((src: string) => drawn.current.has(src), []);
  const onDrawn = useCallback((src: string) => {
    drawn.current.add(src);
  }, []);
  return (
    <>
      <div className="aspect-63/88 w-85">
        {selected && (
          <Picture
            key={selected.scryfallId}
            printing={selected}
            isDrawn={isDrawn}
            onDrawn={onDrawn}
          />
        )}
      </div>
      <div className="mt-3 flex min-h-11 items-center gap-4 text-center">
        <Credit />
        <TurnOverButton />
      </div>
      <Links />
    </>
  );
});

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
    className="-mb-px min-h-11 cursor-pointer touch-manipulation border-b-2 border-transparent text-content-tertiary outline-offset-2 outline-border-strong transition-colors duration-feedback ease-feedback select-none hover:text-content-primary focus-visible:outline-2 data-active:border-content-primary data-active:text-content-primary"
  >
    {children}
  </Tabs.Tab>
);
const Panel = ({ name, children }: { name: string; children: ReactNode }) => (
  <Tabs.Panel value={name} className="grid gap-6 px-6 pt-3 pb-6">
    {children}
  </Tabs.Panel>
);

/** The card modal from 64rem. Below that, `Narrow` shows the same card in one column. */
export const Wide = memo(function Wide() {
  const { name } = useCardSelection().details.card;
  return (
    <Beside card={<SelectedCard />} printings={<PrintingTiles />}>
      <div className="grid gap-4 px-6 pt-4 pb-3">
        <div className="grid gap-1">
          <NameRow>
            <Title>{name}</Title>
            <ManaCost />
            <CopyMenu />
          </NameRow>
          <SetLine wide />
        </div>
        <div className="rounded-control border border-border px-4 py-3 empty:hidden">
          <MarketPrices />
        </div>
      </div>
      <Tabs.Root defaultValue="Shops">
        <Tabs.List className="sticky top-0 z-1 flex gap-6 border-b border-border bg-surface-raised px-6">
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
    </Beside>
  );
});
