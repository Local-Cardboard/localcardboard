import { basename } from "node:path";

// A handful of odd records are skipped and listed rather than failing the run
// (decision 39). More than this means the source changed its format, so the run
// stops and changes nothing.
const MAX_ODD_RECORDS = 10;

export interface OddRecord {
  // The file it was in, e.g. "cardPrices.csv", and its line there.
  file: string;
  line: number;
  // A Scryfall printing's or tag's ID, when it has a valid one, so its stored rows can
  // be kept.
  id?: string;
  problem: string;
}

// Throws once there are more odd records than we allow.
export function checkOddLimit(records: readonly OddRecord[]): void {
  if (records.length <= MAX_ODD_RECORDS) return;
  const examples = records.slice(0, 3).map(describeOdd).join("; ");
  throw new Error(
    `more than ${MAX_ODD_RECORDS} odd records, so the format may have changed; ` +
      `nothing was changed. First problems: ${examples}`,
  );
}

// "cardPrices.csv line 4: price 'lots' isn't a number"
export function describeOdd(odd: OddRecord): string {
  return `${odd.file} line ${odd.line}${odd.id ? ` (${odd.id})` : ""}: ${odd.problem}`;
}

// The name odd records are listed under: "cardPrices.csv" for a path or address
// ending in "cardPrices.csv.gz".
export function fileName(path: string): string {
  return basename(path).replace(/\.gz$/, "");
}
