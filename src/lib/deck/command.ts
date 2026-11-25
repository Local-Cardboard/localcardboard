// Reads a saved Moxfield deck call body into a deck list and prints it: the deck's name,
// format and visibility, the copies in each board that counts, each printing, the
// optional boards left out, and anything the reader left out. It sends nothing to
// Moxfield.
//
//   npm run deck -- --saved deck.json
//   npm run deck -- --saved deck.json --include maybe,tokens
//   npm run deck -- --saved deck.json --include maybe --include planes
//
// --saved names a file holding the JSON body of Moxfield's deck call. --include adds
// optional boards to the ones that count (decision 127): maybe, tokens, planes or
// schemes, comma-separated or repeated. A deck the reader refuses, a missing file or
// a flag it doesn't know exits with 1.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  includedSections,
  OPTIONAL_SECTIONS,
  type DeckEntry,
  type DeckList,
  type DeckSection,
  type OptionalSection,
} from "@/lib/deck/deck-list";
import { errorMessage } from "@/lib/error-message";
import { readMoxfieldDeck } from "@/lib/moxfield/read-deck";

const optionalSection = z.enum(OPTIONAL_SECTIONS);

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

function readSaved(path: string | undefined): DeckList {
  if (path === undefined) throw new Error("--saved names the saved Moxfield deck to read");
  const result = readMoxfieldDeck(JSON.parse(readFileSync(path, "utf8")));
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

function describe(deck: DeckList, sections: ReadonlySet<DeckSection>): string[] {
  const lines: string[] = [];
  if (deck.source.kind === "moxfield") {
    const { name, format, visibility } = deck.source;
    lines.push(`${name} (${format}, ${visibility})`);
  }
  const counted = deck.entries.filter(({ section }) => sections.has(section));
  lines.push(`Counted: ${copies(counted)} in ${entries(counted)}`);
  for (const [section, sectionEntries] of bySection(counted)) {
    lines.push(`${section}: ${copies(sectionEntries)} in ${entries(sectionEntries)}`);
    for (const entry of sectionEntries) lines.push(`  ${describeEntry(entry)}`);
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
  const total = deckEntries.reduce((sum, { quantity }) => sum + quantity, 0);
  return total === 1 ? "1 copy" : `${total} copies`;
}

function entries(deckEntries: DeckEntry[]): string {
  return deckEntries.length === 1 ? "1 entry" : `${deckEntries.length} entries`;
}

try {
  const { values } = parseArgs({
    options: { saved: { type: "string" }, include: { type: "string", multiple: true } },
  });
  const sections = includedSections(readIncluded(values.include));
  console.log(describe(readSaved(values.saved), sections).join("\n"));
} catch (error) {
  console.error(`deck: ${errorMessage(error)}`);
  process.exit(1);
}
