import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import { fileName, OddRecordList, type OddRecord } from "@/lib/odd-records";
import { describeProblem, unstorableText } from "@/lib/parse";
import { isScryfallId, printingShape } from "./shapes";

export interface StagedPrinting {
  id: string;
  // The printing as JSON, without prices and purchase links.
  json: string;
}

// What prints, sets and is:unique read of a printing the import skips as not in paper
// (decision 31's note), as Scryfall counts those too (research note §2, "Print
// counts"). The oracle ID is missing only on a reversible card.
export interface DigitalPrinting {
  id: string;
  oracleId: string | null;
  set: string;
  variation: boolean;
}

// A printing that fails the shape check (e.g. a fresh spoiler still being entered), or
// whose kept text Postgres can't store, is an odd record (decision 39).
export type PrintingLineResult =
  | { kind: "printing"; printing: StagedPrinting; hasTcgplayerProductId: boolean; set: string }
  // A digital-only printing's keywords are kept for kw: (research note §2), and what the
  // print counts read of it (#166).
  | { kind: "digital"; keywords: string[]; printing: DigitalPrinting }
  | { kind: "odd"; odd: Omit<OddRecord, "file"> };

// One line of the bulk file: check its shape, skip it if no shop could stock it,
// and drop the fields we never keep.
export function processPrintingLine(line: string, lineNumber: number): PrintingLineResult {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "odd", odd: { line: lineNumber, problem: "not valid JSON" } };
  }

  const result = printingShape.safeParse(value);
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

  const printing = result.data;
  const unstorable = (problem: string): PrintingLineResult => ({
    kind: "odd",
    odd: { line: lineNumber, id: printing.id, problem },
  });
  if (printing.digital || !printing.games.includes("paper")) {
    // Of a digital-only printing, its keywords and set are the text the import keeps.
    const problem = unstorableText({ keywords: printing.keywords, set: printing.set });
    if (problem) return unstorable(problem);
    return {
      kind: "digital",
      keywords: printing.keywords,
      printing: {
        id: printing.id,
        oracleId: printing.oracle_id ?? null,
        set: printing.set,
        variation: printing.variation ?? false,
      },
    };
  }

  // Scryfall's prices go stale within a day and ours come from MTGJSON; the
  // purchase links point at online stores. Neither is kept.
  const kept: Record<string, unknown> = { ...printing };
  delete kept.prices;
  delete kept.purchase_uris;
  const json = JSON.stringify(kept);
  const problem = unstorableText(kept, json);
  if (problem) return unstorable(problem);
  return {
    kind: "printing",
    printing: { id: printing.id, json },
    // An etched-only printing has just the etched product ID, and that counts.
    hasTcgplayerProductId: printing.tcgplayer_id != null || printing.tcgplayer_etched_id != null,
    set: printing.set,
  };
}

export class PrintingTally {
  lines = 0;
  kept = 0;
  digitalSkipped = 0;
  withoutTcgplayerProductId = 0;
  readonly odd = new OddRecordList();
  setCodes = new Set<string>();
  // The keywords of the digital-only printings skipped; the kept ones carry their own.
  digitalKeywords = new Set<string>();
  // The digital-only printings skipped, for the print counts.
  digitalPrintings: DigitalPrinting[] = [];

  get oddRecords() {
    return this.odd.records;
  }

  summary() {
    return {
      lines: this.lines,
      kept: this.kept,
      digitalSkipped: this.digitalSkipped,
      withoutTcgplayerProductId: this.withoutTcgplayerProductId,
      oddRecords: this.oddRecords,
    };
  }
}

// What reading the card file found. The run log and the --check report both carry it.
export type ReadingCounts = ReturnType<PrintingTally["summary"]>;

// Streams a .jsonl.gz file one printing at a time, so memory stays flat however
// big the file is. Throws once there are too many odd records. A generator, so the
// file is opened only once the first printing is asked for: readline drops lines no
// one is reading yet, and COPY takes a moment to start (Greptile on #188).
export async function* readPrintings(
  path: string,
  tally: PrintingTally,
): AsyncGenerator<StagedPrinting> {
  const lines = createInterface({
    input: createReadStream(path).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
  yield* tallyPrintings(lines, fileName(path), tally);
}

// Each line of the card file `file` through the shape check and the tally, yielding the
// printings kept.
async function* tallyPrintings(
  lines: AsyncIterable<string> | Iterable<string>,
  file: string,
  tally: PrintingTally,
): AsyncGenerator<StagedPrinting> {
  for await (const line of lines) {
    if (line.trim() === "") continue;
    tally.lines += 1;
    const result = processPrintingLine(line, tally.lines);
    if (result.kind === "digital") {
      tally.digitalSkipped += 1;
      for (const keyword of result.keywords) tally.digitalKeywords.add(keyword);
      tally.digitalPrintings.push(result.printing);
    } else if (result.kind === "odd") {
      tally.odd.add({ file, ...result.odd });
    } else {
      tally.kept += 1;
      if (!result.hasTcgplayerProductId) tally.withoutTcgplayerProductId += 1;
      tally.setCodes.add(result.set);
      yield result.printing;
    }
  }
}
