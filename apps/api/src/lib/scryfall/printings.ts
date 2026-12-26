import { hash } from "node:crypto";
import { gzipLines } from "@/lib/gzip-lines";
import { fileName, OddRecordList, type OddRecord } from "@/lib/odd-records";
import { describeProblem, unstorableText } from "@/lib/parse";
import { fastValidatePrinting, isScryfallId, printingShape, type Printing } from "./shapes";

// Bump when normalization, stripping or validation rules change so stored rows are
// re-validated and rewritten on the next run.
export const PRINTING_HASH_VERSION = "v1";
const HASH_PREFIX = `${PRINTING_HASH_VERSION}|`;
const ID_FIELD = /"id"\s*:\s*"([0-9a-fA-F-]{36})"/;

export interface StagedPrinting {
  id: string;
  setId: string;
  json: string;
  sourceHash: string;
}

export interface UnchangedPrinting {
  id: string;
  unchanged: true;
}

export type ReadPrinting = StagedPrinting | UnchangedPrinting;

/** Known printing hashes by lowercase Scryfall ID, encoded by `knownPrintingEntry`. */
export type KnownPrintingHashes = ReadonlyMap<string, string>;

export function knownPrintingEntry(overrideSet: string, sourceHash: string): string | undefined {
  if (!sourceHash.startsWith(HASH_PREFIX)) return undefined;
  return `${overrideSet}\0${sourceHash}`;
}

function printingLineDigest(line: string, overrideSet: string): string {
  return hash("sha256", `${PRINTING_HASH_VERSION}\0${overrideSet}\0${line}`, "base64url");
}

function encodePrintingHash(
  digest: string,
  hasTcgplayerProductId: boolean,
  keywords: readonly string[],
): string {
  const flag = hasTcgplayerProductId ? "1" : "0";
  return keywords.length > 0
    ? `${HASH_PREFIX}${digest}|${flag}|${keywords.join("|")}`
    : `${HASH_PREFIX}${digest}|${flag}`;
}

function extractCandidateId(line: string): string | undefined {
  const fast = line.indexOf('"id":"');
  if (fast !== -1 && fast + 42 < line.length && line.charCodeAt(fast + 42) === 34) {
    return line.slice(fast + 6, fast + 42).toLowerCase();
  }
  const match = ID_FIELD.exec(line);
  return match ? match[1]!.toLowerCase() : undefined;
}

const EMPTY_KEYWORDS: readonly string[] = [];

function tryMatchKnownPrinting(
  line: string,
  knownHashes: KnownPrintingHashes,
):
  | { id: string; hasTcgplayerProductId: boolean; keywords: readonly string[]; set: string }
  | undefined {
  const id = extractCandidateId(line);
  if (!id) return undefined;
  const entry = knownHashes.get(id);
  if (!entry) return undefined;
  const nul = entry.indexOf("\0");
  const firstBar = entry.indexOf("|", nul + 1);
  const secondBar = entry.indexOf("|", firstBar + 1);
  if (firstBar === -1 || secondBar === -1) return undefined;
  const overrideSet = entry.slice(0, nul);
  const expectedDigest = entry.slice(firstBar + 1, secondBar);
  if (printingLineDigest(line, overrideSet) !== expectedDigest) return undefined;
  const thirdBar = entry.indexOf("|", secondBar + 1);
  const hasTcgplayerProductId = entry.charCodeAt(secondBar + 1) === 49; // '1'
  const keywords = thirdBar === -1 ? EMPTY_KEYWORDS : entry.slice(thirdBar + 1).split("|");
  return { id, hasTcgplayerProductId, keywords, set: overrideSet };
}

// What prints, sets and is:unique read of a printing the import skips as not in paper,
// as Scryfall counts those too (research note §2, "Print counts").
// The oracle ID is a reversible card's sides' when they agree, and null when they don't.
// card_printing.oracle_id is null too when they write one ID in different capitals. The set
// ID tells whether its own set is a paper one, as its code may be another set's.
export interface DigitalPrinting {
  id: string;
  oracleId: string | null;
  set: string;
  setId: string;
  variation: boolean;
}

export type PrintingLineResult =
  | {
      kind: "printing";
      printing: StagedPrinting;
      hasTcgplayerProductId: boolean;
      keywords: string[];
      // The code the file gives its set, for the --check report.
      set: string;
    }
  | { kind: "digital"; keywords: string[]; printing: DigitalPrinting }
  | { kind: "odd"; odd: Omit<OddRecord, "file"> };

/** The code the set list gives each set, by set ID in lower case. */
export type SetCodes = ReadonlyMap<string, string>;

export function processPrintingLine(
  line: string,
  lineNumber: number,
  setCodes?: SetCodes,
): PrintingLineResult {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { kind: "odd", odd: { line: lineNumber, problem: "not valid JSON" } };
  }

  let printing =
    !line.includes("__proto__") && !line.includes("\\u") ? fastValidatePrinting(value) : undefined;
  if (printing === undefined) {
    const result = printingShape.safeParse(value);
    if (!result.success) {
      const rawId = (value as { id?: unknown } | null)?.id;
      return {
        kind: "odd",
        odd: {
          line: lineNumber,
          ...(isScryfallId(rawId) ? { id: rawId.toLowerCase() } : {}),
          problem: describeProblem(result.error),
        },
      };
    }
    printing = result.data;
  }
  const id = printing.id.toLowerCase();
  const unstorable = (problem: string): PrintingLineResult => ({
    kind: "odd",
    odd: { line: lineNumber, id, problem },
  });
  // The set list can hold a set's new code before the card file does. A printing belongs to
  // its set by ID, but search finds a set's printings by its code.
  const setId = printing.set_id.toLowerCase();
  const overrideSet = setCodes?.get(setId);
  const set = overrideSet ?? printing.set;
  if (printing.digital || !printing.games.includes("paper")) {
    const problem = unstorableText({ keywords: printing.keywords, set });
    if (problem) return unstorable(problem);
    return {
      kind: "digital",
      keywords: printing.keywords,
      printing: {
        id,
        oracleId: oracleIdOf(printing),
        set,
        setId,
        variation: printing.variation ?? false,
      },
    };
  }

  // Scryfall's prices go stale within a day and ours come from MTGJSON; the
  // purchase links point at online stores. Neither is kept.
  const kept: Record<string, unknown> = { ...printing, id, set };
  delete kept.prices;
  delete kept.purchase_uris;
  const json = JSON.stringify(kept);
  const problem = unstorableText(kept, json);
  if (problem) return unstorable(problem);
  // An etched-only printing has just the etched product ID, and that counts.
  const hasTcgplayerProductId =
    printing.tcgplayer_id != null || printing.tcgplayer_etched_id != null;
  const sourceHash = encodePrintingHash(
    printingLineDigest(line, overrideSet ?? ""),
    hasTcgplayerProductId,
    printing.keywords,
  );
  return {
    kind: "printing",
    printing: { id, setId, json, sourceHash },
    hasTcgplayerProductId,
    keywords: printing.keywords,
    set: printing.set,
  };
}

function oracleIdOf({ oracle_id, card_faces }: Printing): string | null {
  if (oracle_id) return oracle_id.toLowerCase();
  const [front, back] = (card_faces ?? []).map((face) => face.oracle_id?.toLowerCase());
  return card_faces?.length === 2 && front && front === back ? front : null;
}

type Counted =
  | { kind: "printing"; set: string; hasTcgplayerProductId: boolean; keywords: readonly string[] }
  | { kind: "digital"; printing: DigitalPrinting; keywords: readonly string[] };

class CountedValues {
  private readonly counts = new Map<string, number>();

  add(value: string, by: 1 | -1): void {
    const count = (this.counts.get(value) ?? 0) + by;
    if (count > 0) this.counts.set(value, count);
    else this.counts.delete(value);
  }

  values(): ReadonlySet<string> {
    return new Set(this.counts.keys());
  }
}

export class PrintingTally {
  lines = 0;
  kept = 0;
  repeated = 0;
  digitalSkipped = 0;
  withoutTcgplayerProductId = 0;
  readonly odd = new OddRecordList();
  digitalPrintings: DigitalPrinting[] = [];
  private readonly setCodeCounts = new CountedValues();
  private readonly paperKeywordCounts = new CountedValues();
  private readonly digitalKeywordCounts = new CountedValues();
  private readonly firstLines = new Map<string, number>();
  private readonly oddLines = new Map<string, number>();
  private readonly unsettled = new Set<string>();
  private readonly repeatLines = new Set<number>();

  get oddRecords() {
    return this.odd.records;
  }

  get setCodes(): ReadonlySet<string> {
    return this.setCodeCounts.values();
  }

  get paperKeywords(): ReadonlySet<string> {
    return this.paperKeywordCounts.values();
  }

  get digitalKeywords(): ReadonlySet<string> {
    return this.digitalKeywordCounts.values();
  }

  addOdd(odd: OddRecord): void {
    this.odd.add(odd);
    if (!odd.id || this.oddLines.has(odd.id)) return;
    this.oddLines.set(odd.id, odd.line);
    if (this.firstLines.has(odd.id)) this.unsettled.add(odd.id);
  }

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

  async settle(
    lines: () => AsyncIterable<string>,
    file: string,
    setCodes?: SetCodes,
  ): Promise<void> {
    if (this.unsettled.size === 0) return;
    const wanted = new Set(this.repeatLines);
    for (const id of this.unsettled) wanted.add(this.firstLines.get(id)!);
    const firsts = new Map<string, { digest: string; counted: Counted }>();
    const differing = new Map<string, number>();
    let line = 0;
    for await (const text of lines()) {
      if (text.trim() === "") continue;
      line += 1;
      if (!wanted.has(line)) continue;
      const result = processPrintingLine(text, line, setCodes);
      if (result.kind === "odd") continue;
      const { id } = result.printing;
      const digest = hash("sha256", storedOf(result), "base64");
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
    if (counted.kind === "digital") {
      const { printing, keywords } = counted;
      this.digitalSkipped += by;
      for (const keyword of keywords) this.digitalKeywordCounts.add(keyword, by);
      if (by === 1) this.digitalPrintings.push(printing);
      else this.digitalPrintings = this.digitalPrintings.filter((each) => each.id !== printing.id);
      return;
    }
    this.kept += by;
    if (!counted.hasTcgplayerProductId) this.withoutTcgplayerProductId += by;
    this.setCodeCounts.add(counted.set, by);
    for (const keyword of counted.keywords) this.paperKeywordCounts.add(keyword, by);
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

export type ReadingCounts = ReturnType<PrintingTally["summary"]>;

export function readPrintings(
  path: string,
  tally: PrintingTally,
  setCodes?: SetCodes,
): AsyncGenerator<StagedPrinting>;
export function readPrintings(
  path: string,
  tally: PrintingTally,
  setCodes: SetCodes | undefined,
  knownHashes: KnownPrintingHashes | undefined,
): AsyncGenerator<ReadPrinting>;
export async function* readPrintings(
  path: string,
  tally: PrintingTally,
  setCodes?: SetCodes,
  knownHashes?: KnownPrintingHashes,
): AsyncGenerator<ReadPrinting> {
  const file = fileName(path);
  const hasKnown = knownHashes !== undefined && knownHashes.size > 0;
  for await (const line of gzipLines(path)) {
    if (line.trim() === "") continue;
    tally.lines += 1;
    if (hasKnown) {
      const matched = tryMatchKnownPrinting(line, knownHashes);
      if (matched) {
        const first = tally.addRead(matched.id, tally.lines, {
          kind: "printing",
          set: matched.set,
          hasTcgplayerProductId: matched.hasTcgplayerProductId,
          keywords: matched.keywords,
        });
        if (first) yield { id: matched.id, unchanged: true };
        continue;
      }
    }
    const result = processPrintingLine(line, tally.lines, setCodes);
    if (result.kind === "odd") {
      tally.addOdd({ file, ...result.odd });
      continue;
    }
    const first = tally.addRead(result.printing.id, tally.lines, countedOf(result));
    if (first && result.kind === "printing") yield result.printing;
  }
  await tally.settle(() => gzipLines(path), file, setCodes);
}

type PassedLine = Exclude<PrintingLineResult, { kind: "odd" }>;

function countedOf(result: PassedLine): Counted {
  if (result.kind === "digital") return result;
  const { set, hasTcgplayerProductId, keywords } = result;
  return { kind: "printing", set, hasTcgplayerProductId, keywords };
}

// What the import would store of a line, as text that is the same when what is stored
// is: jsonb keeps no order of keys, so each object's are sorted. Of a digital-only
// printing, its row and its keywords, a set in kw:.
function storedOf(result: PassedLine): string {
  if (result.kind === "printing") return sortedJson(JSON.parse(result.printing.json));
  return sortedJson({ ...result.printing, keywords: [...new Set(result.keywords)].sort() });
}

function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_, each: unknown) =>
    each !== null && typeof each === "object" && !Array.isArray(each)
      ? Object.fromEntries(Object.entries(each).sort(([a], [b]) => (a < b ? -1 : 1)))
      : each,
  );
}
