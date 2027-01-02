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
    .replace(/<svg[^>]* aria-label="([^"]*)"[^>]*>[\s\S]*?<\/svg>/g, " $1 ")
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

it("shows only the front's cost beside a two-sided card's name, and both of a split card's", () => {
  const details = sample("bolt");
  const face = (name: string, manaCost: string) => ({
    ...{ name, manaCost, typeLine: "Instant", oracleText: null, artist: null, flavorText: null },
    ...{ power: null, toughness: null, loyalty: null, defense: null, image: null },
  });
  const cost = (sides: number, front = "{3}{U}") => {
    const image = (side: number) => ({ face: side, urls: {} }) as (typeof images)[number];
    const { images } = details.printing;
    const text = read(
      markup({
        ...details,
        card: { ...details.card, manaCost: [front, "{2}{R}"].filter(Boolean).join(" // ") },
        printing: {
          ...details.printing,
          images: Array.from({ length: sides }, (_, n) => image(n)),
        },
        faces: [face("Front", front), face("Back", "{2}{R}")],
      }),
    );
    return /Mana cost (.*?) (?:Copy|Close)/.exec(text)?.[1]?.trim();
  };
  expect(cost(2)).toBe("3 U");
  expect(cost(1)).toBe("3 U // 2 R");
  // A front without a cost, such as a land, must not borrow the back's.
  expect(cost(2, "")).toBeUndefined();
});

it("says that a printing didn't load, without an empty price box", () => {
  const details = sample("bolt");
  const html = markup(details, undefined, details.printings[1]!.scryfallId);
  expect(read(html)).toContain("Printing details unavailable");
  expect(read(html)).toContain("This printing didn’t load");
  expect(read(html)).not.toContain("Market price");
});
