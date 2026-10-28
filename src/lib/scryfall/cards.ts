import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { cardShape, describeProblem, isScryfallId } from "./shapes";

// A handful of odd cards (e.g. a fresh spoiler still being entered) are skipped
// and listed. More than this means Scryfall changed its format, so the run stops.
export const MAX_BAD_CARDS = 10;

export interface StagedCard {
  id: string;
  // The card as JSON, without prices and purchase links.
  json: string;
}

export interface BadCard {
  line: number;
  // Set when the line has a valid Scryfall ID, so its stored row can be kept.
  id?: string;
  problem: string;
}

export type CardLineResult =
  | { kind: "card"; card: StagedCard; hasTcgplayerId: boolean; set: string }
  | { kind: "digital" }
  | { kind: "bad"; bad: BadCard };

// One line of the bulk file: check its shape, skip it if no shop could stock it,
// and drop the fields we never keep.
export function processCardLine(line: string, lineNumber: number): CardLineResult {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "bad", bad: { line: lineNumber, problem: "not valid JSON" } };
  }

  const result = cardShape.safeParse(value);
  if (!result.success) {
    const rawId = (value as { id?: unknown } | null)?.id;
    return {
      kind: "bad",
      bad: {
        line: lineNumber,
        ...(isScryfallId(rawId) ? { id: rawId } : {}),
        problem: describeProblem(result.error),
      },
    };
  }

  const card = result.data;
  if (card.digital || !card.games.includes("paper")) return { kind: "digital" };

  // Scryfall's prices go stale within a day and ours come from MTGJSON; the
  // purchase links point at online stores. Neither is kept.
  const kept: Record<string, unknown> = { ...card };
  delete kept.prices;
  delete kept.purchase_uris;
  return {
    kind: "card",
    card: { id: card.id, json: JSON.stringify(kept) },
    hasTcgplayerId: card.tcgplayer_id != null,
    set: card.set,
  };
}

export class CardTally {
  lines = 0;
  kept = 0;
  digitalSkipped = 0;
  withoutTcgplayerId = 0;
  badCards: BadCard[] = [];
  setCodes = new Set<string>();

  summary() {
    return {
      lines: this.lines,
      kept: this.kept,
      digitalSkipped: this.digitalSkipped,
      withoutTcgplayerId: this.withoutTcgplayerId,
      badCards: this.badCards,
    };
  }
}

// Streams a .jsonl.gz file one card at a time, so memory stays flat however big
// the file is. Throws once more than MAX_BAD_CARDS cards fail the shape check.
export async function* readCards(path: string, tally: CardTally): AsyncGenerator<StagedCard> {
  const lines = createInterface({
    input: createReadStream(path).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    tally.lines += 1;
    const result = processCardLine(line, tally.lines);
    if (result.kind === "digital") {
      tally.digitalSkipped += 1;
    } else if (result.kind === "bad") {
      tally.badCards.push(result.bad);
      if (tally.badCards.length > MAX_BAD_CARDS) {
        const examples = tally.badCards
          .slice(0, 3)
          .map((bad) => `line ${bad.line}: ${bad.problem}`)
          .join("; ");
        throw new Error(
          `more than ${MAX_BAD_CARDS} cards failed the shape check, so Scryfall may have changed ` +
            `its format; nothing was changed. First problems: ${examples}`,
        );
      }
    } else {
      tally.kept += 1;
      if (!result.hasTcgplayerId) tally.withoutTcgplayerId += 1;
      tally.setCodes.add(result.set);
      yield result.card;
    }
  }
}
