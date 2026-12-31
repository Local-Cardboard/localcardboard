import { Dialog } from "@base-ui/react/dialog";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { sampleCard } from "../app/card-details/samples";
import {
  type CardDetails,
  type CardModalProps,
  CardProvider,
} from "../components/ui/card-modal/context";
import { Notes } from "../components/ui/card-modal/notes";
import { Content } from "../components/ui/card-modal/content";

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null });
});

function sample(card: string): CardDetails {
  const reply = sampleCard(card);
  if (reply.status !== "found") throw new Error("The sample is missing");
  return reply.details;
}

function markup(details: CardDetails, content?: ReactNode, printing?: string) {
  const props: CardModalProps = {
    printings: details.printings,
    printing: printing ?? details.printing.scryfallId,
    status: printing ? "failed" : "ready",
    link: "/",
    onRetry: () => {},
    onPrintingChange: () => {},
    onClose: () => {},
  };
  return renderToStaticMarkup(
    <Dialog.Root open>
      {content ? (
        <CardProvider {...props} details={details}>
          {content}
        </CardProvider>
      ) : (
        <Content {...props} details={details} />
      )}
    </Dialog.Root>,
  );
}
// A picture reads as its description, as it does to a screen reader.
const read = (html: string) =>
  html
    .replace(/<img[^>]* alt="([^"]*)"[^>]*>/g, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

it("lists a card's rulings under who wrote them and when, before the card's text", () => {
  const details = sample("asmor");
  const text = read(markup(details, <Notes />));
  // Scryfall's own notes must never look official.
  expect(text).toMatch(/Scryfall, Jun 14, 2021 Pronunciation guide/);
  expect(text).toMatch(/Wizards of the Coast, Jun 18, 2021 Asmor/);
  expect(text.match(/Jun 18, 2021/g)).toHaveLength(1);
  for (const { text: ruling } of details.rulings.slice(0, 1)) expect(text).toContain(ruling);
  expect(text.indexOf("Card text")).toBeGreaterThan(text.indexOf("Jun 18, 2021"));
});

it("shows only the card's text without rulings, as it can't know that there are none", () => {
  const text = read(markup(sample("bolt"), <Notes />)).trim();
  expect(text).toMatch(/^Card text Instant Mana cost R Lightning Bolt deals 3 damage/);
  expect(text).not.toMatch(/ruling/i);
});

it("leads with the name, then the printing, and opens on the shops", () => {
  const text = read(markup(sample("bolt")));
  expect(text).toMatch(
    /^ Lightning Bolt Mana cost R .*Ravnica: Clue Edition.*3 printings.*Illustrated by Christopher Moeller.*Scryfall.*EDHREC/,
  );
  expect(text).toMatch(
    /Shops Notes &amp; Rules Format legality Market price, nonfoil.*Lantern Games/,
  );
  expect(text).not.toContain("Card text");
});

it("says that a printing didn't load, without an empty price box", () => {
  const details = sample("bolt");
  const html = markup(details, undefined, details.printings[1]!.scryfallId);
  expect(read(html)).toContain("Printing details unavailable");
  expect(read(html)).toContain("This printing didn’t load");
  expect(read(html)).not.toContain("Market price");
  expect(html).toMatch(/<div class="[^"]*empty:hidden[^"]*"><\/div>/);
});
