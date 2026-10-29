import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { checkOddLimit, fileName, type OddRecord } from "@/lib/odd-records";
import { describeProblem } from "@/lib/parse";
import { cardShape, isScryfallId } from "./shapes";

export interface StagedCard {
  id: string;
  // The card as JSON, without prices and purchase links.
  json: string;
}

// A card that fails the shape check (e.g. a fresh spoiler still being entered) is
// an odd record (decision 39).
export type CardLineResult =
  | { kind: "card"; card: StagedCard; hasTcgplayerId: boolean; set: string }
  | { kind: "digital" }
  | { kind: "odd"; odd: Omit<OddRecord, "file"> };

// One line of the bulk file: check its shape, skip it if no shop could stock it,
// and drop the fields we never keep.
export function processCardLine(line: string, lineNumber: number): CardLineResult {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "odd", odd: { line: lineNumber, problem: "not valid JSON" } };
  }

  const result = cardShape.safeParse(value);
  if (!result.success) {
    const rawId = (value as { id?: unknown } | null)?.id;
    return {
      kind: "odd",
      odd: {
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
    // An etched-only printing has just the etched product ID, and that counts.
    hasTcgplayerId: card.tcgplayer_id != null || card.tcgplayer_etched_id != null,
    set: card.set,
  };
}

export class CardTally {
  lines = 0;
  kept = 0;
  digitalSkipped = 0;
  withoutTcgplayerId = 0;
  oddRecords: OddRecord[] = [];
  setCodes = new Set<string>();

  summary() {
    return {
      lines: this.lines,
      kept: this.kept,
      digitalSkipped: this.digitalSkipped,
      withoutTcgplayerId: this.withoutTcgplayerId,
      oddRecords: this.oddRecords,
    };
  }
}

// Streams a .jsonl.gz file one card at a time, so memory stays flat however big
// the file is. Throws once there are too many odd records.
export async function* readCards(path: string, tally: CardTally): AsyncGenerator<StagedCard> {
  const file = fileName(path);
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
    } else if (result.kind === "odd") {
      tally.oddRecords.push({ file, ...result.odd });
      checkOddLimit(tally.oddRecords);
    } else {
      tally.kept += 1;
      if (!result.hasTcgplayerId) tally.withoutTcgplayerId += 1;
      tally.setCodes.add(result.set);
      yield result.card;
    }
  }
}
