import { z } from "zod";
import type { Finish } from "@/db/schema";
import {
  deckListShape,
  type DeckEntry,
  type DeckLeftOut,
  type DeckList,
  type DeckSection,
} from "@/lib/deck/deck-list";
import { describeProblem } from "@/lib/parse";

// Reads the body of Moxfield's deck call into a deck list (docs/research/moxfield-api.md).
// The deck list is in boards alone: tokens, main and the other top-level fields name
// printings the deck doesn't hold, so nothing reads them.

// Moxfield's boards, in the order of our sections.
const BOARDS = new Map<string, DeckSection>([
  ["mainboard", "main"],
  ["commanders", "commander"],
  ["companions", "companion"],
  ["signatureSpells", "signature_spell"],
  ["sideboard", "sideboard"],
  ["attractions", "attractions"],
  ["stickers", "stickers"],
  ["contraptions", "contraptions"],
  ["maybeboard", "maybe"],
  ["tokens", "tokens"],
  ["planes", "planes"],
  ["schemes", "schemes"],
]);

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

// An entry with several printings of one card lists them in printingData, whatever the
// deck's enableMultiplePrintings says.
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

  const read = new Map<DeckSection, Map<string, MoxfieldEntry>>();
  for (const [key, section] of BOARDS) {
    if (boards[key] === undefined) continue;
    const board = boardShape.safeParse(boards[key]);
    if (!board.success) return wrongShape(`boards.${key}: ${describeProblem(board.error)}`);
    read.set(section, new Map(Object.entries(board.data.cards)));
  }

  const companions = read.get("companion") ?? new Map<string, MoxfieldEntry>();
  const entries = [...read].flatMap(([section, cards]) =>
    [...cards].flatMap(([key, entry]) => {
      const printings = printingsOf(section, entry);
      const companion = companions.get(key);
      return section === "sideboard" && entry.isCompanion && companion
        ? withoutCompanion(printings, printingsOf("companion", companion))
        : printings;
    }),
  );
  const leftOut = Object.entries(boards)
    .filter(([key]) => !BOARDS.has(key))
    .map(([key, board]): DeckLeftOut => ({
      kind: "unknown-board",
      label: key,
      detail: unreadBoardDetail(board),
    }));

  const deck = deckListShape.safeParse({
    source: { kind: "moxfield", publicId, name, format, visibility },
    entries,
    leftOut,
  });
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

// Moxfield lists a companion in companions and again, under the same key, in the
// sideboard, whose count holds it. Its copies come off the sideboard's entry, from the
// companion's own printing first, so a second copy played in the sideboard stays.
function withoutCompanion(sideboard: DeckEntry[], companion: DeckEntry[]): DeckEntry[] {
  const ids = new Set(companion.map(({ scryfallId }) => scryfallId));
  const isCompanion = ({ scryfallId }: DeckEntry) => ids.has(scryfallId);
  let left = copiesIn(companion);
  return [...sideboard.filter(isCompanion), ...sideboard.filter((entry) => !isCompanion(entry))]
    .map((entry) => {
      const taken = Math.min(left, entry.quantity);
      left -= taken;
      return { ...entry, quantity: entry.quantity - taken };
    })
    .filter(({ quantity }) => quantity > 0);
}

function unreadBoardDetail(board: unknown): string {
  const count = z.object({ count: z.int() }).safeParse(board);
  return count.success ? `${count.data.count} copies, not read` : "not read";
}

function copiesIn(entries: readonly { quantity: number }[]): number {
  return entries.reduce((copies, { quantity }) => copies + quantity, 0);
}
