import type { Finish } from "@/db/schema";
import { gzipLines } from "@/lib/gzip-lines";
import { fileName, OddRecordList } from "@/lib/odd-records";
import { isStorableText } from "@/lib/parse";

export const PROVIDER = "tcgplayer";
export const CURRENCY = "USD";

// The highest price we believe. Today's highest real price is $24,500; MTGJSON
// has published a bogus $22 million before.
const MAX_PRICE_CENTS = 100_000_00;

const FINISHES: Record<string, Finish> = { normal: "nonfoil", foil: "foil", etched: "etched" };

export interface StagedPrice {
  line: number;
  uuid: string;
  finish: Finish;
  price: string;
}

export interface StagedIdentifier {
  uuid: string;
  scryfallId: string;
}

export interface SkippedPrice {
  uuid: string;
  finish: Finish;
}

export class MtgjsonTally {
  identifierRows = 0;
  withoutScryfallId = 0;
  priceRows = 0;
  tcgplayerRows = 0;
  tcgplayerByFinish: Record<Finish, number> = { nonfoil: 0, foil: 0, etched: 0 };
  readonly odd = new OddRecordList();
  skippedPrices: SkippedPrice[] = [];

  get oddRecords() {
    return this.odd.records;
  }

  summary() {
    return {
      identifierRows: this.identifierRows,
      withoutScryfallId: this.withoutScryfallId,
      priceRows: this.priceRows,
      tcgplayerRows: this.tcgplayerRows,
      tcgplayerByFinish: { ...this.tcgplayerByFinish },
      oddRecords: this.oddRecords,
    };
  }
}

const PRICE_COLUMNS = [
  "cardFinish",
  "currency",
  "date",
  "gameAvailability",
  "price",
  "priceProvider",
  "providerListing",
  "uuid",
] as const;

export async function* readPrices(
  path: string,
  date: string,
  tally: MtgjsonTally,
): AsyncGenerator<StagedPrice> {
  const file = fileName(path);
  for await (const result of readCsv(path, PRICE_COLUMNS)) {
    tally.priceRows += 1;
    const { line } = result;
    if ("problem" in result) {
      tally.odd.add({ file, line, problem: result.problem });
      continue;
    }
    const { row } = result;
    if (row.date !== date) {
      throw new Error(
        `${file}: line ${line} is dated ${row.date}, but Meta.json says ${date}. MTGJSON may be ` +
          `partway through publishing, so nothing was changed; the next run tries again`,
      );
    }
    if (row.priceProvider !== PROVIDER) continue;
    if (row.providerListing !== "retail" || row.gameAvailability !== "paper") continue;
    tally.tcgplayerRows += 1;
    const checked = checkPrice(row);
    if (typeof checked === "string") {
      tally.odd.add({ file, line, problem: checked });
      const finish = FINISHES[row.cardFinish];
      if (UUID.test(row.uuid) && finish) tally.skippedPrices.push({ uuid: row.uuid, finish });
      continue;
    }
    tally.tcgplayerByFinish[checked.finish] += 1;
    yield { line, ...checked };
  }
}

export async function* readIdentifiers(
  path: string,
  tally: MtgjsonTally,
): AsyncGenerator<StagedIdentifier> {
  const file = fileName(path);
  for await (const result of readCsv(path, ["uuid", "scryfallId"] as const)) {
    tally.identifierRows += 1;
    const { line } = result;
    if ("problem" in result) {
      tally.odd.add({ file, line, problem: result.problem });
      continue;
    }
    const { uuid, scryfallId } = result.row;
    if (!UUID.test(uuid)) {
      tally.odd.add({ file, line, problem: `uuid ${quoted(uuid)} isn't an ID` });
    } else if (scryfallId === "") {
      tally.withoutScryfallId += 1;
    } else if (!UUID.test(scryfallId)) {
      tally.odd.add({ file, line, problem: `scryfallId ${quoted(scryfallId)} isn't an ID` });
    } else {
      yield { uuid, scryfallId };
    }
  }
}

function checkPrice(
  row: Record<(typeof PRICE_COLUMNS)[number], string>,
): Omit<StagedPrice, "line"> | string {
  if (!UUID.test(row.uuid)) return `uuid ${quoted(row.uuid)} isn't an ID`;
  const finish = FINISHES[row.cardFinish];
  if (!finish) return `unknown finish ${quoted(row.cardFinish)}`;
  if (row.currency !== CURRENCY) return `currency ${quoted(row.currency)}, expected ${CURRENCY}`;
  const cents = toCents(row.price);
  if (cents === undefined) return `price ${quoted(row.price)} isn't a number`;
  if (cents < 1) return `price ${quoted(row.price)} is under a cent`;
  if (cents > MAX_PRICE_CENTS) return `price ${quoted(row.price)} is over $100,000`;
  return { uuid: row.uuid, finish, price: formatCents(cents) };
}

// How an odd record quotes a field. The record goes into the run's counts, which
// Postgres can't store with a U+0000 in them. So a field that holds one is quoted as
// JSON, which writes it as \u0000.
function quoted(text: string): string {
  return isStorableText(text) ? `'${text}'` : JSON.stringify(text);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// "2.0300000000000002" → 203 and "0.285" → 29: rounded half up on the decimal
// digits themselves, so floating point can't nudge a price.
function toCents(text: string): number | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return undefined;
  const fraction = (match[2] ?? "").padEnd(3, "0");
  return Number(match[1]) * 100 + Number(fraction.slice(0, 2)) + (Number(fraction[2]) >= 5 ? 1 : 0);
}

function formatCents(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

type CsvLine<C extends string> =
  | { line: number; row: Record<C, string> }
  | { line: number; problem: string };

// MTGJSON's CSVs hold only IDs, words and numbers, with no quoting, so a row is
// split on commas. Columns are found by name in the header; a missing one fails.
async function* readCsv<C extends string>(
  path: string,
  columns: readonly C[],
): AsyncGenerator<CsvLine<C>> {
  const lines = gzipLines(path);
  let header: string[] | undefined;
  let positions: number[] = [];
  let lineNumber = 0;
  for await (const text of lines) {
    lineNumber += 1;
    const fields = text.split(",");
    if (!header) {
      header = fields;
      positions = columns.map((column) => {
        const position = fields.indexOf(column);
        if (position < 0) {
          throw new Error(
            `${fileName(path)}: no '${column}' column, so MTGJSON's format may have changed; ` +
              `nothing was changed`,
          );
        }
        return position;
      });
      continue;
    }
    if (text === "") continue;
    if (fields.length !== header.length) {
      yield {
        line: lineNumber,
        problem: `${fields.length} fields, expected ${header.length}`,
      };
      continue;
    }
    const row = Object.fromEntries(columns.map((column, i) => [column, fields[positions[i]!]]));
    yield { line: lineNumber, row: row as Record<C, string> };
  }
}
