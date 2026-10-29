import { z } from "zod";
import type { HttpClient } from "@/lib/http-client";
import { parseOrThrow } from "@/lib/scryfall/shapes";

const BASE = "https://mtgjson.com/api/v5";

export const META_URL = `${BASE}/Meta.json`;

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

export async function fetchMeta(client: HttpClient): Promise<MtgjsonMeta> {
  const { data } = parseOrThrow(metaShape, await client.getJson(META_URL), "MTGJSON Meta.json");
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
