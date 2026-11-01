import { join } from "node:path";
import {
  BrakeError,
  lastSucceededCount,
  logFailedRun,
  logRun,
  newestLoadedFileDate,
} from "@/db/import-run";
import {
  applyPrices,
  MTGJSON_SOURCE,
  mtgjsonDate,
  PRICE_STAGING,
  type PriceCounts,
  type PriceDropOverride,
} from "@/db/prices";
import type { Db } from "@/db/query";
import { createStaging, dropStaging, toRows, type RowStager } from "@/db/staging";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { MtgjsonTally, readIdentifiers, readPrices } from "./csv";
import { downloadChecked, fetchMeta, FILES, type MtgjsonMeta } from "./files";

export interface PriceImportOptions {
  // Must be a single connection: staging uses temporary tables.
  db: Db;
  client: HttpClient;
  stageRows: RowStager;
  // Load the files even if MTGJSON's date isn't newer than the last load's.
  force?: boolean;
  // Let a run past the brake, after a person has checked the drop is real.
  allowMissing?: boolean;
}

export type PriceImportResult =
  | { status: "succeeded"; date: string; counts: PriceCounts }
  | { status: "unchanged"; date: string; counts: { mtgjsonVersion: string } };

// The brake trips when today's file has more than this share fewer TCGplayer
// prices than the last successful load. The worst normal day in 90 was 0.2%.
const BRAKE_DROP = 0.05;

function tooFewPrices(tcgplayerRows: number, before: number): boolean {
  return tcgplayerRows < before * (1 - BRAKE_DROP);
}

// One run of `npm run import:prices`. Either everything is applied or nothing is;
// a failed run is still logged in import_run, then the error is thrown on.
export async function importPrices(options: PriceImportOptions): Promise<PriceImportResult> {
  const { db, client } = options;
  const startedAt = new Date();
  const tally = new MtgjsonTally();
  let meta: MtgjsonMeta | undefined;

  try {
    meta = await fetchMeta(client);
    const newest = await newestLoadedFileDate(db, MTGJSON_SOURCE);
    if (!options.force && newest && newest.getTime() >= mtgjsonDate(meta.date).getTime()) {
      const counts = { mtgjsonVersion: meta.version };
      await logRun(db, {
        source: MTGJSON_SOURCE,
        status: "unchanged",
        startedAt,
        fileUri: FILES.prices,
        fileUpdatedAt: mtgjsonDate(meta.date),
        counts,
      });
      return { status: "unchanged", date: meta.date, counts };
    }

    const date = meta.date;
    await withDownloadFolder("mtgjson", async (folder) => {
      const paths = await download(client, folder);
      await createStaging(db, PRICE_STAGING);
      for (const path of [paths.cardIdentifiers, paths.tokenIdentifiers]) {
        await options.stageRows(
          db,
          PRICE_STAGING.identifiers,
          toRows(readIdentifiers(path, tally), (id) => [id.uuid, id.scryfallId]),
        );
      }
      await options.stageRows(
        db,
        PRICE_STAGING.prices,
        toRows(readPrices(paths.prices, date, tally), (p) => [p.line, p.uuid, p.finish, p.price]),
      );
    });
    if (tally.tcgplayerRows === 0) {
      throw new Error("MTGJSON's price file has no TCGplayer prices, so nothing was changed");
    }

    const brakeOverridden = await applyBrake(
      db,
      tally.tcgplayerRows,
      options.allowMissing ?? false,
    );
    const counts = await applyPrices(db, {
      date: meta.date,
      run: {
        startedAt,
        fileUri: FILES.prices,
        reading: {
          ...tally.summary(),
          mtgjsonVersion: meta.version,
          ...(brakeOverridden ? { brakeOverridden } : {}),
        },
      },
      skippedPrices: tally.skippedPrices,
    });
    return { status: "succeeded", date: meta.date, counts };
  } catch (error) {
    await logFailedRun(
      db,
      {
        source: MTGJSON_SOURCE,
        startedAt,
        fileUri: FILES.prices,
        fileUpdatedAt: meta ? mtgjsonDate(meta.date) : undefined,
        counts: {
          ...(tally.priceRows + tally.identifierRows > 0 ? tally.summary() : {}),
          ...(meta ? { mtgjsonVersion: meta.version } : {}),
        },
      },
      error,
    );
    throw error;
  } finally {
    await dropStaging(db, PRICE_STAGING).catch(() => {});
  }
}

// Fails the run if today's file has far fewer TCGplayer prices than the last
// successful load (decision 45), unless a person has said the drop is real.
async function applyBrake(
  db: Db,
  tcgplayerRows: number,
  allowMissing: boolean,
): Promise<PriceDropOverride | undefined> {
  const before = await lastSucceededCount(db, MTGJSON_SOURCE, "tcgplayerRows");
  if (before === null || !tooFewPrices(tcgplayerRows, before)) return undefined;
  const drop = (((before - tcgplayerRows) / before) * 100).toFixed(1);
  if (!allowMissing) {
    throw new BrakeError(
      `safety brake: MTGJSON's file has ${tcgplayerRows} TCGplayer prices, ${drop}% fewer than ` +
        `the ${before} last time, so nothing was changed. If the drop is real, rerun with --allow-missing.`,
    );
  }
  return { tcgplayerRows, before };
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
    // maxRSS is in kilobytes.
    peakMemoryMb: Math.round(process.resourceUsage().maxRSS / 1024),
  };
}
