import { join } from "node:path";
import {
  lastSucceededCount,
  peakMemoryMb,
  runImport,
  type ImportSource,
  type RunOutcome,
} from "@/db/import-run";
import {
  applyPrices,
  MTGJSON_SOURCE,
  mtgjsonDate,
  PRICE_STAGING,
  type PriceCounts,
} from "@/db/prices";
import type { Db } from "@/db/query";
import { toRows, type ImportDb } from "@/db/staging";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { BRAKE_LIMITS, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import { MtgjsonTally, readIdentifiers, readPrices } from "./csv";
import { downloadChecked, fetchMeta, FILES, type MtgjsonMeta } from "./files";

export interface PriceImportOptions {
  db: ImportDb;
  client: HttpClient;
  // Load the files even if MTGJSON's date isn't newer than the last load's.
  force?: boolean;
  // Let a run past the brake, after a person has checked the drop is real.
  allowMissing?: boolean;
}

// How a run ended. A run that found MTGJSON's build names its date.
export type PriceImportOutcome =
  | (Exclude<RunOutcome<PriceCounts>, { status: "failed" }> & { date: string })
  | Extract<RunOutcome<PriceCounts>, { status: "failed" }>;

interface PriceFile {
  uri: string;
  updatedAt: Date;
  meta: MtgjsonMeta;
}

// MTGJSON's prices as a source of the import run. Its file is the price file, dated
// by Meta.json's build date (decision 43), so a night MTGJSON hasn't rebuilt is
// skipped before anything is downloaded. Reading downloads the ID lists and the price
// file into staging, then stops a file with no TCGplayer prices (decision 53); saving
// stops one with far fewer than last time (decision 45), then applies the staged prices.
function priceSource(client: HttpClient) {
  const tally = new MtgjsonTally();
  let meta: MtgjsonMeta | undefined;
  const source: ImportSource<PriceFile, PriceCounts> = {
    name: MTGJSON_SOURCE,
    staging: PRICE_STAGING,
    find: async () => {
      meta = await fetchMeta(client);
      return { uri: FILES.prices, updatedAt: mtgjsonDate(meta.date), meta };
    },
    read: async (db, file) => {
      await withDownloadFolder("mtgjson", async (folder) => {
        const paths = await download(client, folder);
        for (const path of [paths.cardIdentifiers, paths.tokenIdentifiers]) {
          await db.stageRows(
            PRICE_STAGING.identifiers,
            toRows(readIdentifiers(path, tally), (id) => [id.uuid, id.scryfallId]),
          );
        }
        await db.stageRows(
          PRICE_STAGING.prices,
          toRows(readPrices(paths.prices, file.meta.date, tally), (p) => [
            p.line,
            p.uuid,
            p.finish,
            p.price,
          ]),
        );
      });
      if (tally.tcgplayerRows === 0) {
        throw new Error("MTGJSON's price file has no TCGplayer prices, so nothing was changed");
      }
    },
    save: async (tx, file, { allowMissing }) => {
      const brakeOverridden = await priceBrake(tx, tally.tcgplayerRows, allowMissing);
      return applyPrices(tx, {
        date: file.meta.date,
        fileUri: file.uri,
        reading: {
          ...tally.summary(),
          mtgjsonVersion: file.meta.version,
          ...(brakeOverridden.length > 0 ? { brakeOverridden } : {}),
        },
        skippedPrices: tally.skippedPrices,
      });
    },
    readSoFar: () => ({
      ...(tally.priceRows + tally.identifierRows > 0 ? tally.summary() : {}),
      ...(meta ? { mtgjsonVersion: meta.version } : {}),
    }),
  };
  return { source, build: () => meta };
}

// One run of `npm run import:prices`, through the import run: either everything is
// applied or nothing is, and every run is logged. A failure is returned, not thrown.
export async function importPrices(options: PriceImportOptions): Promise<PriceImportOutcome> {
  const { db, client, ...flags } = options;
  const { source, build } = priceSource(client);
  const outcome = await runImport(db, source, flags);
  return outcome.status === "failed" ? outcome : { ...outcome, date: build()!.date };
}

// Stops the run, in its transaction, if today's file has far fewer TCGplayer prices
// than the last successful load (decision 45), unless a person has said the drop is
// real. The first run has nothing to compare with. Returns what it let through.
async function priceBrake(
  tx: Db,
  tcgplayerRows: number,
  allowMissing: boolean,
): Promise<BrakeShare[]> {
  const before = await lastSucceededCount(tx, MTGJSON_SOURCE, "tcgplayerRows");
  if (before === null) return [];
  const share = { what: "TCGplayer prices", wouldGo: before - tcgplayerRows, outOf: before };
  return safetyBrake([share], BRAKE_LIMITS.prices, { allowMissing });
}

async function download(client: HttpClient, folder: string) {
  const paths = {
    prices: join(folder, "cardPrices.csv.gz"),
    cardIdentifiers: join(folder, "cardIdentifiers.csv.gz"),
    tokenIdentifiers: join(folder, "tokenIdentifiers.csv.gz"),
  };
  for (const key of ["cardIdentifiers", "tokenIdentifiers", "prices"] as const) {
    await downloadChecked(client, FILES[key], paths[key]);
  }
  return paths;
}

export interface PriceCheckReport extends ReturnType<MtgjsonTally["summary"]> {
  date: string;
  version: string;
  peakMemoryMb: number;
}

// `--check`: downloads and reads the real files without touching the database.
// Linking prices to printings needs the catalogue, so it isn't covered.
export async function checkPrices(client: HttpClient): Promise<PriceCheckReport> {
  const meta = await fetchMeta(client);
  const tally = new MtgjsonTally();
  await withDownloadFolder("mtgjson", async (folder) => {
    const paths = await download(client, folder);
    for (const path of [paths.cardIdentifiers, paths.tokenIdentifiers]) {
      for await (const id of readIdentifiers(path, tally)) void id;
    }
    for await (const price of readPrices(paths.prices, meta.date, tally)) void price;
  });
  return {
    date: meta.date,
    version: meta.version,
    ...tally.summary(),
    peakMemoryMb: peakMemoryMb(),
  };
}
