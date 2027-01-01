import { basename, join } from "node:path";
import {
  lastSucceededCount,
  newestRunSeen,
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
import { newestAddingRun } from "@/db/scryfall";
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

const DOWNLOAD_KEYS = ["cardIdentifiers", "tokenIdentifiers", "prices"] as const;

function priceReader(client: HttpClient, { parallelDownloads }: { parallelDownloads: boolean }) {
  const tally = new MtgjsonTally();
  return {
    tally,
    find: async (): Promise<PriceFile> => {
      const meta = await fetchMeta(client);
      return { uri: FILES.prices, updatedAt: mtgjsonDate(meta.date), meta };
    },
    read: (file: PriceFile, stage: Stager) =>
      withDownloadFolder("mtgjson", async (folder) => {
        const path = (key: keyof typeof FILES) =>
          join(folder, basename(new URL(FILES[key]).pathname));
        if (parallelDownloads) {
          // Wait for every sibling download to settle before propagating a rejection so
          // withDownloadFolder never deletes the temp directory while another download writes.
          const settled = await Promise.allSettled(
            DOWNLOAD_KEYS.map((key) => downloadChecked(client, FILES[key], path(key))),
          );
          const failed = settled.find(
            (result): result is PromiseRejectedResult => result.status === "rejected",
          );
          if (failed) throw failed.reason;
        } else {
          for (const key of DOWNLOAD_KEYS) {
            await downloadChecked(client, FILES[key], path(key));
          }
        }
        for (const key of ["cardIdentifiers", "tokenIdentifiers"] as const) {
          const ids = readIdentifiers(path(key), tally);
          await stage(
            PRICE_STAGING.identifiers,
            toRows(ids, (id) => [id.uuid, id.scryfallId]),
          );
        }
        const prices = readPrices(path("prices"), file.meta.date, tally);
        await stage(
          PRICE_STAGING.prices,
          toRows(prices, (p) => [p.line, p.uuid, p.finish, p.price]),
        );
      }),
  };
}

function priceSource(client: HttpClient) {
  const reader = priceReader(client, { parallelDownloads: true });
  const { tally } = reader;
  let meta: MtgjsonMeta | undefined;
  let again: Pick<PriceCounts, "readAgain"> = {};
  const source: ImportSource<PriceFile, PriceCounts> = {
    name: MTGJSON_SOURCE,
    staging: PRICE_STAGING,
    find: async () => {
      const file = await reader.find();
      meta = file.meta;
      return file;
    },
    // The build can hold prices of printings and finishes that weren't stored when it loaded.
    readAgain: async (db, build) => {
      const seen = await newestRunSeen(db, MTGJSON_SOURCE, build, "cardRun");
      const isDue = (await newestAddingRun(db)) > seen;
      if (isDue) again = { readAgain: true };
      return isDue;
    },
    read: async (file, stage) => {
      await reader.read(file, stage);
      if (tally.tcgplayerRows === 0) {
        throw new Error("MTGJSON's price file has no TCGplayer prices, so nothing was changed");
      }
    },
    save: async (tx, { meta, uri }, { allowMissing }) => {
      // Read before the printings. A card import that commits in between then counts as unseen,
      // which costs one more read of the build and loses no price.
      const cardRun = await newestAddingRun(tx);
      const counts = await applyPrices(tx, {
        date: meta.date,
        fileUri: uri,
        reading: { ...tally.summary(), mtgjsonVersion: meta.version },
        odd: tally.odd,
        skippedPrices: tally.skippedPrices,
      });
      return {
        counts: {
          ...counts,
          cardRun,
          ...again,
          ...letThroughCounts(await priceBrake(tx, counts, allowMissing)),
        },
        // The search snapshot stores market price amounts, not price_date (which card details
        // read from Postgres), so re-dating unchanged prices needs no full snapshot rebuild.
        refresh: counts.added || counts.changed ? "full" : null,
      };
    },
    readSoFar: () => ({
      ...(tally.priceRows + tally.identifierRows > 0 ? tally.summary() : {}),
      ...(meta ? { mtgjsonVersion: meta.version } : {}),
      ...again,
    }),
  };
  return { source, build: () => meta };
}

export async function importPrices(options: PriceImportOptions): Promise<PriceImportOutcome> {
  const { db, client, ...flags } = options;
  const { source, build } = priceSource(client);
  const outcome = await runImport(db, source, flags);
  return outcome.status === "failed" ? outcome : { ...outcome, date: build()!.date };
}

async function priceBrake(
  tx: Db,
  { tcgplayerRows, notInCatalogue }: Pick<PriceCounts, "tcgplayerRows" | "notInCatalogue">,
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

export interface PriceCheckReport extends ReturnType<MtgjsonTally["summary"]> {
  date: string;
  version: string;
  peakMemoryMb: number;
}

export async function checkPrices(client: HttpClient): Promise<PriceCheckReport> {
  const { tally, find, read } = priceReader(client, { parallelDownloads: false });
  const file = await find();
  await read(file, drainRows);
  return {
    date: file.meta.date,
    version: file.meta.version,
    ...tally.summary(),
    peakMemoryMb: peakMemoryMb(),
  };
}
