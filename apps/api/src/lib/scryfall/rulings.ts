import { basename, join } from "node:path";
import { z } from "zod";
import {
  peakMemoryMb,
  runImport,
  type ImportFlags,
  type ImportSource,
  type RunOutcome,
} from "@/db/import-run";
import { applyRulings, RULING_STAGING, type RulingChanges } from "@/db/rulings";
import { drainRows, type ImportDb, type Stager, type StagingRow } from "@/db/staging";
import type { Ruling } from "@/lib/contract";
import { gzipLines } from "@/lib/gzip-lines";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { fileName, OddRecordList, type OddRecord } from "@/lib/odd-records";
import { describeProblem, hasUnpairedSurrogate, unstorableText } from "@/lib/parse";
import { fetchBulkListing } from "./api";
import { isScryfallId, scryfallId, type BulkListing } from "./shapes";

const rulingLine = z
  .looseObject({
    object: z.literal("ruling"),
    oracle_id: scryfallId,
    source: z.enum(["wotc", "scryfall"]),
    published_at: z.iso.date(),
    comment: z.string().min(1),
  })
  .transform(({ oracle_id, source, published_at, comment }) => ({
    oracleId: oracle_id,
    ruling: { publishedAt: published_at, source, text: comment } satisfies Ruling,
  }));

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const SURROGATE_CODE_UNIT = /[\ud800-\udfff]/;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isIsoDate(value: string): boolean {
  if (value.length !== 10 || value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) return false;
  const y0 = value.charCodeAt(0) - 48;
  const y1 = value.charCodeAt(1) - 48;
  const y2 = value.charCodeAt(2) - 48;
  const y3 = value.charCodeAt(3) - 48;
  const m0 = value.charCodeAt(5) - 48;
  const m1 = value.charCodeAt(6) - 48;
  const d0 = value.charCodeAt(8) - 48;
  const d1 = value.charCodeAt(9) - 48;
  if ((y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1) < 0) return false;
  if (y0 > 9 || y1 > 9 || y2 > 9 || y3 > 9 || m0 > 9 || m1 > 9 || d0 > 9 || d1 > 9) return false;
  const month = m0 * 10 + m1;
  if (month < 1 || month > 12) return false;
  const day = d0 * 10 + d1;
  if (day < 1) return false;
  if (month === 2) {
    const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return day <= (leap ? 29 : 28);
  }
  return day <= DAYS_IN_MONTH[month]!;
}

type ReadRuling = { oracleId: string; json: string } | { id?: string; problem: string };

function readRuling(line: string): ReadRuling {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { problem: "not valid JSON" };
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const {
      object,
      oracle_id: oracleId,
      source,
      published_at: publishedAt,
      comment,
    } = value as Record<string, unknown>;
    if (
      object === "ruling" &&
      typeof oracleId === "string" &&
      oracleId.length === 36 &&
      GUID.test(oracleId) &&
      (source === "wotc" || source === "scryfall") &&
      typeof publishedAt === "string" &&
      isIsoDate(publishedAt) &&
      typeof comment === "string" &&
      comment.length > 0 &&
      comment.indexOf("\0") === -1 &&
      (!SURROGATE_CODE_UNIT.test(comment) || !hasUnpairedSurrogate(comment))
    ) {
      return {
        oracleId,
        json: `{"publishedAt":"${publishedAt}","source":"${source}","text":${JSON.stringify(comment)}}`,
      };
    }
  }
  const result = rulingLine.safeParse(value);
  if (result.success) {
    const json = JSON.stringify(result.data.ruling);
    const problem = unstorableText(result.data.ruling, json);
    if (!problem) return { oracleId: result.data.oracleId, json };
    const id = (value as { oracle_id?: unknown } | null)?.oracle_id;
    return { ...(isScryfallId(id) && { id }), problem };
  }
  const id = (value as { oracle_id?: unknown } | null)?.oracle_id;
  return { ...(isScryfallId(id) && { id }), problem: describeProblem(result.error) };
}

type Reading = { rulings: number; oddRecords: readonly OddRecord[] };

function rulingReader(client: HttpClient) {
  let rulings = 0;
  const odd = new OddRecordList();

  async function* stagedRows(path: string): AsyncGenerator<StagingRow> {
    const file = fileName(path);
    let number = 0;
    for await (const line of gzipLines(path)) {
      number += 1;
      if (line.trim() === "") continue;
      if (rulings === 0 && line.trimStart().startsWith("[")) {
        throw new Error(
          `${file} is a JSON array, not one ruling per line: Scryfall has changed the format`,
        );
      }
      const read = readRuling(line);
      if ("problem" in read) {
        odd.add({ file, line: number, ...read });
        continue;
      }
      rulings += 1;
      yield [number, read.oracleId, read.json];
    }
    if (rulings === 0) {
      throw new Error(`${file} holds no rulings, so Scryfall may have changed the format`);
    }
  }

  return {
    summary: (): Reading => ({ rulings, oddRecords: odd.records }),
    find: async () => {
      const listing = await fetchBulkListing(client, "rulings");
      return { uri: listing.jsonl_download_uri, updatedAt: new Date(listing.updated_at), listing };
    },
    read: (file: { uri: string; listing: BulkListing }, stage: Stager) =>
      withDownloadFolder("rulings", async (folder) => {
        const path = join(folder, basename(new URL(file.uri).pathname));
        await client.download(file.uri, path, { bytes: file.listing.compressed_size });
        await stage(RULING_STAGING.rulings, stagedRows(path));
      }),
  };
}

export type RulingOutcome = RunOutcome<Reading & RulingChanges>;

export function importRulings(
  options: ImportFlags & { db: ImportDb; client: HttpClient },
): Promise<RulingOutcome> {
  const { db, client, ...flags } = options;
  const { summary, find, read } = rulingReader(client);
  const source: ImportSource<Awaited<ReturnType<typeof find>>, Reading & RulingChanges> = {
    name: "scryfall-rulings",
    staging: RULING_STAGING,
    find,
    read,
    // Search never reads rulings, so it needs no refresh.
    save: async (tx, _file, saveFlags) => {
      const reading = summary();
      const { oddRecords } = reading;
      const changes = await applyRulings(tx, { ...saveFlags, oddRecords });
      return { counts: { ...reading, ...changes }, refresh: null };
    },
    readSoFar: summary,
  };
  return runImport(db, source, flags);
}

export async function checkRulings(client: HttpClient) {
  const { summary, find, read } = rulingReader(client);
  const file = await find();
  await read(file, drainRows);
  return {
    fileUri: file.uri,
    compressedBytes: file.listing.compressed_size,
    ...summary(),
    peakMemoryMb: peakMemoryMb(),
  };
}
