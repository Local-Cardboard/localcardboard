//   npm run deck -- --saved deck.json
//   npm run deck -- --saved deck.json --include maybe,tokens --mode exact
//   npm run deck -- --saved deck.json --place 36.154,-95.9928 --miles 15
//   npm run deck -- --saved deck.json --include maybe --include planes --parse-only
//   npm run deck -- --paste deck.txt
//   pbpaste | npm run deck -- --paste -
//
// Checks a deck (decision 127) on the database DATABASE_URL names: finds each counted
// entry's card and ranks the counted shops by the copies they cover. --saved names a
// file holding the JSON body of Moxfield's deck call; --paste, instead, a file holding a
// deck list as text, as Moxfield, MTG Arena, Magic Online, Archidekt or Cockatrice
// exports it, or - to read it from standard input. --include adds optional boards to
// the ones that count: maybe, tokens, planes or schemes, comma-separated or repeated.
// --mode any (the default) counts any printing, cheapest copies first; --mode exact only
// the printing the entry names. --place (latitude,longitude) and --miles set a search
// area, and go together. --parse-only prints the deck list without the database. A deck
// the reader refuses, a missing file, a flag it doesn't know or a check past its time
// limit exits with 1.
import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { z } from "zod";
import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import type { FoundShop } from "@/db/shops";
import type { WrittenCard } from "@/db/written-cards";
import { readArea } from "@/lib/command-args";
import { checkDeck } from "@/lib/deck/check";
import { PRINTING_MODES, type NeedCover, type ShopCover } from "@/lib/deck/cover";
import {
  includedSections,
  OPTIONAL_SECTIONS,
  type DeckEntry,
  type DeckList,
  type DeckSection,
  type OptionalSection,
} from "@/lib/deck/deck-list";
import { readPastedDeck } from "@/lib/deck/read-paste";
import { errorMessage } from "@/lib/error-message";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";

const optionalSection = z.enum(OPTIONAL_SECTIONS);
const printingMode = z.enum(PRINTING_MODES);

function readIncluded(flags: string[] = []): Set<OptionalSection> {
  const sections = flags.flatMap((flag) => flag.split(",")).map((section) => section.trim());
  return new Set(
    sections.map((section) => {
      const parsed = optionalSection.safeParse(section);
      if (!parsed.success) {
        throw new Error(`--include takes ${OPTIONAL_SECTIONS.join(", ")}, not "${section}"`);
      }
      return parsed.data;
    }),
  );
}

function readMode(flag = "any") {
  const parsed = printingMode.safeParse(flag);
  if (!parsed.success)
    throw new Error(`--mode takes ${PRINTING_MODES.join(" or ")}, not "${flag}"`);
  return parsed.data;
}

async function readDeck(
  saved: string | undefined,
  paste: string | undefined,
  readStdin: () => Promise<string>,
): Promise<DeckList> {
  if (saved !== undefined && paste !== undefined) {
    throw new Error("--saved and --paste each name a deck to read: give one");
  }
  if (saved === undefined && paste === undefined) {
    throw new Error("--saved or --paste names the deck to read");
  }
  const result =
    paste === undefined
      ? readMoxfieldDeck(JSON.parse(readFileSync(saved!, "utf8")))
      : readPastedDeck(paste === "-" ? await readStdin() : readFileSync(paste, "utf8"));
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

function describe(
  deck: DeckList,
  sections: ReadonlySet<DeckSection>,
  noteOf: (entry: DeckEntry) => string = () => "",
): string[] {
  const lines: string[] = [];
  if (deck.source.kind === "moxfield") {
    const { name, format, visibility } = deck.source;
    lines.push(`${name} (${format}, ${visibility})`);
  }
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  lines.push(`Counted: ${copies(counted)} in ${entries(counted)}`);
  for (const [section, sectionEntries] of bySection(counted)) {
    lines.push(`${section}: ${copies(sectionEntries)} in ${entries(sectionEntries)}`);
    for (const entry of sectionEntries) lines.push(`  ${describeEntry(entry)}${noteOf(entry)}`);
  }
  const notCounted = deck.entries.filter(({ section }) => !sections.has(section));
  for (const [section, sectionEntries] of bySection(notCounted)) {
    lines.push(`Not counted: ${section}, ${copies(sectionEntries)}; add --include ${section}`);
  }
  for (const { label, detail } of deck.leftOut) lines.push(`Left out: ${label}, ${detail}`);
  return lines;
}

function bySection(deckEntries: DeckEntry[]): Map<DeckSection, DeckEntry[]> {
  const sections = new Map<DeckSection, DeckEntry[]>();
  for (const entry of deckEntries) {
    const sectionEntries = sections.get(entry.section) ?? [];
    sectionEntries.push(entry);
    sections.set(entry.section, sectionEntries);
  }
  return sections;
}

function describeEntry({ quantity, name, setCode, collectorNumber, finish, lang }: DeckEntry) {
  const printing = setCode && collectorNumber ? ` (${setCode} ${collectorNumber})` : "";
  const notes = [finish === "nonfoil" ? undefined : finish, lang === "en" ? undefined : lang];
  const noted = notes.filter((note) => note !== undefined);
  return [`${quantity} ${name}${printing}`, ...noted].join(" ");
}

function copies(deckEntries: DeckEntry[]): string {
  return copyCount(deckEntries.reduce((sum, { quantity }) => sum + quantity, 0));
}

function copyCount(total: number): string {
  return total === 1 ? "1 copy" : `${total} copies`;
}

function entries(deckEntries: DeckEntry[]): string {
  return deckEntries.length === 1 ? "1 entry" : `${deckEntries.length} entries`;
}

function describeFound(card: WrittenCard, entry: DeckEntry): string {
  switch (card.found) {
    case "card": {
      const as = card.name === entry.name ? "" : `, as ${card.name}`;
      if (card.by === "id") return ": by ID";
      if (card.by === "digital-id") return `: by a digital-only printing's ID${as}`;
      if (card.by === "name") return `: by name${as}`;
      if (card.by === "flavor-name") return `: by flavour name${as}`;
      if (card.by === "rebalanced-name") {
        return `: by the paper card's name, Arena's A- marking it rebalanced${as}`;
      }
      const { setCode, collectorNumber, scryfallId } = card.printing!;
      return `: by set and number, as ${setCode} ${collectorNumber} ${scryfallId}`;
    }
    case "several":
      return `: ${card.cards.length} cards have this name`;
    case "not-shown":
      return ": not shown";
    case "digital-only":
      return ": digital-only";
    case "none":
      return ": not found";
  }
}

function describeShop(cover: ShopCover<FoundShop>, counted: number): string[] {
  const { shop, covered, pricedSubtotalCents, unpricedCopies, mayHaveMore } = cover;
  const notes = [
    `${covered} of ${copyCount(counted)}`,
    covered > unpricedCopies ? dollars(pricedSubtotalCents) : undefined,
    unpricedCopies > 0 ? `${copyCount(unpricedCopies)} with no shop price` : undefined,
    mayHaveMore ? "may have more" : undefined,
    shop.distanceMiles === undefined ? undefined : `${shop.distanceMiles.toFixed(1)} mi`,
  ];
  const noted = notes.filter((note) => note !== undefined);
  const lines = [`  ${shop.slug}: ${noted.join(", ")}`];
  const short = cover.needs.filter(({ need, covered }) => covered < need.entry.quantity);
  const shortNotes = short.map(describeShort);
  if (short.length > 0) lines.push(`    short: ${shortNotes.join("; ")}`);
  return lines;
}

function describeShort({ need, covered, mayHaveMore }: NeedCover): string {
  const of = covered > 0 ? `${need.entry.quantity - covered} of ` : "";
  return `${of}${describeEntry(need.entry)}${mayHaveMore ? " (may have more)" : ""}`;
}

function dollars(cents: number): string {
  return `$${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

// What npm run deck reads and writes besides its arguments: the database, which only a
// check connects to, standard input for --paste -, and the lines it prints.
interface DeckIo {
  withDb<T>(work: (db: Db) => Promise<T>): Promise<T>;
  readStdin(): Promise<string>;
  print(text: string): void;
}

// Runs npm run deck on its arguments. A wrong flag or flag value, a deck it can't read
// or a check past its time limit throws.
export async function runDeckCommand(args: string[], { withDb, readStdin, print }: DeckIo) {
  const { values } = parseArgs({
    args,
    options: {
      saved: { type: "string" },
      paste: { type: "string" },
      include: { type: "string", multiple: true },
      mode: { type: "string" },
      place: { type: "string" },
      miles: { type: "string" },
      "parse-only": { type: "boolean", default: false },
    },
  });
  const include = readIncluded(values.include);
  const sections = includedSections(include);
  const mode = readMode(values.mode);
  const area = readArea(values.place, values.miles);
  const deck = await readDeck(values.saved, values.paste, readStdin);
  if (values["parse-only"]) {
    print(describe(deck, sections).join("\n"));
    return;
  }
  await withDb(async (db) => {
    const check = await checkDeck(db, deck, { include, mode, area });
    if (!check.ok) throw new Error("the check took longer than its time limit");
    const found = new Map(check.entries.map(({ entry, card }) => [entry, card]));
    const lines = describe(deck, sections, (entry) => describeFound(found.get(entry)!, entry));
    const counted = check.entries.reduce((sum, { entry }) => sum + entry.quantity, 0);
    const missed = check.entries.filter(({ card }) => card.found !== "card");
    const missedCopies = missed.reduce((sum, { entry }) => sum + entry.quantity, 0);
    lines.push(`Found: ${counted - missedCopies} of ${copyCount(counted)}`);
    lines.push(
      mode === "any"
        ? "Any printing counts, cheapest copies first."
        : `Exact printings only: ${copyCount(check.cover.exactShortfall)} name no printing we hold.`,
    );
    const covering = check.cover.shops.filter(({ covered }) => covered > 0);
    lines.push(`Shops, most copies covered first:`);
    for (const cover of covering) lines.push(...describeShop(cover, counted));
    const none = check.cover.shops.length - covering.length;
    if (none === 1) lines.push("  1 more counted shop covers none");
    if (none > 1) lines.push(`  ${none} more counted shops cover none`);
    if (check.shopsLeftOut > 0) {
      const leftOut =
        check.shopsLeftOut === 1 ? "1 counted shop" : `${check.shopsLeftOut} counted shops`;
      lines.push(`Stock read stopped at its most lines: ${leftOut} left out`);
    }
    print(lines.join("\n"));
  });
}

if (import.meta.main) {
  try {
    await runDeckCommand(process.argv.slice(2), {
      async withDb(work) {
        const db = getDb();
        try {
          return await work(db);
        } finally {
          await db.$client.end();
        }
      },
      readStdin: () => text(process.stdin),
      print: (lines) => console.log(lines),
    });
  } catch (error) {
    console.error(`deck: ${errorMessage(error)}`);
    process.exit(1);
  }
}
