import { z } from "zod";
import type { Finish } from "@/db/schema";
import {
  DECK_SECTIONS,
  deckListShape,
  type DeckEntry,
  type DeckLeftOut,
  type DeckList,
  type DeckSection,
} from "@/lib/deck/deck-list";
import { describeProblem } from "@/lib/parse";

// The deck list is in boards alone: tokens, main and the other top-level fields name
// printings the deck doesn't hold, so nothing reads them (docs/research/moxfield-api.md).

const BOARDS = {
  main: "mainboard",
  commander: "commanders",
  companion: "companions",
  signature_spell: "signatureSpells",
  sideboard: "sideboard",
  attractions: "attractions",
  stickers: "stickers",
  contraptions: "contraptions",
  maybe: "maybeboard",
  tokens: "tokens",
  planes: "planes",
  schemes: "schemes",
} as const satisfies Record<DeckSection, string>;
const MOXFIELD_BOARDS = new Set<string>(Object.values(BOARDS));

const FINISHES = new Map<string, Finish>([
  ["nonFoil", "nonfoil"],
  ["nonfoil", "nonfoil"],
  ["foil", "foil"],
  ["etched", "etched"],
]);

const printingShape = z.object({
  quantity: z.int(),
  finish: z
    .string()
    .nullish()
    .refine((finish) => !finish || FINISHES.has(finish), "is not a finish we know"),
  isFoil: z.boolean().optional(),
  isAlter: z.boolean().optional(),
  isProxy: z.boolean().optional(),
  card: z.object({
    scryfall_id: z.string(),
    name: z.string(),
    set: z.string().optional(),
    cn: z.string().optional(),
    lang: z.string().optional(),
  }),
});

const entryShape = printingShape
  .extend({
    isCompanion: z.boolean().optional(),
    printingData: z.array(printingShape).optional(),
  })
  .superRefine(({ quantity, printingData = [] }, ctx) => {
    const copies = copiesIn(printingData);
    if (printingData.length > 0 && copies !== quantity) {
      ctx.addIssue({
        code: "custom",
        path: ["printingData"],
        message: `holds ${copies} copies, not the entry's ${quantity}`,
      });
    }
  });
type MoxfieldEntry = z.infer<typeof entryShape>;

const boardShape = z
  .object({ count: z.int().nonnegative(), cards: z.record(z.string(), entryShape) })
  .superRefine(({ count, cards }, ctx) => {
    const copies = copiesIn(Object.values(cards));
    if (copies !== count) {
      ctx.addIssue({
        code: "custom",
        path: ["count"],
        message: `is ${count}, but the board's entries hold ${copies} copies`,
      });
    }
  });

const headShape = z.object({ publicId: z.string(), visibility: z.string() });
const bodyShape = headShape.extend({
  name: z.string(),
  format: z.string(),
  boards: z.record(z.string(), z.unknown()),
});

type ReadDeckResult =
  | { ok: true; deck: DeckList }
  | { ok: false; why: "private" | "mismatch" | "shape"; message: string };

export function readMoxfieldDeck(rawBody: unknown, expectedPublicId?: string): ReadDeckResult {
  const head = headShape.safeParse(rawBody);
  if (!head.success) return wrongShape(describeProblem(head.error));
  const { publicId, visibility } = head.data;
  if (expectedPublicId !== undefined && publicId !== expectedPublicId) {
    return {
      ok: false,
      why: "mismatch",
      message: "Moxfield sent another deck than the one asked for",
    };
  }
  if (visibility === "private") {
    return {
      ok: false,
      why: "private",
      message: "The deck is private: paste its deck list instead",
    };
  }
  if (visibility !== "public" && visibility !== "unlisted") {
    return wrongShape(`visibility: ${JSON.stringify(visibility)} is not public or unlisted`);
  }

  const body = bodyShape.safeParse(rawBody);
  if (!body.success) return wrongShape(describeProblem(body.error));
  const { name, format, boards } = body.data;

  const read: { section: DeckSection; entry: MoxfieldEntry; printings: DeckEntry[] }[] = [];
  for (const section of DECK_SECTIONS) {
    const key = BOARDS[section];
    const board = boardShape.safeParse(boards[key]);
    if (!board.success) return wrongShape(`boards.${key}: ${describeProblem(board.error)}`);
    for (const entry of Object.values(board.data.cards)) {
      read.push({ section, entry, printings: printingsOf(section, entry) });
    }
  }
  const source = { kind: "moxfield", publicId, name, format, visibility } as const;
  const leftOut = Object.entries(boards)
    .filter(([key]) => !MOXFIELD_BOARDS.has(key))
    .map(([key, board]): DeckLeftOut => ({
      kind: "unknown-board",
      label: key,
      detail: unreadBoardDetail(board),
    }));

  const asSent = { source, entries: read.flatMap(({ printings }) => printings), leftOut };
  const sent = deckListShape.safeParse(asSent);
  if (!sent.success) return wrongShape(describeProblem(sent.error));

  const companions = read.filter(({ section }) => section === "companion");
  const entries = read.flatMap(({ section, entry, printings }) => {
    const companion = companions.find((other) => other.entry.card.name === entry.card.name);
    return section === "sideboard" && entry.isCompanion && companion
      ? withoutCompanion(printings, companion.printings)
      : printings;
  });
  const deck = deckListShape.safeParse({ source, entries, leftOut });
  if (!deck.success) return wrongShape(describeProblem(deck.error));
  return { ok: true, deck: deck.data };
}

function wrongShape(problem: string): ReadDeckResult {
  return {
    ok: false,
    why: "shape",
    message: `Moxfield's deck is not in the shape we read: ${problem}`,
  };
}

function printingsOf(section: DeckSection, entry: MoxfieldEntry): DeckEntry[] {
  const printings = entry.printingData?.length ? entry.printingData : [entry];
  return printings.map(({ quantity, finish, isFoil, isAlter, isProxy, card }) => ({
    section,
    quantity,
    name: card.name,
    scryfallId: card.scryfall_id,
    setCode: card.set,
    collectorNumber: card.cn,
    lang: card.lang,
    finish: (finish && FINISHES.get(finish)) || (isFoil ? "foil" : "nonfoil"),
    isAlter,
    isProxy,
  }));
}

// Moxfield lists a companion in companions and again in the sideboard, whose count
// holds it.
function withoutCompanion(sideboard: DeckEntry[], companion: DeckEntry[]): DeckEntry[] {
  const likeness = (entry: DeckEntry) =>
    Math.max(
      ...companion.map(
        ({ scryfallId, finish }) =>
          2 * Number(scryfallId === entry.scryfallId) + Number(finish === entry.finish),
      ),
    );
  const likestFirst = sideboard.toSorted((a, b) => likeness(b) - likeness(a));
  return takeCopies(likestFirst, copiesIn(companion));
}

function takeCopies(entries: DeckEntry[], copies: number): DeckEntry[] {
  const kept: DeckEntry[] = [];
  let left = copies;
  for (const entry of entries) {
    const taken = Math.min(left, entry.quantity);
    left -= taken;
    if (entry.quantity > taken) kept.push({ ...entry, quantity: entry.quantity - taken });
  }
  return kept;
}

function unreadBoardDetail(board: unknown): string {
  const count = z.object({ count: z.int() }).safeParse(board);
  return count.success ? `${count.data.count} copies, not read` : "not read";
}

function copiesIn(entries: readonly { quantity: number }[]): number {
  return entries.reduce((copies, { quantity }) => copies + quantity, 0);
}
