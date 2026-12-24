import type { Finish } from "@/db/schema";
import { describeProblem } from "@/lib/parse";
import {
  DECK_SECTIONS,
  deckListShape,
  MAX_ENTRIES,
  MAX_TEXT_LENGTH,
  OPTIONAL_SECTIONS,
  type DeckEntry,
  type DeckLeftOut,
  type DeckList,
  type DeckSection,
} from "./deck-list";

const BOARD_NAMES = new Map<string, DeckSection>([
  ["deck", "main"],
  ["mainboard", "main"],
  ["main", "main"],
  ["commander", "commander"],
  ["commanders", "commander"],
  ["companion", "companion"],
  ["companions", "companion"],
  ["signature spell", "signature_spell"],
  ["signature spells", "signature_spell"],
  ["sideboard", "sideboard"],
  ["maybeboard", "maybe"],
  ["considering", "maybe"],
  ["attractions", "attractions"],
  ["stickers", "stickers"],
  ["contraptions", "contraptions"],
  ["planes", "planes"],
  ["schemes", "schemes"],
  ["tokens", "tokens"],
]);

const CATEGORY_BOARDS: ReadonlySet<DeckSection> = new Set([
  "commander",
  "companion",
  "sideboard",
  "maybe",
]);

// "4 Shock", "4x Shock", "SB: 2 Shock", and Archidekt's
// "1x Shock (m21) 159 *F* [Burn,Sideboard{noDeck}] ^Have,#37d67a^".
const CARD_START = /^(?<sideboard>[Ss][Bb]:\s*)?(?<quantity>[1-9]\d*)[xX]?\s+/;
// A set code is in one case and holds a letter, as exports write them, so Hazmat Suit
// (Used) and Janosch Kühn Bio (2000) are names.
const SET_CODE = /^(?=.*[A-Za-z])(?:[a-z0-9]{2,6}|[A-Z0-9]{2,6})$/;
const SPACE = /\s/;
const NUMBER_CHARACTER = /[^\s*[\]^]/;
const FINISH_LETTER = /[FfEe]/;

const FINISHES: Record<string, Finish> = { f: "foil", e: "etched" };
const MAX_CARDS_WITH_COMPANION_REPEATS = MAX_ENTRIES * 2;

type Line =
  | { kind: "header"; section: DeckSection }
  | { kind: "card"; entry: Omit<DeckEntry, "section">; ownBoard: DeckSection | undefined }
  | { kind: "skipped" }
  | { kind: "unparsed" };

interface ReadLine {
  number: number;
  written: string;
  line: Line;
}

type Blocks = { ok: true; blocks: ReadLine[][] } | { ok: false; problem: string };

type ReadPastedDeckResult =
  | { ok: true; deck: DeckList }
  | { ok: false; why: "shape"; message: string };

export function readPastedDeck(text: string): ReadPastedDeckResult {
  if (text.includes("\0")) return refused("it holds a NUL character");
  const read = blocksOf(text);
  if (!read.ok) return refused(read.problem);
  const entries: DeckEntry[] = [];
  const leftOut: DeckLeftOut[] = [];
  let section: DeckSection = "main";
  let headed = false;
  let placedInSection = 0;
  let hasCommander = false;
  const place = (entry: DeckEntry) => {
    entries.push(entry);
    if (entry.section === "commander") hasCommander = true;
  };
  for (const block of read.blocks) {
    let opened = false;
    for (const { number, written, line } of block) {
      if (line.kind === "skipped") continue;
      if (line.kind === "unparsed") {
        leftOut.push({
          kind: "unparsed-line",
          label: `line ${number}`,
          detail: shortened(written),
        });
        continue;
      }
      if (line.kind === "header") {
        section = line.section;
        headed = true;
        placedInSection = 0;
        opened = true;
        continue;
      }
      if (line.ownBoard) {
        place({ section: line.ownBoard, ...line.entry });
        continue;
      }
      if (!opened && placedInSection > 0) {
        section = unheadedSection(section, headed, hasCommander, block);
        headed = false;
        placedInSection = 0;
      }
      opened = true;
      place({ section, ...line.entry });
      placedInSection += 1;
    }
  }
  const counted = withoutRepeatedCompanions(entries);
  if (counted.length > MAX_ENTRIES) return refused(`it holds more than ${MAX_ENTRIES} entries`);
  const deck = deckListShape.safeParse({
    source: { kind: "paste" },
    entries: counted.toSorted(byBoard),
    leftOut,
  });
  if (!deck.success) return refused(describeProblem(deck.error));
  return { ok: true, deck: deck.data };
}

// A cut between the halves of a surrogate pair would leave half a character.
function shortened(written: string): string {
  const splitsPair = written.codePointAt(MAX_TEXT_LENGTH - 1)! > 0xffff;
  return written.slice(0, splitsPair ? MAX_TEXT_LENGTH - 1 : MAX_TEXT_LENGTH);
}

function refused(problem: string): ReadPastedDeckResult {
  return { ok: false, why: "shape", message: `The pasted deck list can't be read: ${problem}` };
}

// Arena's deck name is the line under its About.
function blocksOf(text: string): Blocks {
  const blocks: ReadLine[][] = [[]];
  let underAbout = false;
  let cards = 0;
  let unparsed = 0;
  const lineBreak = /\r\n?|\n/g;
  let start = 0;
  for (let number = 1; ; number++) {
    const match = lineBreak.exec(text);
    const written = text.slice(start, match?.index).trim();
    const block = blocks.at(-1)!;
    if (written === "") {
      if (block.length > 0) blocks.push([]);
    } else {
      const line = underAbout && /^Name\s/i.test(written) ? skipped : readLine(written);
      if (line.kind === "card" && ++cards > MAX_CARDS_WITH_COMPANION_REPEATS) {
        return { ok: false, problem: `it holds more than ${MAX_ENTRIES} entries` };
      }
      if (line.kind === "unparsed" && ++unparsed > MAX_ENTRIES) {
        return { ok: false, problem: `it holds more than ${MAX_ENTRIES} unparsed lines` };
      }
      block.push({ number, written, line });
    }
    if (!match) return { ok: true, blocks };
    underAbout = /^About$/i.test(written);
    start = lineBreak.lastIndex;
  }
}

const skipped: Line = { kind: "skipped" };

function readLine(written: string): Line {
  if (/^(\/\/|#)/.test(written) || /^About$/i.test(written)) return skipped;
  const header = boardNamed(headerName(written));
  if (header) return { kind: "header", section: header };
  const card = readCardLine(written);
  if (!card) return { kind: "unparsed" };
  const { sideboard, quantity, name, set, number, finish, category } = card;
  const entry: Omit<DeckEntry, "section"> = { quantity, name };
  if (set) entry.setCode = set;
  if (number) entry.collectorNumber = number;
  if (finish) entry.finish = FINISHES[finish.toLowerCase()];
  const ownBoard = sideboard ? "sideboard" : categoryBoard(category);
  return { kind: "card", entry, ownBoard };
}

// "Sideboard", "SIDEBOARD:", "Sideboard (15)", read from the end. The empty name when the
// line names no board.
function headerName(written: string): string {
  const name = written
    .replace(/:$/, "")
    .trimEnd()
    .replace(/\(\d+\)$/, "")
    .trimEnd()
    .replace(/:$/, "")
    .trimEnd();
  return /^[A-Za-z ]+$/.test(name) ? name : "";
}

interface CardLine {
  sideboard: boolean;
  quantity: number;
  name: string;
  set?: string;
  number?: string;
  finish?: string;
  category?: string;
}

// The parts after the name are read from the line's end, each once: the ^tags^, the
// [category], the *F* finish, then the (set) and number. The name is what is left, so a
// line takes time in step with its length.
function readCardLine(written: string): CardLine | undefined {
  const start = CARD_START.exec(written);
  if (!start) return undefined;
  const { sideboard, quantity } = start.groups!;
  const card: CardLine = {
    sideboard: sideboard !== undefined,
    quantity: Number(quantity),
    name: "",
  };
  const rest = written.slice(start[0].length);
  const isSpace = (at: number) => at >= 0 && SPACE.test(rest[at]!);
  const startOfSpaceBefore = (at: number) => {
    while (isSpace(at - 1)) at--;
    return at;
  };
  // The name keeps at least its first character, which is never a space.
  let end = rest.length;
  while (end >= 2 && rest[end - 1] === "^") {
    const open = rest.lastIndexOf("^", end - 2);
    if (open < 1) break;
    end = startOfSpaceBefore(open);
  }
  if (end >= 2 && rest[end - 1] === "]") {
    const open = rest.indexOf("[", Math.max(1, rest.lastIndexOf("]", end - 2) + 1));
    if (open >= 0 && open < end - 1) {
      card.category = rest.slice(open + 1, end - 1);
      end = startOfSpaceBefore(open);
    }
  }
  if (rest[end - 1] === "*" && rest[end - 3] === "*" && isSpace(end - 4)) {
    const letter = rest[end - 2]!;
    if (FINISH_LETTER.test(letter)) {
      card.finish = letter;
      end = startOfSpaceBefore(end - 3);
    }
  }
  // The set's opening bracket, given its closing one, or -1.
  const setOpen = (close: number) => {
    if (rest[close] !== ")") return -1;
    const open = rest.lastIndexOf("(", close - 1);
    const fits = open >= 0 && isSpace(open - 1) && SET_CODE.test(rest.slice(open + 1, close));
    return fits ? open : -1;
  };
  let numberStart = end;
  while (numberStart > 0 && NUMBER_CHARACTER.test(rest[numberStart - 1]!)) numberStart--;
  const numberedClose =
    numberStart < end && isSpace(numberStart - 1) ? startOfSpaceBefore(numberStart) - 1 : -1;
  const numbered = setOpen(numberedClose) >= 0;
  const close = numbered ? numberedClose : end - 1;
  const open = setOpen(close);
  if (open >= 0) {
    card.set = rest.slice(open + 1, close);
    if (numbered) card.number = rest.slice(numberStart, end);
    end = startOfSpaceBefore(open);
  }
  card.name = rest.slice(0, end);
  // A name never holds a Unicode line or paragraph separator.
  return /[\u2028\u2029]/.test(card.name) ? undefined : card;
}

function boardNamed(name: string): DeckSection | undefined {
  return BOARD_NAMES.get(name.trim().replace(/\s+/g, " ").toLowerCase());
}

// Archidekt's categories, each with its {flags}: "Commander{top}", "Ramp,Removal".
function categoryBoard(category: string | undefined): DeckSection | undefined {
  const names = category?.split(",") ?? [];
  const boards = names.map((name) => boardNamed(withoutFlags(name)));
  return boards.find((board) => board !== undefined && CATEGORY_BOARDS.has(board));
}

// Each "{...}" taken out, as the flags in "Commander{top}" are. A "{" with no "}" after it
// stays.
function withoutFlags(name: string): string {
  let kept = "";
  let from = 0;
  for (;;) {
    const open = name.indexOf("{", from);
    const close = open < 0 ? -1 : name.indexOf("}", open);
    if (close < 0) return kept + name.slice(from);
    kept += name.slice(from, open);
    from = close + 1;
  }
}

// The board of a block after a blank line that starts with no header: after the main deck
// it is Magic Online's sideboard; after another board with a header it is Moxfield's last
// block, the commander when one or two single copies and no commander came before, or else
// the main deck. An optional board keeps it, so a blank line never makes its cards count.
function unheadedSection(
  section: DeckSection,
  headed: boolean,
  hasCommander: boolean,
  block: readonly ReadLine[],
): DeckSection {
  if (section === "main") return "sideboard";
  if (!headed || (OPTIONAL_SECTIONS as readonly DeckSection[]).includes(section)) return section;
  const cards = block.flatMap(({ line }) =>
    line.kind === "card" && !line.ownBoard ? [line.entry] : [],
  );
  const isCommander =
    !hasCommander && cards.length <= 2 && cards.every(({ quantity }) => quantity === 1);
  return isCommander ? "commander" : "main";
}

function byBoard(a: DeckEntry, b: DeckEntry): number {
  return DECK_SECTIONS.indexOf(a.section) - DECK_SECTIONS.indexOf(b.section);
}

// MTG Arena writes its companion under Companion and again under Sideboard, whose count
// holds it. So each companion line's copies come off one sideboard line of the same card.
// Never more than one, or the early refusal in blocksOf would refuse a list that fits. A deck
// has one companion card, so several companion lines aren't matched to the best sideboard lines.
function withoutRepeatedCompanions(entries: DeckEntry[]): DeckEntry[] {
  const companions = new Map<string, number[]>();
  for (const entry of entries) {
    if (entry.section !== "companion") continue;
    const card = cardAsWritten(entry);
    const quantities = companions.get(card);
    if (quantities) quantities.push(entry.quantity);
    else companions.set(card, [entry.quantity]);
  }
  if (companions.size === 0) return entries;
  return entries.flatMap((entry) => {
    if (entry.section !== "sideboard") return entry;
    const repeated = companions.get(cardAsWritten(entry))?.pop() ?? 0;
    const quantity = entry.quantity - repeated;
    return quantity > 0 ? { ...entry, quantity } : [];
  });
}

function cardAsWritten(entry: DeckEntry): string {
  return JSON.stringify({ ...entry, section: undefined, quantity: undefined });
}
