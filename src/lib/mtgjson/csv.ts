import { createReadStream } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";
import type { Finish } from "@/db/schema";

// The only provider loaded (decision 40), in MTGJSON's word, and its currency.
export const PROVIDER = "tcgplayer";
export const CURRENCY = "USD";

// A handful of odd rows are skipped and listed (decision 39). More than this means
// MTGJSON changed its format, so the run stops and changes nothing.
const MAX_ODD_RECORDS = 10;

// The highest price we believe. Today's highest real price is $24,500; MTGJSON
// has published a bogus $22 million before.
export const MAX_PRICE_CENTS = 100_000_00;

// MTGJSON's finish words → Scryfall's, which our printings use.
const FINISHES: Record<string, Finish> = { normal: "nonfoil", foil: "foil", etched: "etched" };

export interface StagedPrice {
  // Line in the file, header included, for reporting odd records.
  line: number;
  uuid: string;
  finish: Finish;
  // Dollars and cents, e.g. "60.00".
  price: string;
}

export interface StagedIdentifier {
  uuid: string;
  scryfallId: string;
}

export interface OddRecord {
  file: string;
  line: number;
  problem: string;
}

// An odd TCGplayer row whose card and finish can still be read, so its stored
// price isn't counted as missing from the file.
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
  oddRecords: OddRecord[] = [];
  skippedPrices: SkippedPrice[] = [];

  addOdd(record: OddRecord): void {
    this.oddRecords.push(record);
    checkOddLimit(this.oddRecords);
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

// Throws once there are more odd records than we allow.
export function checkOddLimit(records: readonly OddRecord[]): void {
  if (records.length <= MAX_ODD_RECORDS) return;
  const examples = records
    .slice(0, 3)
    .map((odd) => `${odd.file} line ${odd.line}: ${odd.problem}`)
    .join("; ");
  throw new Error(
    `more than ${MAX_ODD_RECORDS} odd records in MTGJSON's files, so its format may have changed; ` +
      `nothing was changed. First problems: ${examples}`,
  );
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

// Streams MTGJSON's cardPrices.csv.gz a line at a time and yields TCGplayer's
// retail prices for paper cards. Every other provider's rows are ignored. Every
// row must carry `date`, Meta.json's date: a file from another day means MTGJSON
// is partway through publishing.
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
      tally.addOdd({ file, line, problem: result.problem });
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
      tally.addOdd({ file, line, problem: checked });
      const finish = FINISHES[row.cardFinish];
      if (UUID.test(row.uuid) && finish) tally.skippedPrices.push({ uuid: row.uuid, finish });
      continue;
    }
    tally.tcgplayerByFinish[checked.finish] += 1;
    yield { line, ...checked };
  }
}

// Streams one of MTGJSON's ID lists (cardIdentifiers.csv.gz, tokenIdentifiers.csv.gz)
// and yields each MTGJSON ID with its Scryfall ID. A few cards have none; they
// can't be on our site, so they're counted and skipped.
export async function* readIdentifiers(
  path: string,
  tally: MtgjsonTally,
): AsyncGenerator<StagedIdentifier> {
  const file = fileName(path);
  for await (const result of readCsv(path, ["uuid", "scryfallId"] as const)) {
    tally.identifierRows += 1;
    const { line } = result;
    if ("problem" in result) {
      tally.addOdd({ file, line, problem: result.problem });
      continue;
    }
    const { uuid, scryfallId } = result.row;
    if (!UUID.test(uuid)) {
      tally.addOdd({ file, line, problem: `uuid '${uuid}' isn't an ID` });
    } else if (scryfallId === "") {
      tally.withoutScryfallId += 1;
    } else if (!UUID.test(scryfallId)) {
      tally.addOdd({ file, line, problem: `scryfallId '${scryfallId}' isn't an ID` });
    } else {
      yield { uuid, scryfallId };
    }
  }
}

// A TCGplayer row as we store it, or what's wrong with it.
function checkPrice(
  row: Record<(typeof PRICE_COLUMNS)[number], string>,
): Omit<StagedPrice, "line"> | string {
  if (!UUID.test(row.uuid)) return `uuid '${row.uuid}' isn't an ID`;
  const finish = FINISHES[row.cardFinish];
  if (!finish) return `unknown finish '${row.cardFinish}'`;
  if (row.currency !== CURRENCY) return `currency '${row.currency}', expected ${CURRENCY}`;
  const cents = toCents(row.price);
  if (cents === undefined) return `price '${row.price}' isn't a number`;
  if (cents < 1) return `price '${row.price}' is under a cent`;
  if (cents > MAX_PRICE_CENTS) return `price '${row.price}' is over $100,000`;
  return { uuid: row.uuid, finish, price: formatCents(cents) };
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

// "cardPrices.csv" for ".../cardPrices.csv.gz", a path or an address.
export function fileName(path: string): string {
  return basename(path).replace(/\.gz$/, "");
}

type CsvLine<C extends string> =
  { line: number; row: Record<C, string> } | { line: number; problem: string };

// MTGJSON's CSVs hold only IDs, words and numbers, with no quoting, so a row is
// split on commas. Columns are found by name in the header; a missing one fails.
async function* readCsv<C extends string>(
  path: string,
  columns: readonly C[],
): AsyncGenerator<CsvLine<C>> {
  const lines = createInterface({
    input: createReadStream(path).pipe(createGunzip()),
    crlfDelay: Infinity,
  });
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
