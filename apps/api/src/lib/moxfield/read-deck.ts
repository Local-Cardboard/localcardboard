import { z } from "zod";
import type { Finish } from "@/db/schema";
import {
  DECK_SECTIONS,
  deckListShape,
  MAX_ENTRIES,
  MAX_TEXT_LENGTH,
  type DeckEntry,
  type DeckLeftOut,
  type DeckList,
  type DeckSection,
} from "@/lib/deck/deck-list";
import { describeProblem, hasUnpairedSurrogate } from "@/lib/parse";

// The deck list is in boards alone: tokens, main and the other top-level fields name
// printings the deck doesn't hold, so nothing reads them.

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

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SURROGATE_CODE_UNIT = /[\ud800-\udfff]/;
const MAX_COPIES = 999;

export function readMoxfieldDeck(rawBody: unknown, expectedPublicId?: string): ReadDeckResult {
  const fast = readMoxfieldDeckFast(rawBody, expectedPublicId);
  if (fast) return { ok: true, deck: fast };
  return readMoxfieldDeckZod(rawBody, expectedPublicId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidText(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_TEXT_LENGTH && value.indexOf("\0") === -1;
}

function isValidLookupText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_TEXT_LENGTH &&
    value.indexOf("\0") === -1 &&
    (!SURROGATE_CODE_UNIT.test(value) || !hasUnpairedSurrogate(value))
  );
}

function isRawPrinting(value: unknown): value is Record<string, unknown> & {
  quantity: number;
  card: { scryfall_id: string; name: string };
} {
  if (!isRecord(value)) return false;
  if (!Number.isSafeInteger(value.quantity)) return false;
  const { finish, isFoil, isAlter, isProxy, card } = value;
  if (
    finish !== undefined &&
    finish !== null &&
    (typeof finish !== "string" || (finish !== "" && !FINISHES.has(finish)))
  ) {
    return false;
  }
  if (isFoil !== undefined && typeof isFoil !== "boolean") return false;
  if (isAlter !== undefined && typeof isAlter !== "boolean") return false;
  if (isProxy !== undefined && typeof isProxy !== "boolean") return false;
  if (!isRecord(card)) return false;
  if (typeof card.scryfall_id !== "string" || typeof card.name !== "string") return false;
  if (card.set !== undefined && typeof card.set !== "string") return false;
  if (card.cn !== undefined && typeof card.cn !== "string") return false;
  if (card.lang !== undefined && typeof card.lang !== "string") return false;
  return true;
}

function readEmittedPrinting(section: DeckSection, value: unknown): DeckEntry | null {
  if (!isRecord(value)) return null;
  const { quantity, finish, isFoil, isAlter, isProxy, card } = value;
  if (
    typeof quantity !== "number" ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_COPIES
  ) {
    return null;
  }
  if (isFoil !== undefined && typeof isFoil !== "boolean") return null;
  let resolvedFinish: Finish;
  if (finish === undefined || finish === null || finish === "") {
    resolvedFinish = isFoil ? "foil" : "nonfoil";
  } else if (typeof finish === "string") {
    const known = FINISHES.get(finish);
    if (known === undefined) return null;
    resolvedFinish = known;
  } else {
    return null;
  }
  if (isAlter !== undefined && typeof isAlter !== "boolean") return null;
  if (isProxy !== undefined && typeof isProxy !== "boolean") return null;
  if (!isRecord(card)) return null;
  const scryfallId = card.scryfall_id;
  if (typeof scryfallId !== "string" || scryfallId.length !== 36 || !GUID.test(scryfallId)) {
    return null;
  }
  const rawName = card.name;
  if (!isValidLookupText(rawName)) return null;
  const name = rawName.trim();
  if (name.length === 0) return null;
  const setCode = card.set;
  if (setCode !== undefined && !isValidLookupText(setCode)) return null;
  const collectorNumber = card.cn;
  if (collectorNumber !== undefined && !isValidLookupText(collectorNumber)) return null;
  const lang = card.lang;
  if (lang !== undefined && !isValidText(lang)) return null;
  return {
    section,
    quantity,
    name,
    scryfallId,
    setCode,
    collectorNumber,
    lang,
    finish: resolvedFinish,
    isAlter,
    isProxy,
  };
}

// Single-pass happy-path validator/reader. Any unexpected or invalid shape returns null so
// readMoxfieldDeck falls back to the Zod schemas for exact error reporting.
function readMoxfieldDeckFast(rawBody: unknown, expectedPublicId?: string): DeckList | null {
  if (!isRecord(rawBody)) return null;
  const { publicId, visibility, name: rawName, format, boards } = rawBody;
  if (!isValidText(publicId)) return null;
  if (expectedPublicId !== undefined && publicId !== expectedPublicId) return null;
  if (visibility !== "public" && visibility !== "unlisted") return null;
  if (!isValidText(rawName)) return null;
  const name = rawName.trim();
  if (name.length === 0) return null;
  if (!isValidText(format)) return null;
  if (!isRecord(boards)) return null;

  const entries: DeckEntry[] = [];
  const companions: { rawName: string; printings: DeckEntry[] }[] = [];
  let totalSentEntries = 0;

  for (const section of DECK_SECTIONS) {
    const key = BOARDS[section];
    if (!Object.hasOwn(boards, key)) return null;
    const board = boards[key];
    if (!isRecord(board)) return null;
    const { count, cards } = board;
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) return null;
    if (!isRecord(cards)) return null;

    let boardCopies = 0;
    for (const cardKey in cards) {
      if (!Object.hasOwn(cards, cardKey)) continue;
      const entry = cards[cardKey];
      if (!isRecord(entry)) return null;
      const { isCompanion, printingData } = entry;
      if (isCompanion !== undefined && typeof isCompanion !== "boolean") return null;
      if (printingData !== undefined && !Array.isArray(printingData)) return null;

      let entryCopies: number;
      let entryRawName: string;
      let printings: DeckEntry[] | undefined;

      if (printingData && printingData.length > 0) {
        if (!isRawPrinting(entry)) return null;
        entryCopies = entry.quantity;
        entryRawName = entry.card.name;
        totalSentEntries += printingData.length;
        if (totalSentEntries > MAX_ENTRIES) return null;

        let subCopies = 0;
        const collect =
          section === "companion" ||
          (section === "sideboard" && isCompanion && companions.length > 0);
        if (collect) printings = [];
        for (let i = 0; i < printingData.length; i++) {
          const parsed = readEmittedPrinting(section, printingData[i]);
          if (!parsed) return null;
          subCopies += parsed.quantity;
          if (printings) printings.push(parsed);
          else entries.push(parsed);
        }
        if (subCopies !== entryCopies) return null;
      } else {
        const parsed = readEmittedPrinting(section, entry);
        if (!parsed) return null;
        entryCopies = parsed.quantity;
        // readEmittedPrinting already verified entry.card.name is a string.
        entryRawName = (entry.card as { name: string }).name;
        totalSentEntries += 1;
        if (totalSentEntries > MAX_ENTRIES) return null;
        if (
          section === "companion" ||
          (section === "sideboard" && isCompanion && companions.length > 0)
        ) {
          printings = [parsed];
        } else {
          entries.push(parsed);
        }
      }

      boardCopies += entryCopies;
      if (printings) {
        if (section === "companion") {
          companions.push({ rawName: entryRawName, printings });
          for (let i = 0; i < printings.length; i++) entries.push(printings[i]!);
        } else {
          const companion = companions.find((other) => other.rawName === entryRawName);
          const kept = companion ? withoutCompanion(printings, companion.printings) : printings;
          for (let i = 0; i < kept.length; i++) entries.push(kept[i]!);
        }
      }
    }
    if (boardCopies !== count) return null;
  }

  const leftOut: DeckLeftOut[] = [];
  for (const key in boards) {
    if (!Object.hasOwn(boards, key) || MOXFIELD_BOARDS.has(key)) continue;
    if (!isValidText(key)) return null;
    const board = boards[key];
    const detail =
      isRecord(board) && typeof board.count === "number" && Number.isSafeInteger(board.count)
        ? `${board.count} copies, not read`
        : "not read";
    if (!isValidText(detail)) return null;
    leftOut.push({ kind: "unknown-board", label: key, detail });
    if (leftOut.length > MAX_ENTRIES) return null;
  }

  return {
    source: { kind: "moxfield", publicId, name, format, visibility },
    entries,
    leftOut,
  };
}

function readMoxfieldDeckZod(rawBody: unknown, expectedPublicId?: string): ReadDeckResult {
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
