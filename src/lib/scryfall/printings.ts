import { hash } from "node:crypto";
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

// What the counts take from a line that passed its checks.
type Counted = "kept" | "keptWithoutTcgplayerProductId" | DigitalPrinting;

export class PrintingTally {
  lines = 0;
  kept = 0;
  // Lines with a printing ID that an earlier line which passed its checks has.
  repeated = 0;
  digitalSkipped = 0;
  withoutTcgplayerProductId = 0;
  readonly odd = new OddRecordList();
  setCodes = new Set<string>();
  // The keywords of the digital-only printings skipped; the kept ones carry their own.
  digitalKeywords = new Set<string>();
  // The digital-only printings skipped, for the print counts.
  digitalPrintings: DigitalPrinting[] = [];
  // Each printing ID's first line that passed its checks, and its first that failed them.
  private readonly firstLines = new Map<string, number>();
  private readonly oddLines = new Map<string, number>();
  // The printing IDs with a line that passed its checks and another line, and those
  // other lines that passed: `settle` reads them again (decision 143).
  private readonly unsettled = new Set<string>();
  private readonly repeatLines = new Set<number>();

  get oddRecords() {
    return this.odd.records;
  }

  // A line that fails its checks (decision 39).
  addOdd(odd: OddRecord): void {
    this.odd.add(odd);
    if (!odd.id || this.oddLines.has(odd.id)) return;
    this.oddLines.set(odd.id, odd.line);
    if (this.firstLines.has(odd.id)) this.unsettled.add(odd.id);
  }

  // A line that passed its checks. True when it is the first with its printing ID: that
  // one is counted, and its printing staged. A later one is repeated, left to `settle`.
  addRead(id: string, line: number, counted: Counted): boolean {
    if (this.firstLines.has(id)) {
      this.repeated += 1;
      this.repeatLines.add(line);
      this.unsettled.add(id);
      return false;
    }
    this.firstLines.set(id, line);
    if (this.oddLines.has(id)) this.unsettled.add(id);
    this.count(counted, 1);
    return true;
  }

  // Reads the lines of the printing IDs that have more than one again, from `lines`, the
  // same card file. An ID with a line that failed its checks, or two lines that would
  // store different data, is one more odd record, at its first line that passed, and
  // leaves the counts: the save keeps its stored rows (decision 143). Most nights no ID
  // has two lines, and the file is read once.
  async settle(lines: () => AsyncIterable<string>, file: string): Promise<void> {
    if (this.unsettled.size === 0) return;
    const wanted = new Set(this.repeatLines);
    for (const id of this.unsettled) wanted.add(this.firstLines.get(id)!);
    const firsts = new Map<string, { digest: string; counted: Counted }>();
    const differing = new Map<string, number>();
    let line = 0;
    // Numbered as the first reading numbers them.
    for await (const text of lines()) {
      if (text.trim() === "") continue;
      line += 1;
      if (!wanted.has(line)) continue;
      const result = processPrintingLine(text, line);
      if (result.kind === "odd") continue;
      const { id } = result.printing;
      const digest = digestOf(storedOf(result));
      const first = firsts.get(id);
      if (!first) firsts.set(id, { digest, counted: countedOf(result) });
      else if (digest !== first.digest && !differing.has(id)) differing.set(id, line);
    }
    for (const id of this.unsettled) {
      const other = Math.min(this.oddLines.get(id) ?? Infinity, differing.get(id) ?? Infinity);
      if (other === Infinity) continue;
      this.count(firsts.get(id)!.counted, -1);
      this.odd.add({
        file,
        line: this.firstLines.get(id)!,
        id,
        problem: `line ${other} has this printing ID too, with other data`,
      });
    }
  }

  private count(counted: Counted, by: 1 | -1): void {
    if (typeof counted === "object") {
      this.digitalSkipped += by;
      if (by === 1) this.digitalPrintings.push(counted);
      else this.digitalPrintings = this.digitalPrintings.filter((each) => each.id !== counted.id);
      return;
    }
    this.kept += by;
    if (counted === "keptWithoutTcgplayerProductId") this.withoutTcgplayerProductId += by;
  }

  summary() {
    return {
      lines: this.lines,
      kept: this.kept,
      repeated: this.repeated,
      digitalSkipped: this.digitalSkipped,
      withoutTcgplayerProductId: this.withoutTcgplayerProductId,
      oddRecords: this.oddRecords,
    };
  }
}

// What reading the card file found. The run log and the --check report both carry it.
export type ReadingCounts = ReturnType<PrintingTally["summary"]>;

// Streams a .jsonl.gz file one printing at a time, so memory holds one line, besides a
// line number for each printing ID. It reads the file again only when a printing ID is
// on more than one line (decision 143). Throws once there are too many odd records. A
// generator, so the file is opened only once the first printing is asked for: readline
// drops lines no one is reading yet, and COPY takes a moment to start (Greptile on #188).
export async function* readPrintings(
  path: string,
  tally: PrintingTally,
): AsyncGenerator<StagedPrinting> {
  const lines = () =>
    createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
  yield* tallyPrintings(lines(), fileName(path), tally);
  await tally.settle(lines, fileName(path));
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
    if (result.kind === "odd") {
      tally.addOdd({ file, ...result.odd });
      continue;
    }
    if (result.kind === "digital") {
      for (const keyword of result.keywords) tally.digitalKeywords.add(keyword);
    } else {
      tally.setCodes.add(result.set);
    }
    const first = tally.addRead(result.printing.id, tally.lines, countedOf(result));
    if (first && result.kind === "printing") yield result.printing;
  }
}

type PassedLine = Exclude<PrintingLineResult, { kind: "odd" }>;

function countedOf(result: PassedLine): Counted {
  if (result.kind === "digital") return result.printing;
  return result.hasTcgplayerProductId ? "kept" : "keptWithoutTcgplayerProductId";
}

// What the import would store of a line, as text: two lines would store the same data
// when it is the same.
function storedOf(result: PassedLine): string {
  return result.kind === "digital" ? JSON.stringify(result.printing) : result.printing.json;
}

function digestOf(text: string): string {
  return hash("sha256", text, "base64");
}
