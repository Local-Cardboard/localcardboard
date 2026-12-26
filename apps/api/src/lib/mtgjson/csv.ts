import type { Finish } from "@/db/schema";
import { gzipLineBatches } from "@/lib/gzip-lines";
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

function parseHeader<C extends string>(
  file: string,
  text: string,
  columns: readonly C[],
): { expectedFields: number; positions: number[] } {
  const fields = text.split(",");
  const positions = columns.map((column) => {
    const position = fields.indexOf(column);
    if (position < 0) {
      throw new Error(
        `${file}: no '${column}' column, so MTGJSON's format may have changed; ` +
          `nothing was changed`,
      );
    }
    return position;
  });
  return { expectedFields: fields.length, positions };
}

export async function* readPrices(
  path: string,
  date: string,
  tally: MtgjsonTally,
): AsyncGenerator<StagedPrice> {
  const file = fileName(path);
  const dateLen = date.length;
  let expectedFields = -1;
  let expectedCommas = -1;
  let idxFinish = -1;
  let idxCurrency = -1;
  let idxDate = -1;
  let idxGame = -1;
  let idxPrice = -1;
  let idxProvider = -1;
  let idxListing = -1;
  let idxUuid = -1;
  let lineNumber = 0;

  for await (const batch of gzipLineBatches(path)) {
    for (let i = 0; i < batch.length; i++) {
      const text = batch[i]!;
      lineNumber += 1;
      if (expectedFields === -1) {
        const header = parseHeader(file, text, PRICE_COLUMNS);
        expectedFields = header.expectedFields;
        expectedCommas = expectedFields - 1;
        [idxFinish, idxCurrency, idxDate, idxGame, idxPrice, idxProvider, idxListing, idxUuid] =
          header.positions as [number, number, number, number, number, number, number, number];
        continue;
      }
      if (text === "") continue;
      tally.priceRows += 1;

      // Fast prefilter for non-matching rows (~85% of cardPrices.csv): still verifies exact field
      // count and date match without allocating split arrays or row objects.
      if (!text.includes(PROVIDER) || !text.includes("retail") || !text.includes("paper")) {
        let commas = 0;
        let dateStart = idxDate === 0 ? 0 : -1;
        let dateEnd = -1;
        let pos = text.indexOf(",");
        while (pos !== -1) {
          commas += 1;
          if (commas === idxDate) dateStart = pos + 1;
          else if (commas === idxDate + 1) dateEnd = pos;
          pos = text.indexOf(",", pos + 1);
        }
        if (commas !== expectedCommas) {
          tally.odd.add({
            file,
            line: lineNumber,
            problem: `${commas + 1} fields, expected ${expectedFields}`,
          });
          continue;
        }
        if (dateEnd === -1) dateEnd = text.length;
        if (dateEnd - dateStart !== dateLen || !text.startsWith(date, dateStart)) {
          const actualDate = text.slice(dateStart, dateEnd);
          throw new Error(
            `${file}: line ${lineNumber} is dated ${actualDate}, but Meta.json says ${date}. MTGJSON may be ` +
              `partway through publishing, so nothing was changed; the next run tries again`,
          );
        }
        continue;
      }

      const fields = text.split(",");
      if (fields.length !== expectedFields) {
        tally.odd.add({
          file,
          line: lineNumber,
          problem: `${fields.length} fields, expected ${expectedFields}`,
        });
        continue;
      }
      const rowDate = fields[idxDate]!;
      if (rowDate !== date) {
        throw new Error(
          `${file}: line ${lineNumber} is dated ${rowDate}, but Meta.json says ${date}. MTGJSON may be ` +
            `partway through publishing, so nothing was changed; the next run tries again`,
        );
      }
      if (fields[idxProvider] !== PROVIDER) continue;
      if (fields[idxListing] !== "retail" || fields[idxGame] !== "paper") continue;
      tally.tcgplayerRows += 1;
      const cardFinish = fields[idxFinish]!;
      const currency = fields[idxCurrency]!;
      const price = fields[idxPrice]!;
      const uuid = fields[idxUuid]!;
      const checked = checkPriceFields(uuid, cardFinish, currency, price);
      if (typeof checked === "string") {
        tally.odd.add({ file, line: lineNumber, problem: checked });
        const finish = FINISHES[cardFinish];
        if (UUID.test(uuid) && finish) tally.skippedPrices.push({ uuid, finish });
        continue;
      }
      tally.tcgplayerByFinish[checked.finish] += 1;
      yield { line: lineNumber, ...checked };
    }
  }
}

export async function* readIdentifiers(
  path: string,
  tally: MtgjsonTally,
): AsyncGenerator<StagedIdentifier> {
  const file = fileName(path);
  let expectedFields = -1;
  let expectedCommas = -1;
  let idxUuid = -1;
  let idxScryfallId = -1;
  let lineNumber = 0;

  for await (const batch of gzipLineBatches(path)) {
    for (let i = 0; i < batch.length; i++) {
      const text = batch[i]!;
      lineNumber += 1;
      if (expectedFields === -1) {
        const header = parseHeader(file, text, ["uuid", "scryfallId"] as const);
        expectedFields = header.expectedFields;
        expectedCommas = expectedFields - 1;
        [idxUuid, idxScryfallId] = header.positions as [number, number];
        continue;
      }
      if (text === "") continue;
      tally.identifierRows += 1;
      let commas = 0;
      let uuidStart = idxUuid === 0 ? 0 : -1;
      let uuidEnd = -1;
      let scryStart = idxScryfallId === 0 ? 0 : -1;
      let scryEnd = -1;
      let pos = text.indexOf(",");
      while (pos !== -1) {
        commas += 1;
        if (commas === idxUuid) uuidStart = pos + 1;
        else if (commas === idxUuid + 1) uuidEnd = pos;
        if (commas === idxScryfallId) scryStart = pos + 1;
        else if (commas === idxScryfallId + 1) scryEnd = pos;
        pos = text.indexOf(",", pos + 1);
      }
      if (commas !== expectedCommas) {
        tally.odd.add({
          file,
          line: lineNumber,
          problem: `${commas + 1} fields, expected ${expectedFields}`,
        });
        continue;
      }
      const uuid = text.slice(uuidStart, uuidEnd === -1 ? text.length : uuidEnd);
      const scryfallId = text.slice(scryStart, scryEnd === -1 ? text.length : scryEnd);
      if (!UUID.test(uuid)) {
        tally.odd.add({ file, line: lineNumber, problem: `uuid ${quoted(uuid)} isn't an ID` });
      } else if (scryfallId === "") {
        tally.withoutScryfallId += 1;
      } else if (!UUID.test(scryfallId)) {
        tally.odd.add({
          file,
          line: lineNumber,
          problem: `scryfallId ${quoted(scryfallId)} isn't an ID`,
        });
      } else {
        yield { uuid, scryfallId };
      }
    }
  }
}

function checkPriceFields(
  uuid: string,
  cardFinish: string,
  currency: string,
  price: string,
): Omit<StagedPrice, "line"> | string {
  if (!UUID.test(uuid)) return `uuid ${quoted(uuid)} isn't an ID`;
  const finish = FINISHES[cardFinish];
  if (!finish) return `unknown finish ${quoted(cardFinish)}`;
  if (currency !== CURRENCY) return `currency ${quoted(currency)}, expected ${CURRENCY}`;
  const cents = toCents(price);
  if (cents === undefined) return `price ${quoted(price)} isn't a number`;
  if (cents < 1) return `price ${quoted(price)} is under a cent`;
  if (cents > MAX_PRICE_CENTS) return `price ${quoted(price)} is over $100,000`;
  return { uuid, finish, price: formatCents(cents) };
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
