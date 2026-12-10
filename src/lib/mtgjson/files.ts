import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { isStorableText, parseOrThrow, UNSTORABLE_PROBLEM } from "@/lib/parse";

const BASE = "https://mtgjson.com/api/v5";

const META_URL = `${BASE}/Meta.json`;

// MTGJSON's csv/ folder: built every night, though not listed on its downloads
// page. Its listed ID file is 622 MB unpacked, too big to read the simple way.
export const FILES = {
  prices: `${BASE}/csv/cardPrices.csv.gz`,
  cardIdentifiers: `${BASE}/csv/cardIdentifiers.csv.gz`,
  tokenIdentifiers: `${BASE}/csv/tokenIdentifiers.csv.gz`,
} as const;

// The most bytes each file may hold. MTGJSON gives only a checksum, so each cap is a few
// times the file's size on Dec 10, 2026: Meta.json 113 bytes, cardPrices 18.6 MB,
// cardIdentifiers 15.1 MB and tokenIdentifiers 0.9 MB.
const MB = 1024 * 1024;
const MAX_BYTES = new Map<string, number>([
  [META_URL, 64 * 1024],
  [FILES.prices, 100 * MB],
  [FILES.cardIdentifiers, 80 * MB],
  [FILES.tokenIdentifiers, 8 * MB],
]);

const metaShape = z.looseObject({
  data: z.looseObject({
    date: z.iso.date(),
    // The version goes into the run's counts, which Postgres can't store with a U+0000.
    version: z.string().min(1).refine(isStorableText, UNSTORABLE_PROBLEM),
  }),
});

export interface MtgjsonMeta {
  date: string;
  version: string;
}

export async function fetchMeta(client: HttpClient): Promise<MtgjsonMeta> {
  const text = await withDownloadFolder("mtgjson-meta", async (folder) => {
    const path = join(folder, "Meta.json");
    await downloadChecked(client, META_URL, path);
    return readFile(path, "utf8");
  });
  const { data } = parseOrThrow(metaShape, JSON.parse(text), "MTGJSON Meta.json");
  return { date: data.date, version: data.version };
}

export async function downloadChecked(
  client: HttpClient,
  url: string,
  path: string,
): Promise<void> {
  const maxBytes = MAX_BYTES.get(url);
  if (maxBytes === undefined) throw new Error(`${url}: no size cap for this file`);
  const published = (await client.getText(`${url}.sha256`)).trim();
  if (!/^[0-9a-f]{64}$/i.test(published)) {
    throw new Error(`${url}.sha256: not a SHA-256 checksum`);
  }
  await client.download(url, path, { sha256: published, maxBytes });
}
