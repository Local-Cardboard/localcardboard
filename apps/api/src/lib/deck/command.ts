import { readFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { z } from "zod";
import { getDb } from "@/db/client";
import type { Db } from "@/db/query";
import type { FoundShop } from "@/db/shops";
import { madeUpShops } from "@/db/stock";
import type { WrittenCard } from "@/db/written-cards";
import { readArea } from "@/lib/command-args";
import { checkDeck } from "@/lib/deck/check";
import { PRINTING_MODES, type NeedCover, type ShopCover, type TakenLine } from "@/lib/deck/cover";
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
import type { LoopbackEndpoint } from "@/lib/http-client/moxfield";
import { getMoxfieldDeck } from "@/lib/moxfield/deck";
import { moxfieldSaves } from "@/lib/moxfield/gate";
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
  const result =
    paste === undefined
      ? readMoxfieldDeck(JSON.parse(readFileSync(saved!, "utf8")))
      : readPastedDeck(paste === "-" ? await readStdin() : readFileSync(paste, "utf8"));
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

async function readLinkedDeck(db: Db, link: string, endpoint?: LoopbackEndpoint) {
  const result = await getMoxfieldDeck(db, link, { endpoint });
  if (!result.ok) throw new Error(result.message);
  return result.deck;
}

function describe(
  deck: DeckList,
  sections: ReadonlySet<DeckSection>,
  noteOf: (entry: DeckEntry) => string = () => "",
  basicLands: ReadonlySet<DeckEntry> = new Set(),
): string[] {
  const lines: string[] = [];
  if (deck.source.kind === "moxfield") {
    const { name, format, visibility } = deck.source;
    lines.push(`${name} (${format}, ${visibility})`);
  }
  const counted = deck.entries.filter(
    (entry) => sections.has(entry.section) && !basicLands.has(entry),
  );
  lines.push(`Counted: ${copies(counted)} in ${entries(counted)}`);
  for (const [section, sectionEntries] of bySection(counted)) {
    lines.push(`${section}: ${copies(sectionEntries)} in ${entries(sectionEntries)}`);
    for (const entry of sectionEntries) lines.push(`  ${describeEntry(entry)}${noteOf(entry)}`);
  }
  if (basicLands.size > 0) {
    const lands = [...basicLands];
    lines.push(`Basic lands, never counted: ${copies(lands)} in ${entries(lands)}`);
    for (const entry of lands) lines.push(`  ${describeEntry(entry)}${noteOf(entry)}`);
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

function describeShop(
  cover: ShopCover<FoundShop>,
  counted: number,
  { withLines, madeUp }: { withLines: boolean; madeUp: ReadonlySet<string> },
): string[] {
  const { shop, covered, pricedSubtotalCents, unpricedCopies, mayHaveMore } = cover;
  const notes = [
    `${covered} of ${copyCount(counted)}`,
    covered > unpricedCopies ? dollars(pricedSubtotalCents) : undefined,
    unpricedCopies > 0 ? `${copyCount(unpricedCopies)} with no shop price` : undefined,
    mayHaveMore ? "may have more" : undefined,
    shop.distanceMiles === undefined ? undefined : `${shop.distanceMiles.toFixed(1)} mi`,
    madeUp.has(shop.slug) ? "includes made-up stock" : undefined,
  ];
  const noted = notes.filter((note) => note !== undefined);
  const lines = [`  ${shop.slug}: ${noted.join(", ")}`];
  const short = cover.needs.filter(({ need, covered }) => covered < need.entry.quantity);
  const shortNotes = short.map(describeShort);
  if (short.length > 0) lines.push(`    short: ${shortNotes.join("; ")}`);
  if (!withLines) return lines;
  for (const { need, lines: taken } of cover.needs) {
    if (taken.length === 0) continue;
    lines.push(`    ${describeEntry(need.entry)}`, ...taken.map(describeTaken));
  }
  return lines;
}

function describeTaken(line: TakenLine): string {
  const { copies, setCode, collectorNumber, finish, condition, lang, shopPriceCents } = line;
  const price =
    shopPriceCents === null ? "no shop price" : `${dollars(BigInt(shopPriceCents))} each`;
  const updated = `last updated ${line.lastUpdated.toISOString()}`;
  const mark = line.madeUp ? ", made-up stock" : "";
  return `      ${copies} of ${setCode} ${collectorNumber}, ${finish}, ${condition}, ${lang}, ${price}, ${updated}${mark}`;
}

function describeShort({ need, covered, mayHaveMore }: NeedCover): string {
  const of = covered > 0 ? `${need.entry.quantity - covered} of ` : "";
  return `${of}${describeEntry(need.entry)}${mayHaveMore ? " (may have more)" : ""}`;
}

function dollars(cents: bigint): string {
  return `$${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

interface DeckIo {
  withDb<T>(work: (db: Db) => Promise<T>): Promise<T>;
  readStdin(): Promise<string>;
  print(text: string): void;
  endpoint?: LoopbackEndpoint;
}

export async function runDeckCommand(
  args: string[],
  { withDb, readStdin, print, endpoint }: DeckIo,
) {
  const { values } = parseArgs({
    args,
    options: {
      saved: { type: "string" },
      paste: { type: "string" },
      link: { type: "string" },
      include: { type: "string", multiple: true },
      mode: { type: "string" },
      place: { type: "string" },
      miles: { type: "string" },
      "parse-only": { type: "boolean", default: false },
      lines: { type: "boolean", default: false },
    },
  });
  const include = readIncluded(values.include);
  const sections = includedSections(include);
  const mode = readMode(values.mode);
  const area = readArea(values.place, values.miles);
  const { saved, paste, link } = values;
  const named = [saved, paste, link].filter((flag) => flag !== undefined).length;
  if (named > 1) throw new Error("--saved, --paste and --link each name a deck to read: give one");
  if (named === 0) throw new Error("--saved, --paste or --link names the deck to read");
  const fileDeck = link === undefined ? await readDeck(saved, paste, readStdin) : undefined;
  if (fileDeck && values["parse-only"]) {
    print(describe(fileDeck, sections).join("\n"));
    return;
  }
  const printCheck = async (db: Db) => {
    const deck = fileDeck ?? (await readLinkedDeck(db, link!, endpoint));
    if (values["parse-only"]) {
      print(describe(deck, sections).join("\n"));
      return;
    }
    const check = await checkDeck(db, deck, { include, mode, area });
    if (!check.ok) throw new Error("the check took longer than its time limit");
    const looked = [...check.entries, ...check.basicLands];
    const found = new Map(looked.map(({ entry, card }) => [entry, card]));
    const noteOf = (entry: DeckEntry) => describeFound(found.get(entry)!, entry);
    const basicLands = new Set(check.basicLands.map(({ entry }) => entry));
    const lines = describe(deck, sections, noteOf, basicLands);
    if (check.entries.length === 0) {
      print([...lines, "No cards to compare shops on."].join("\n"));
      return;
    }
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
    const shown = { withLines: values.lines, madeUp: await madeUpShops.slugs(db) };
    for (const cover of covering) lines.push(...describeShop(cover, counted, shown));
    const notYet = check.cover.shops.filter(
      ({ shop, covered }) => covered === 0 && shop.noStockYet,
    );
    for (const { shop } of notYet) lines.push(`  ${shop.slug}: we do not have its stock yet`);
    const none = check.cover.shops.length - covering.length - notYet.length;
    if (none === 1) lines.push("  1 more counted shop covers none");
    if (none > 1) lines.push(`  ${none} more counted shops cover none`);
    if (check.shopsLeftOut > 0) {
      const leftOut =
        check.shopsLeftOut === 1 ? "1 counted shop" : `${check.shopsLeftOut} counted shops`;
      lines.push(`Stock read stopped at its most lines: ${leftOut} left out`);
    }
    print(lines.join("\n"));
  };
  // A failed check is told at once. The connection stays open until the pause after its link is
  // stored, which can take as long as the pause.
  await new Promise<void>((resolve, reject) => {
    const checked = withDb(async (db) => {
      await printCheck(db).catch(reject);
      await moxfieldSaves();
    });
    checked.then(resolve, reject);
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
    // No process.exit: the pause after a link may still have to be stored.
    process.exitCode = 1;
  }
}
