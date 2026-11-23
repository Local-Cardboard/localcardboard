import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { withDownloadFolder, type HttpClient } from "@/lib/http-client";
import { parseOrThrow } from "@/lib/parse";

const BASE = "https://mtgjson.com/api/v5";

const META_URL = `${BASE}/Meta.json`;

// MTGJSON's csv/ folder: built every night, though not listed on its downloads
// page. Its listed ID file is 622 MB unpacked, too big to read the simple way.
export const FILES = {
  prices: `${BASE}/csv/cardPrices.csv.gz`,
  cardIdentifiers: `${BASE}/csv/cardIdentifiers.csv.gz`,
  tokenIdentifiers: `${BASE}/csv/tokenIdentifiers.csv.gz`,
} as const;

const metaShape = z.looseObject({
  data: z.looseObject({ date: z.iso.date(), version: z.string().min(1) }),
});

export interface MtgjsonMeta {
  // The build's date, e.g. "2026-10-28"; every price in it carries this date.
  date: string;
  version: string;
}

// Downloaded rather than read with getJson, so the bytes parsed are the bytes checked
// against Meta.json's published SHA-256 (decision 54).
export async function fetchMeta(client: HttpClient): Promise<MtgjsonMeta> {
  const text = await withDownloadFolder("mtgjson-meta", async (folder) => {
    const path = join(folder, "Meta.json");
    await downloadChecked(client, META_URL, path);
    return readFile(path, "utf8");
  });
  const { data } = parseOrThrow(metaShape, JSON.parse(text), "MTGJSON Meta.json");
  return { date: data.date, version: data.version };
}

// Downloads `url` to `path`, checked against the SHA-256 MTGJSON publishes beside it.
export async function downloadChecked(
  client: HttpClient,
  url: string,
  path: string,
): Promise<void> {
  const published = (await client.getText(`${url}.sha256`)).trim();
  if (!/^[0-9a-f]{64}$/i.test(published)) {
    throw new Error(`${url}.sha256: not a SHA-256 checksum`);
  }
  await client.download(url, path, { sha256: published });
}
