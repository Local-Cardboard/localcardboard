import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastLoadedFileDate, lastSucceededCounts, logRun } from "@/db/import-run";
import {
  applyPrices,
  createPriceStaging,
  dropPriceStaging,
  MTGJSON_SOURCE,
  mtgjsonDate,
  STAGING,
  type BrakeOverride,
  type PriceCounts,
  type RowStager,
  type StagingRow,
} from "@/db/prices";
import type { Db } from "@/db/query";
import type { HttpClient } from "@/lib/http-client";
import { MtgjsonTally, readIdentifiers, readPrices } from "./csv";
import { downloadChecked, fetchMeta, FILES } from "./files";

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

export class BrakeError extends Error {}

export function brakeTrips(tcgplayerRows: number, lastTime: number): boolean {
  return tcgplayerRows < lastTime * (1 - BRAKE_DROP);
}

// One run of `npm run import:prices`. Either everything is applied or nothing is;
// a failed run is still logged in import_run, then the error is thrown on.
export async function importPrices(options: PriceImportOptions): Promise<PriceImportResult> {
  const { db, client } = options;
  const startedAt = new Date();
  const tally = new MtgjsonTally();
  let meta: { date: string; version: string } | undefined;
  let workDir: string | undefined;

  try {
    meta = await fetchMeta(client);
    const last = await lastLoadedFileDate(db, MTGJSON_SOURCE);
    if (!options.force && last && last.getTime() >= mtgjsonDate(meta.date).getTime()) {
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

    // Download first, so the database never waits on a slow or broken download.
    workDir = await mkdtemp(join(tmpdir(), "localcardboard-mtgjson-"));
    const paths = await download(client, workDir);

    await createPriceStaging(db);
    for (const path of [paths.cardIdentifiers, paths.tokenIdentifiers]) {
      await options.stageRows(
        db,
        STAGING.identifiers,
        mapRows(readIdentifiers(path, tally), (id) => [id.uuid, id.scryfallId]),
      );
    }
    await options.stageRows(
      db,
      STAGING.prices,
      mapRows(readPrices(paths.prices, meta.date, tally), (p) => [
        p.line,
        p.uuid,
        p.finish,
        p.price,
      ]),
    );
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
    });
    return { status: "succeeded", date: meta.date, counts };
  } catch (error) {
    await logRun(db, {
      source: MTGJSON_SOURCE,
      status: "failed",
      startedAt,
      fileUri: FILES.prices,
      fileUpdatedAt: meta ? mtgjsonDate(meta.date) : undefined,
      counts: {
        ...(tally.priceRows + tally.identifierRows > 0 ? tally.summary() : {}),
        ...(meta ? { mtgjsonVersion: meta.version } : {}),
      },
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    if (workDir) await rm(workDir, { recursive: true, force: true });
    await dropPriceStaging(db).catch(() => {});
  }
}

// Fails the run if today's file has far fewer TCGplayer prices than the last
// successful load (decision 45), unless a person has said the drop is real.
async function applyBrake(
  db: Db,
  tcgplayerRows: number,
  allowMissing: boolean,
): Promise<BrakeOverride | undefined> {
  const last = await lastSucceededCounts(db, MTGJSON_SOURCE);
  const before = typeof last?.tcgplayerRows === "number" ? last.tcgplayerRows : undefined;
  if (before === undefined || !brakeTrips(tcgplayerRows, before)) return undefined;
  const drop = (((before - tcgplayerRows) / before) * 100).toFixed(1);
  if (!allowMissing) {
    throw new BrakeError(
      `safety brake: MTGJSON's file has ${tcgplayerRows} TCGplayer prices, ${drop}% fewer than ` +
        `the ${before} last time, so nothing was changed. If the drop is real, rerun with --allow-missing.`,
    );
  }
  return { tcgplayerRows, before };
}

async function download(client: HttpClient, workDir: string) {
  const paths = {
    prices: join(workDir, "cardPrices.csv.gz"),
    cardIdentifiers: join(workDir, "cardIdentifiers.csv.gz"),
    tokenIdentifiers: join(workDir, "tokenIdentifiers.csv.gz"),
  };
  for (const key of ["cardIdentifiers", "tokenIdentifiers", "prices"] as const) {
    await downloadChecked(client, FILES[key], paths[key]);
  }
  return paths;
}

async function* mapRows<T>(
  source: AsyncIterable<T>,
  toRow: (item: T) => StagingRow,
): AsyncGenerator<StagingRow> {
  for await (const item of source) yield toRow(item);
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
  const workDir = await mkdtemp(join(tmpdir(), "localcardboard-mtgjson-"));
  try {
    const paths = await download(client, workDir);
    for (const path of [paths.cardIdentifiers, paths.tokenIdentifiers]) {
      for await (const id of readIdentifiers(path, tally)) void id;
    }
    for await (const price of readPrices(paths.prices, meta.date, tally)) void price;
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
  return {
    date: meta.date,
    version: meta.version,
    ...tally.summary(),
    // maxRSS is in kilobytes.
    peakMemoryMb: Math.round(process.resourceUsage().maxRSS / 1024),
  };
}
