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
import { gzipLineBatches } from "@/lib/gzip-lines";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { fileName, OddRecordList, type OddRecord } from "@/lib/odd-records";
import { describeProblem, unstorableText } from "@/lib/parse";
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

const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
// Exact calendar-date pattern matching z.iso.date(), including leap years.
const ISO_DATE_RE =
  /^(?:(?:\d\d[2468][048]|\d\d[13579][26]|\d\d0[48]|[02468][048]00|[13579][26]00)-02-29|\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\d|30)|(?:02)-(?:0[1-9]|1\d|2[0-8])))$/;

function fastParseRuling(value: unknown): { oracleId: string; ruling: Ruling } | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (row.object !== "ruling") return undefined;
  const oracleId = row.oracle_id;
  if (typeof oracleId !== "string" || oracleId.length !== 36 || !GUID_RE.test(oracleId)) {
    return undefined;
  }
  const source = row.source;
  if (source !== "wotc" && source !== "scryfall") return undefined;
  const publishedAt = row.published_at;
  if (
    typeof publishedAt !== "string" ||
    publishedAt.length !== 10 ||
    !ISO_DATE_RE.test(publishedAt)
  ) {
    return undefined;
  }
  const text = row.comment;
  if (typeof text !== "string" || text.length === 0) return undefined;
  return { oracleId, ruling: { publishedAt, source, text } };
}

type ReadRuling = { oracleId: string; json: string } | { id?: string; problem: string };

function readRuling(line: string): ReadRuling {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return { problem: "not valid JSON" };
  }
  let parsed = fastParseRuling(value);
  if (!parsed) {
    const result = rulingLine.safeParse(value);
    if (!result.success) {
      const id = (value as { oracle_id?: unknown } | null)?.oracle_id;
      return { ...(isScryfallId(id) && { id }), problem: describeProblem(result.error) };
    }
    parsed = result.data;
  }
  const json = JSON.stringify(parsed.ruling);
  const problem = unstorableText(parsed.ruling, json);
  if (!problem) return { oracleId: parsed.oracleId, json };
  return { id: parsed.oracleId, problem };
}

type Reading = { rulings: number; oddRecords: readonly OddRecord[] };

function rulingReader(client: HttpClient) {
  let rulings = 0;
  const odd = new OddRecordList();

  async function* stagedRows(path: string): AsyncGenerator<StagingRow> {
    const file = fileName(path);
    let number = 0;
    for await (const batch of gzipLineBatches(path)) {
      for (let i = 0; i < batch.length; i++) {
        const line = batch[i]!;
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
