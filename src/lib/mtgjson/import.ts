import { join } from "node:path";
import {
  lastSucceededCount,
  peakMemoryMb,
  type ImportFlags,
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
import { drainRows, toRows, type ImportDb, type Stager } from "@/db/staging";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { BRAKE_LIMITS, letThroughCounts, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import { MtgjsonTally, readIdentifiers, readPrices } from "./csv";
import { downloadChecked, fetchMeta, FILES, type MtgjsonMeta } from "./files";

export interface PriceImportOptions extends ImportFlags {
  db: ImportDb;
  client: HttpClient;
}

export type PriceImportOutcome =
  | (Exclude<RunOutcome<PriceCounts>, { status: "failed" }> & { date: string })
  | Extract<RunOutcome<PriceCounts>, { status: "failed" }>;

interface PriceFile {
  uri: string;
  updatedAt: Date;
  meta: MtgjsonMeta;
}

function priceReader(client: HttpClient) {
  const tally = new MtgjsonTally();
  return {
    tally,
    find: async (): Promise<PriceFile> => {
      const meta = await fetchMeta(client);
      return { uri: FILES.prices, updatedAt: mtgjsonDate(meta.date), meta };
    },
    read: (file: PriceFile, stage: Stager) =>
      withDownloadFolder("mtgjson", async (folder) => {
        await stagePriceFiles(stage, await download(client, folder), file.meta, tally);
      }),
  };
}

function priceSource(client: HttpClient) {
  const reader = priceReader(client);
  const { tally } = reader;
  let meta: MtgjsonMeta | undefined;
  const source: ImportSource<PriceFile, PriceCounts> = {
    name: MTGJSON_SOURCE,
    staging: PRICE_STAGING,
    find: async () => {
      const file = await reader.find();
      meta = file.meta;
      return file;
    },
    read: async (file, stage) => {
      await reader.read(file, stage);
      if (tally.tcgplayerRows === 0) {
        throw new Error("MTGJSON's price file has no TCGplayer prices, so nothing was changed");
      }
    },
    save: (tx, file, flags) => savePrices(tx, { meta: file.meta, fileUri: file.uri, tally }, flags),
    readSoFar: () => ({
      ...(tally.priceRows + tally.identifierRows > 0 ? tally.summary() : {}),
      ...(meta ? { mtgjsonVersion: meta.version } : {}),
    }),
  };
  return { source, build: () => meta };
}

interface PriceFilePaths {
  prices: string;
  cardIdentifiers: string;
  tokenIdentifiers: string;
}

async function stagePriceFiles(
  stage: Stager,
  paths: PriceFilePaths,
  meta: MtgjsonMeta,
  tally: MtgjsonTally,
): Promise<void> {
  for (const path of [paths.cardIdentifiers, paths.tokenIdentifiers]) {
    await stage(
      PRICE_STAGING.identifiers,
      toRows(readIdentifiers(path, tally), (id) => [id.uuid, id.scryfallId]),
    );
  }
  await stage(
    PRICE_STAGING.prices,
    toRows(readPrices(paths.prices, meta.date, tally), (p) => [p.line, p.uuid, p.finish, p.price]),
  );
}

interface PriceSnapshot {
  meta: MtgjsonMeta;
  fileUri: string;
  tally: MtgjsonTally;
}

async function savePrices(
  tx: Db,
  { meta, fileUri, tally }: PriceSnapshot,
  { allowMissing }: { allowMissing: boolean },
): Promise<PriceCounts> {
  const counts = await applyPrices(tx, {
    date: meta.date,
    fileUri,
    reading: { ...tally.summary(), mtgjsonVersion: meta.version },
    odd: tally.odd,
    skippedPrices: tally.skippedPrices,
  });
  return { ...counts, ...letThroughCounts(await priceBrake(tx, counts, allowMissing)) };
}

export async function importPrices(options: PriceImportOptions): Promise<PriceImportOutcome> {
  const { db, client, ...flags } = options;
  const { source, build } = priceSource(client);
  const outcome = await runImport(db, source, flags);
  return outcome.status === "failed" ? outcome : { ...outcome, date: build()!.date };
}

async function priceBrake(
  tx: Db,
  { tcgplayerRows, notInCatalogue }: PriceCounts,
  allowMissing: boolean,
): Promise<BrakeShare[]> {
  const before = await lastSucceededCount(tx, MTGJSON_SOURCE, "tcgplayerRows");
  const fewer =
    before === null
      ? []
      : [{ what: "TCGplayer prices", wouldGo: before - tcgplayerRows, outOf: before }];
  const unlinked = {
    what: "TCGplayer prices linked to no printing",
    wouldGo: notInCatalogue,
    outOf: tcgplayerRows,
  };
  return safetyBrake(
    [
      { limit: BRAKE_LIMITS.prices, shares: fewer },
      { limit: BRAKE_LIMITS.unlinkedPrices, shares: [unlinked] },
    ],
    { allowMissing },
  );
}

async function download(client: HttpClient, folder: string): Promise<PriceFilePaths> {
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

export async function checkPrices(client: HttpClient): Promise<PriceCheckReport> {
  const { tally, find, read } = priceReader(client);
  const file = await find();
  await read(file, drainRows);
  return {
    date: file.meta.date,
    version: file.meta.version,
    ...tally.summary(),
    peakMemoryMb: peakMemoryMb(),
  };
}
