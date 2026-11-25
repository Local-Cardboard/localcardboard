import type { Finish } from "@/db/schema";
import { describeProblem } from "@/lib/parse";
import {
  DECK_SECTIONS,
  deckListShape,
  MAX_TEXT_LENGTH,
  OPTIONAL_SECTIONS,
  type DeckEntry,
  type DeckLeftOut,
  type DeckList,
  type DeckSection,
} from "./deck-list";

// A deck list pasted as text, as Moxfield, MTG Arena, Magic Online, Archidekt and
// Cockatrice write one (the research note for #207). A line it can't read is left out,
// never guessed at.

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

// The categories that move a card to a board. The rest are the player's own: a deck card
// that makes tokens is often in a Tokens category.
const CATEGORY_BOARDS: ReadonlySet<DeckSection> = new Set([
  "commander",
  "companion",
  "sideboard",
  "maybe",
]);

// "Sideboard", "SIDEBOARD:", "Sideboard (15)".
const HEADER = /^([A-Za-z ]+?)\s*:?\s*(?:\(\d+\))?\s*:?$/;

// "4 Shock", "4x Shock", "SB: 2 Shock", and Archidekt's
// "1x Shock (m21) 159 *F* [Burn,Sideboard{noDeck}] ^Have,#37d67a^". A set code is in one
// case and holds a letter, as exports write them, so Hazmat Suit (Used) and Janosch Kühn
// Bio (2000) are names.
const CARD_LINE = new RegExp(
  [
    String.raw`^(?<sideboard>[Ss][Bb]:\s*)?(?<quantity>[1-9]\d*)[xX]?\s+(?<name>.+?)`,
    String.raw`(?:\s+\((?=[^)]*[A-Za-z])(?<set>[a-z0-9]{2,6}|[A-Z0-9]{2,6})\)(?:\s+(?<number>[^\s*[\]^]+))?)?`,
    String.raw`(?:\s+\*(?<finish>[FfEe])\*)?`,
    String.raw`(?:\s*\[(?<category>[^\]]*)\])?`,
    String.raw`(?:\s*\^[^^]*\^)*$`,
  ].join(""),
);

const FINISHES: Record<string, Finish> = { f: "foil", e: "etched" };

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

type ReadPastedDeckResult =
  | { ok: true; deck: DeckList }
  | { ok: false; why: "shape"; message: string };

export function readPastedDeck(text: string): ReadPastedDeckResult {
  if (text.includes("\0")) return refused("it holds a NUL character");
  const entries: DeckEntry[] = [];
  const leftOut: DeckLeftOut[] = [];
  let section: DeckSection = "main";
  let headed = false;
  let placedInSection = 0;
  for (const block of blocksOf(text)) {
    let opened = false;
    for (const { number, written, line } of block) {
      if (line.kind === "skipped") continue;
      if (line.kind === "unparsed") {
        leftOut.push({
          kind: "unparsed-line",
          label: `line ${number}`,
          detail: written.slice(0, MAX_TEXT_LENGTH),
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
        entries.push({ section: line.ownBoard, ...line.entry });
        continue;
      }
      if (!opened && placedInSection > 0) {
        const hasCommander = entries.some((entry) => entry.section === "commander");
        section = unheadedSection(section, headed, hasCommander, block);
        headed = false;
        placedInSection = 0;
      }
      opened = true;
      entries.push({ section, ...line.entry });
      placedInSection += 1;
    }
  }
  const deck = deckListShape.safeParse({
    source: { kind: "paste" },
    entries: withoutRepeatedCompanions(entries).toSorted(byBoard),
    leftOut,
  });
  if (!deck.success) return refused(describeProblem(deck.error));
  return { ok: true, deck: deck.data };
}

function refused(problem: string): ReadPastedDeckResult {
  return { ok: false, why: "shape", message: `The pasted deck list can't be read: ${problem}` };
}

// Arena's deck name is the line under its About.
function blocksOf(text: string): ReadLine[][] {
  const blocks: ReadLine[][] = [[]];
  let underAbout = false;
  text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, index) => {
      const written = raw.trim();
      const block = blocks.at(-1)!;
      if (written === "") {
        if (block.length > 0) blocks.push([]);
      } else {
        const line = underAbout && /^Name\s/i.test(written) ? skipped : readLine(written);
        block.push({ number: index + 1, written, line });
      }
      underAbout = /^About$/i.test(written);
    });
  return blocks;
}

const skipped: Line = { kind: "skipped" };

function readLine(written: string): Line {
  if (/^(\/\/|#)/.test(written) || /^About$/i.test(written)) return skipped;
  const header = boardNamed(HEADER.exec(written)?.[1] ?? "");
  if (header) return { kind: "header", section: header };
  const card = CARD_LINE.exec(written)?.groups;
  if (!card) return { kind: "unparsed" };
  const { sideboard, quantity, name, set, number, finish, category } = card;
  const entry: Omit<DeckEntry, "section"> = { quantity: Number(quantity), name: name! };
  if (set) entry.setCode = set;
  if (number) entry.collectorNumber = number;
  if (finish) entry.finish = FINISHES[finish.toLowerCase()];
  const ownBoard = sideboard ? "sideboard" : categoryBoard(category);
  return { kind: "card", entry, ownBoard };
}

function boardNamed(name: string): DeckSection | undefined {
  return BOARD_NAMES.get(name.trim().replace(/\s+/g, " ").toLowerCase());
}

// Archidekt's categories, each with its {flags}: "Commander{top}", "Ramp,Removal".
function categoryBoard(category: string | undefined): DeckSection | undefined {
  const names = category?.split(",") ?? [];
  const boards = names.map((name) => boardNamed(name.replace(/\{[^}]*\}/g, "")));
  return boards.find((board) => board !== undefined && CATEGORY_BOARDS.has(board));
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

// MTG Arena writes its companion under Companion and again under Sideboard.
function withoutRepeatedCompanions(entries: DeckEntry[]): DeckEntry[] {
  const repeats = entries.filter(({ section }) => section === "companion").map(asWritten);
  return entries.filter((entry) => {
    const repeat = entry.section === "sideboard" ? repeats.indexOf(asWritten(entry)) : -1;
    if (repeat >= 0) repeats.splice(repeat, 1);
    return repeat < 0;
  });
}

function asWritten(entry: DeckEntry): string {
  return JSON.stringify({ ...entry, section: undefined });
}
