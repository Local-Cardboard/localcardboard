import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  printingImages,
  readCardDetails,
  readPrintingRowsByIds,
  type CardDetails,
  type StoredPrinting,
} from "@/db/card-details";
import { nameLettersAsRead, straightQuoteMarks } from "@/db/fold";
import { resolveImageSpecUrl } from "@/db/image-spec";
import { AbortedError, DeadlineExceeded, isAborted, readsBefore, rows, type Db } from "@/db/query";
import { cardPrinting, cardPrintingImage } from "@/db/schema";
import { search } from "@/db/search/engine";
import { extraPrinting } from "@/db/search/extras";
import { cardKey, isShown } from "@/db/shown-printings";
import type { CardImage } from "@/lib/contract";
import { errorMessage } from "@/lib/error-message";
import { createHealth, healthStatus } from "@/lib/health";
import { postgresCheck } from "@/lib/health/postgres";
import type { HttpClient, HttpClientOptions } from "@/lib/http-client";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { isStorableText } from "@/lib/parse";
import { isScryfallId } from "@/lib/scryfall/shapes";

export const IMAGE_SIZES = ["thumb", "grid", "display"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

const MAX_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 10;
const DEFAULT_NAME_LIMIT = 1;
const RULINGS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RULINGS_PAGES = 10;
const IMAGE_DB_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
const MAX_LINK_HASH_ENTRIES = 8_192;
const MAX_VALIDATED_DISK_ENTRIES = 4_096;
const NO_CACHE_CONTROL = "private, no-cache";
const INTERNAL_ORIGIN = "http://127.0.0.1";

export interface DevRuling {
  source: string;
  publishedAt: string;
  comment: string;
}

export type DevPrinting = ReturnType<typeof devPrinting>;

export interface DevAssetsOptions {
  db: Db;
  searchDb?: Db;
  nameDb?: Db;
  createClient: (options: Pick<HttpClientOptions, "beforeScryfallConnect">) => HttpClient;
  cacheDir?: string;
  rulingsCacheDir?: string;
  /** Optional byte cap for bounded in-memory validated WebP LRU cache. Defaults to 0 (disabled). */
  imageMemoryCacheBytes?: number;
  /** Optional per-request DB lookup deadline budget in ms. Defaults to 10_000 ms. */
  imageDbTimeoutMs?: number;
}

export interface DirectRequest {
  method: "GET" | "HEAD";
  path: string;
  ifNoneMatch: string | null;
  signal?: AbortSignal;
}

export interface DirectResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer | string | null;
}

export type DirectHandler = (request: DirectRequest) => Promise<DirectResponse>;
type DevAssetsHandler = (request: Request) => Promise<Response>;

const directHandlers = new WeakMap<DevAssetsHandler, DirectHandler>();

export function directDevAssetsHandler(handle: DevAssetsHandler): DirectHandler | undefined {
  return directHandlers.get(handle);
}

export function defaultImageCacheDir(): string {
  return join(userInfo().homedir, ".cache", "localcardboard", "images");
}

export function defaultRulingsCacheDir(): string {
  return join(userInfo().homedir, ".cache", "localcardboard", "rulings");
}

function jsonReply(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): DirectResponse {
  const text = JSON.stringify(body);
  return {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Content-Length": String(Buffer.byteLength(text)),
      ...extraHeaders,
    },
    body: text,
  };
}

function abortedReply(): DirectResponse {
  return { status: 499, headers: { "Cache-Control": "no-store" }, body: null };
}

// Pure deterministic hash of a Scryfall image URL (bounded LRU avoids re-hashing hot URLs).
const linkHashCache = new Map<string, { linkHash: string; tag: string; etag: string }>();

function imageLinkMeta(url: string): { linkHash: string; tag: string; etag: string } {
  const cached = linkHashCache.get(url);
  if (cached !== undefined) {
    linkHashCache.delete(url);
    linkHashCache.set(url, cached);
    return cached;
  }
  const linkHash = createHash("sha256").update(url).digest("hex").slice(0, 16);
  const tag = `"${linkHash}"`;
  const entry = { linkHash, tag, etag: `W/${tag}` };
  if (linkHashCache.size >= MAX_LINK_HASH_ENTRIES) {
    const oldest = linkHashCache.keys().next().value;
    if (oldest !== undefined) linkHashCache.delete(oldest);
  }
  linkHashCache.set(url, entry);
  return entry;
}

function imageLinkHash(url: string): string {
  return imageLinkMeta(url).linkHash;
}

function matchesIfNoneMatch(header: string | null, tag: string): boolean {
  if (!header) return false;
  if (header === "*" || header === tag || header === `W/${tag}`) return true;
  const trimmed = header.trim();
  if (trimmed === "*") return true;
  return trimmed.split(",").some((v) => v.trim().replace(/^W\//, "") === tag);
}

function isScryfallUrl(url: string): boolean {
  return URL.canParse(url) && isScryfall(url);
}

function sanitizeScryfall(data: StoredPrinting): Record<string, unknown> {
  const {
    image_uris: _imageUris,
    prices: _prices,
    purchase_uris: _purchaseUris,
    rulings_uri: _rulingsUri,
    uri: _uri,
    prints_search_uri: _printsSearchUri,
    set_uri: _setUri,
    set_search_uri: _setSearchUri,
    related_uris: _relatedUris,
    card_faces: cardFaces,
    all_parts: allParts,
    preview,
    ...rest
  } = data;
  const sanitized: Record<string, unknown> = { ...rest };
  if (Array.isArray(cardFaces)) {
    sanitized.card_faces = cardFaces.map(({ image_uris: _faceImages, ...faceRest }) => faceRest);
  }
  if (allParts) {
    sanitized.all_parts = allParts.map(({ uri: _partUri, ...partRest }) => partRest);
  }
  if (preview) {
    const { source_uri: _sourceUri, ...previewRest } = preview;
    sanitized.preview = previewRest;
  } else if (preview !== undefined) {
    sanitized.preview = preview;
  }
  return sanitized;
}

function readNumber(
  params: URLSearchParams,
  key: "page" | "limit",
  fallback: number,
  max: number,
): number | { error: string } {
  const raw = params.get(key);
  if (raw === null || raw === "") return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || value < 1 || value > max) {
    return { error: `${key} takes a whole number from 1 to ${max}, not ${raw}` };
  }
  return value;
}

function foldedNameText(value: string): string {
  return nameLettersAsRead(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

async function findPrintingsByName(
  db: Db,
  { name: input, folded, limit }: NameQuery,
): Promise<{ total: number; ids: string[] }> {
  const name = straightQuoteMarks(input.normalize("NFC")).replace(/\s+/g, " ");
  const asFaces = name.replace(/ ?\/{1,2} ?/g, " // ");
  const contains = (text: string) =>
    sql`${cardPrinting.name} ILIKE ${`%${text.replace(/[\\%_]/g, "\\$&")}%`} ESCAPE '\\'`;
  const matches =
    name === asFaces ? contains(name) : sql`(${contains(name)} OR ${contains(asFaces)})`;
  // Pack each printing's tie-break tuple into one C-collated key so a single HashAggregate
  // picks the winning printing and counts matching printings per card_key without sorting
  // every matching row twice or spilling to disk on broad 1-2 character queries.
  const closeness = sql`CASE
    WHEN lower(${cardPrinting.name}) IN (lower(${name}::text), lower(${asFaces}::text)) THEN '0'
    WHEN strpos(${cardPrinting.name}, ' // ') > 0
      AND lower(${name}::text) = ANY(string_to_array(lower(${cardPrinting.name}), ' // '))
      THEN '1'
    ELSE '2'
  END`;
  const bestKey = sql`(${closeness}
    || CASE WHEN ${extraPrinting} THEN '1' ELSE '0' END
    || CASE WHEN ${cardPrinting.lang} = 'en' THEN '0' ELSE '1' END
    || lpad((DATE '9999-12-31' - ${cardPrinting.releasedAt})::text, 7, '0')
    || ${cardPrinting.scryfallId}::text
    || ${cardPrinting.name}) COLLATE "C"`;
  const found = await rows<{ scryfall_id: string; total: number }>(
    db,
    sql`
      WITH card AS (
        SELECT
          ${cardKey} AS card_key,
          count(*)::int AS printings,
          min(${bestKey}) AS best
        FROM ${cardPrinting}
        WHERE ${isShown} AND ${cardPrinting.foldedName} LIKE ${`%${folded}%`} AND ${matches}
        GROUP BY 1
      )
      SELECT substr(best, 11, 36) AS scryfall_id, count(*) OVER ()::int AS total
      FROM card
      ORDER BY substr(best, 1, 2) COLLATE "C", printings DESC, substr(best, 47) COLLATE "default", card_key
      LIMIT ${limit}
    `,
  );
  return { total: found[0]?.total ?? 0, ids: found.map((row) => row.scryfall_id) };
}

function devPrinting({ card, printing, faces }: CardDetails, data: StoredPrinting) {
  const { scryfallId } = printing;
  const versioned = (face: number, size: ImageSize, url: string) =>
    `/images/${scryfallId}/${face}/${size}.webp?v=${imageLinkHash(url)}`;
  const cached = ({ face, name, urls }: CardImage): CardImage => ({
    face,
    name,
    urls: {
      thumb: versioned(face, "thumb", urls.thumb),
      grid: versioned(face, "grid", urls.grid),
      display: versioned(face, "display", urls.display),
    },
  });
  return {
    scryfallId,
    oracleId: card.oracleId,
    name: card.name,
    setCode: printing.setCode,
    setName: printing.setName,
    setType: printing.setType,
    collectorNumber: printing.collectorNumber,
    releasedAt: printing.releasedAt,
    rarity: printing.rarity,
    layout: printing.layout,
    manaCost: card.manaCost,
    typeLine: card.typeLine,
    oracleText: card.oracleText,
    flavorText: printing.flavorText,
    artist: printing.artist,
    finishes: printing.finishes,
    legalities: printing.legalities,
    marketPrices: printing.marketPrices,
    images: printing.images.map(cached),
    faces: faces.map((face) => ({ ...face, image: face.image && cached(face.image) })),
    rulings: `/rulings/${scryfallId}`,
    scryfall: sanitizeScryfall(data),
  };
}

function printingList(printings: DevPrinting[], total = printings.length) {
  return { total, count: printings.length, printings };
}

type NameQuery = { name: string; folded: string; limit: number };

type PrintingQuery =
  | { ids: string[] }
  | { setCode: string; collectorNumber: string }
  | NameQuery
  | { q: string; limit: number; page: number };

function parsePrintingsQuery(params: URLSearchParams): PrintingQuery | { error: string } {
  for (const [key, value] of params) {
    if (!isStorableText(value))
      return { error: `${key} can't hold a NUL character or a lone surrogate` };
  }
  const id = params.get("id")?.trim();
  const set = params.get("set")?.trim();
  const number = params.get("number")?.trim();
  const name = params.get("name")?.trim();
  const q = params.get("q")?.trim();

  if (params.has("page") && (!q || id || set || number || name))
    return { error: "Use page with q only" };
  if (id) {
    if (!isScryfallId(id)) return { error: "id must be a Scryfall UUID" };
    return { ids: [id.toLowerCase()] };
  }
  if (set || number) {
    if (!set || !number) return { error: "set and number must be given together" };
    return { setCode: set.toLowerCase(), collectorNumber: number };
  }
  const limit = readNumber(
    params,
    "limit",
    name ? DEFAULT_NAME_LIMIT : DEFAULT_SEARCH_LIMIT,
    MAX_LIMIT,
  );
  if (typeof limit !== "number") return limit;
  if (name) return { name, folded: foldedNameText(name), limit };
  if (!q) return { error: "Give one of: name, q, id, or set + number" };
  const page = readNumber(params, "page", 1, Math.floor(Number.MAX_SAFE_INTEGER / limit));
  if (typeof page !== "number") return page;
  return { q, limit, page };
}

function printingReply(body: unknown, status = 200) {
  return { status, body: JSON.stringify(body) };
}

function parseImagePath(
  pathname: string,
): { scryfallId: string; face: number; size: ImageSize } | null {
  const match = /^\/images\/([^/]+)(?:\/(\d+))?\/(thumb|grid|display)\.webp$/.exec(pathname);
  if (!match) return null;
  const [, scryfallId, rawFace, rawSize] = match;
  const size = IMAGE_SIZES.find((name) => name === rawSize);
  if (!scryfallId || !isScryfallId(scryfallId) || !size) return null;
  const face = rawFace === undefined ? 0 : Number(rawFace);
  return { scryfallId: scryfallId.toLowerCase(), face, size };
}

function parseRulingsPath(pathname: string): string | null {
  const match = /^\/rulings\/([^/]+)$/.exec(pathname);
  if (!match) return null;
  const [, scryfallId] = match;
  return scryfallId && isScryfallId(scryfallId) ? scryfallId.toLowerCase() : null;
}

function isMissingFile(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

class UpstreamError extends Error {}

const rulingShape = z.looseObject({
  source: z.string(),
  published_at: z.string(),
  comment: z.string(),
});

const rulingsPageShape = z
  .looseObject({
    object: z.literal("list"),
    data: z.array(rulingShape),
    has_more: z.boolean(),
    next_page: z.url().nullish(),
  })
  .refine((page) => !page.has_more || page.next_page != null);

const cachedRulingsShape = z.array(
  z.object({
    source: z.string(),
    publishedAt: z.string(),
    comment: z.string(),
  }),
);

function mediaType(response: Response): string | undefined {
  return response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
}

async function downloadRulings(
  client: HttpClient,
  firstUrl: string,
  signal?: AbortSignal,
): Promise<DevRuling[]> {
  const rulings: DevRuling[] = [];
  const pagesRead = new Set<string>();
  let pageUrl: string | null = firstUrl;
  while (pageUrl !== null) {
    if (signal?.aborted) throw new AbortedError();
    if (pagesRead.has(pageUrl)) {
      throw new UpstreamError(`${pageUrl}: rulings pages loop back to this page`);
    }
    if (pagesRead.size >= MAX_RULINGS_PAGES) {
      throw new UpstreamError(`${firstUrl}: exceeded ${MAX_RULINGS_PAGES} rulings pages`);
    }
    if (!isScryfallUrl(pageUrl)) {
      throw new UpstreamError(`${pageUrl}: rulings page is not a Scryfall URL`);
    }
    pagesRead.add(pageUrl);
    let response: Response;
    let body: unknown;
    try {
      response = await client.getResponse(pageUrl, "application/json", undefined, signal);
      if (signal?.aborted) {
        await response.body?.cancel();
        throw new AbortedError();
      }
      if (response.status !== 200) {
        await response.body?.cancel();
        throw new Error(`${pageUrl}: HTTP ${response.status}, expected 200`);
      }
      if (response.url && !isScryfallUrl(response.url)) {
        await response.body?.cancel();
        throw new Error(`${response.url}: redirected outside Scryfall`);
      }
      if (mediaType(response) !== "application/json") {
        await response.body?.cancel();
        throw new Error(`${pageUrl}: answered with no JSON rulings list`);
      }
      const bytes = await readBodyBytes(response, signal);
      body = JSON.parse(bytes.toString("utf8")) as unknown;
    } catch (error) {
      if (isAborted(error) || signal?.aborted) throw new AbortedError();
      throw new UpstreamError(errorMessage(error));
    }
    const parsed = rulingsPageShape.safeParse(body);
    if (!parsed.success) {
      throw new UpstreamError(`${pageUrl}: unexpected rulings shape`);
    }
    for (const item of parsed.data.data) {
      rulings.push({
        source: item.source,
        publishedAt: item.published_at,
        comment: item.comment,
      });
    }
    pageUrl = parsed.data.has_more && parsed.data.next_page ? parsed.data.next_page : null;
  }
  return rulings;
}

const WEBP_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X"]);

function isWebp(bytes: Buffer): boolean {
  if (bytes.length < 20) return false;
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") {
    return false;
  }
  if (bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  if (!WEBP_CHUNKS.has(bytes.toString("latin1", 12, 16)) || bytes.readUInt32LE(16) === 0) {
    return false;
  }
  // The chunks fill the file, each with a byte of padding after an odd size.
  let end = 12;
  while (end + 8 <= bytes.length) {
    const size = bytes.readUInt32LE(end + 4);
    end += 8 + size + (size % 2);
  }
  return end === bytes.length;
}

async function readBodyBytes(response: Response, signal?: AbortSignal): Promise<Buffer> {
  if (signal?.aborted) {
    await response.body?.cancel().catch(() => {});
    throw new AbortedError();
  }
  const stream = response.body;
  if (!stream) return Buffer.alloc(0);

  const reader = stream.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) {
      await reader.cancel().catch(() => {});
      throw new AbortedError();
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted) throw new AbortedError();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
    if (chunks.length === 0) return Buffer.alloc(0);
    if (chunks.length === 1) {
      const single = chunks[0]!;
      return Buffer.from(single.buffer, single.byteOffset, single.byteLength);
    }
    return Buffer.concat(chunks, total);
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }
}

async function downloadWebp(
  client: HttpClient,
  url: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (signal?.aborted) throw new AbortedError();
  let response: Response;
  let bytes: Buffer;
  try {
    response = await client.getResponse(url, "image/webp", undefined, signal);
    if (signal?.aborted) {
      await response.body?.cancel();
      throw new AbortedError();
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`${url}: HTTP ${response.status}, expected 200`);
    }
    if (response.url && !isScryfall(response.url)) {
      await response.body?.cancel();
      throw new Error(`${response.url}: redirected outside Scryfall`);
    }
    if (mediaType(response) !== "image/webp") {
      await response.body?.cancel();
      throw new Error(`${url}: answered with no WebP image`);
    }
    bytes = await readBodyBytes(response, signal);
  } catch (error) {
    if (isAborted(error) || signal?.aborted) throw new AbortedError();
    throw new UpstreamError(errorMessage(error));
  }
  if (!isWebp(bytes)) {
    throw new UpstreamError(`${url}: answered with no WebP image`);
  }
  return bytes;
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new AbortedError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new AbortedError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

interface FaceUrls {
  thumb: string;
  grid: string;
  display: string;
}

type PrintingImageMap = ReadonlyMap<number, FaceUrls>;

function parseWebpUrls(raw: unknown): FaceUrls | null {
  if (!raw || typeof raw !== "object") return null;
  const { thumb, grid, display } = raw as Record<string, unknown>;
  if (typeof thumb !== "string" || typeof grid !== "string" || typeof display !== "string") {
    return null;
  }
  return { thumb, grid, display };
}

function extractPrintingImageMap(imageUris: unknown, faceImageUris: unknown): PrintingImageMap {
  const map = new Map<number, FaceUrls>();
  const whole = parseWebpUrls(imageUris);
  if (whole) {
    map.set(0, whole);
    return map;
  }
  if (Array.isArray(faceImageUris)) {
    for (let face = 0; face < faceImageUris.length; face++) {
      const urls = parseWebpUrls(faceImageUris[face]);
      if (urls) map.set(face, urls);
    }
  }
  return map;
}

function decodeImageSpecMap(scryfallId: string, imageSpec: string): PrintingImageMap {
  const id = scryfallId.toLowerCase();
  const map = new Map<number, FaceUrls>();
  if (imageSpec === "") return map;
  for (const face of [0, 1]) {
    const thumb = resolveImageSpecUrl(id, imageSpec, face, "thumb");
    const grid = resolveImageSpecUrl(id, imageSpec, face, "grid");
    const display = resolveImageSpecUrl(id, imageSpec, face, "display");
    if (thumb !== null && grid !== null && display !== null) {
      map.set(face, { thumb, grid, display });
    }
  }
  return map;
}

async function readPrintingImageMap(
  db: Db,
  scryfallId: string,
  deadline: number,
  signal?: AbortSignal,
): Promise<PrintingImageMap | null> {
  if (signal?.aborted) throw new AbortedError();
  if (performance.now() >= deadline) throw new DeadlineExceeded();
  if (typeof (db as { select?: unknown }).select !== "function") {
    const [row] = await readPrintingRowsByIds(db, [scryfallId]);
    if (signal?.aborted) throw new AbortedError();
    if (performance.now() >= deadline) throw new DeadlineExceeded();
    if (!row) return null;
    const map = new Map<number, FaceUrls>();
    for (const entry of printingImages(row.data)) {
      map.set(entry.face, entry.urls);
    }
    return map;
  }
  const read = readsBefore(db, deadline, undefined, signal);
  const found = await read(
    (tx) =>
      tx
        .select({
          imageSpec: cardPrintingImage.imageSpec,
          imageUris: sql<unknown>`CASE WHEN ${cardPrintingImage.imageSpec} IS NULL THEN ${cardPrinting.data}->'image_uris' END`,
          faceImageUris: sql<unknown>`CASE
            WHEN ${cardPrintingImage.imageSpec} IS NULL
              AND jsonb_typeof(${cardPrinting.data}->'card_faces') = 'array'
            THEN (
              SELECT jsonb_agg(face->'image_uris' ORDER BY ord)
              FROM jsonb_array_elements(${cardPrinting.data}->'card_faces') WITH ORDINALITY AS faces(face, ord)
            )
          END`,
        })
        .from(cardPrinting)
        .leftJoin(
          cardPrintingImage,
          sql`${cardPrintingImage.scryfallId} = ${cardPrinting.scryfallId}`,
        )
        .where(sql`${cardPrinting.scryfallId} = ${scryfallId}::uuid AND ${isShown}`)
        .prepare()
        .execute(),
    { single: true },
  );
  const [row] = found;
  if (!row) return null;
  if (typeof row.imageSpec === "string") {
    return decodeImageSpecMap(scryfallId, row.imageSpec);
  }
  return extractPrintingImageMap(row.imageUris, row.faceImageUris);
}

function createByteLru(maxBytes: number) {
  const entries = new Map<string, Buffer>();
  let totalBytes = 0;
  return {
    get(key: string): Buffer | undefined {
      const value = entries.get(key);
      if (!value) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set(key: string, value: Buffer): void {
      if (value.byteLength > maxBytes) return;
      const existing = entries.get(key);
      if (existing !== undefined) {
        totalBytes -= existing.byteLength;
        entries.delete(key);
      }
      while (totalBytes + value.byteLength > maxBytes) {
        const oldest = entries.entries().next().value;
        if (!oldest) break;
        entries.delete(oldest[0]);
        totalBytes -= oldest[1].byteLength;
      }
      entries.set(key, value);
      totalBytes += value.byteLength;
    },
  };
}

function parseCachedRulings(bytes: Buffer): DevRuling[] | null {
  try {
    const parsed = cachedRulingsShape.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

interface ValidatedDiskStat {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

function sameDiskStat(a: ValidatedDiskStat, b: ValidatedDiskStat): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function readBigIntStat(info: unknown): ValidatedDiskStat | null {
  if (!info || typeof info !== "object") return null;
  const s = info as {
    isFile?: () => boolean;
    dev?: unknown;
    ino?: unknown;
    size?: unknown;
    mtimeNs?: unknown;
    ctimeNs?: unknown;
  };
  if (
    typeof s.isFile !== "function" ||
    !s.isFile() ||
    typeof s.dev !== "bigint" ||
    typeof s.ino !== "bigint" ||
    typeof s.size !== "bigint" ||
    typeof s.mtimeNs !== "bigint" ||
    typeof s.ctimeNs !== "bigint"
  ) {
    return null;
  }
  return { dev: s.dev, ino: s.ino, size: s.size, mtimeNs: s.mtimeNs, ctimeNs: s.ctimeNs };
}

async function writeAtomically(
  dir: string,
  name: string,
  content: Buffer | string,
  captureStat = false,
): Promise<ValidatedDiskStat | null> {
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.${name}.${randomUUID()}.tmp`);
  const targetPath = join(dir, name);
  const expectedSize = BigInt(
    typeof content === "string" ? Buffer.byteLength(content) : content.byteLength,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    if (!captureStat) {
      await writeFile(tempPath, content);
      await rename(tempPath, targetPath);
      return null;
    }
    handle = await open(tempPath, "wx", 0o600);
    await handle.writeFile(content);
    const written = readBigIntStat(await handle.stat({ bigint: true }));
    const toClose = handle;
    handle = undefined;
    await toClose.close();
    await rename(tempPath, targetPath);
    if (!written || written.size !== expectedSize) return null;
    try {
      const after = readBigIntStat(await stat(targetPath, { bigint: true }));
      if (
        after &&
        after.dev === written.dev &&
        after.ino === written.ino &&
        after.size === expectedSize &&
        after.mtimeNs === written.mtimeNs
      ) {
        return after;
      }
    } catch {
      // Best-effort stat capture for HEAD fast path; never fail the download.
    }
    return null;
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

interface FileCacheOptions<T> {
  dir: string;
  maxAgeMs?: number;
  parse: (bytes: Buffer) => T | null;
  serialize: (value: T) => Buffer | string;
  trackValidatedStat?: boolean;
}

interface SharedOp<T> {
  promise: Promise<T>;
  controller: AbortController;
  users: number;
  settled: boolean;
}

function fileCache<T>({
  dir,
  maxAgeMs,
  parse,
  serialize,
  trackValidatedStat = false,
}: FileCacheOptions<T>) {
  interface Pending {
    users: number;
    read?: SharedOp<T | null>;
    download?: SharedOp<T>;
  }
  const pending = new Map<string, Pending>();
  const validatedDisk = new Map<string, ValidatedDiskStat>();

  function rememberValidatedStat(name: string, verified: ValidatedDiskStat) {
    if (validatedDisk.has(name)) validatedDisk.delete(name);
    else if (validatedDisk.size >= MAX_VALIDATED_DISK_ENTRIES) {
      const oldest = validatedDisk.keys().next().value;
      if (oldest !== undefined) validatedDisk.delete(oldest);
    }
    validatedDisk.set(name, verified);
  }

  async function readValidatedFile(
    name: string,
    filePath: string,
    signal: AbortSignal,
  ): Promise<T | null> {
    const handle = await open(filePath, "r");
    try {
      if (signal.aborted) throw new AbortedError();
      const before = readBigIntStat(await handle.stat({ bigint: true }));
      if (signal.aborted) throw new AbortedError();
      if (maxAgeMs !== undefined && before) {
        if (Date.now() - Number(before.mtimeNs / 1_000_000n) >= maxAgeMs) return null;
      }
      const bytes = await handle.readFile({ signal });
      if (signal.aborted) throw new AbortedError();
      const parsed = parse(bytes);
      if (parsed === null) {
        validatedDisk.delete(name);
        return null;
      }
      const after = readBigIntStat(await handle.stat({ bigint: true }));
      if (signal.aborted) throw new AbortedError();
      if (
        before &&
        after &&
        sameDiskStat(before, after) &&
        before.size === BigInt(bytes.byteLength)
      ) {
        rememberValidatedStat(name, after);
      } else {
        validatedDisk.delete(name);
      }
      return parsed;
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async function read(name: string, signal: AbortSignal): Promise<T | null> {
    if (signal.aborted) throw new AbortedError();
    const filePath = join(dir, name);
    try {
      if (trackValidatedStat) {
        return await readValidatedFile(name, filePath, signal);
      }
      if (maxAgeMs !== undefined) {
        const { mtimeMs } = await stat(filePath);
        if (signal.aborted) throw new AbortedError();
        if (Date.now() - mtimeMs >= maxAgeMs) return null;
      }
      const bytes = await readFile(filePath, { signal });
      if (signal.aborted) throw new AbortedError();
      return parse(bytes);
    } catch (error) {
      if (signal.aborted || isAborted(error)) throw new AbortedError();
      validatedDisk.delete(name);
      if (!isMissingFile(error)) {
        console.warn(`dev-assets: cache read failed, downloading again: ${errorMessage(error)}`);
      }
      return null;
    }
  }

  async function download(
    name: string,
    fetchValue: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ) {
    const value = await fetchValue(signal);
    if (signal.aborted) throw new AbortedError();
    const serialized = serialize(value);
    try {
      const verified = await writeAtomically(dir, name, serialized, trackValidatedStat);
      if (verified) rememberValidatedStat(name, verified);
      else validatedDisk.delete(name);
    } catch (error) {
      validatedDisk.delete(name);
      console.warn(
        `dev-assets: cache write failed, serving the download uncached: ${errorMessage(error)}`,
      );
    }
    return value;
  }

  async function statValidatedSize(name: string, signal?: AbortSignal): Promise<number | null> {
    if (signal?.aborted) throw new AbortedError();
    if (!trackValidatedStat || pending.has(name)) return null;
    const expected = validatedDisk.get(name);
    if (!expected) return null;
    const filePath = join(dir, name);
    try {
      const current = readBigIntStat(await stat(filePath, { bigint: true }));
      if (signal?.aborted) throw new AbortedError();
      if (!current || !sameDiskStat(current, expected)) {
        validatedDisk.delete(name);
        return null;
      }
      // Refresh LRU order on verified hit.
      rememberValidatedStat(name, current);
      return Number(current.size);
    } catch (error) {
      if (signal?.aborted || isAborted(error)) throw new AbortedError();
      validatedDisk.delete(name);
      return null;
    }
  }

  async function lookUp(
    name: string,
    fetchValue: (signal: AbortSignal) => Promise<T>,
    refresh = false,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) throw new AbortedError();
    const entry: Pending = pending.get(name) ?? { users: 0 };
    pending.set(name, entry);
    entry.users++;
    try {
      if (!refresh && !entry.download) {
        let readOp = entry.read;
        if (!readOp) {
          const controller = new AbortController();
          const op: SharedOp<T | null> = {
            controller,
            users: 0,
            settled: false,
            promise: read(name, controller.signal).finally(() => {
              op.settled = true;
            }),
          };
          op.promise.catch(() => {});
          entry.read = op;
          readOp = op;
        }
        readOp.users++;
        let cached: T | null;
        try {
          cached = await awaitWithSignal(readOp.promise, signal);
        } finally {
          readOp.users--;
          if (readOp.users === 0 && !readOp.settled) {
            if (entry.read === readOp) entry.read = undefined;
            readOp.controller.abort();
          }
        }
        if (cached !== null) return { value: cached, hit: true };
      }

      if (signal?.aborted) throw new AbortedError();
      let dlOp = entry.download;
      if (!dlOp) {
        const controller = new AbortController();
        const op: SharedOp<T> = {
          controller,
          users: 0,
          settled: false,
          promise: download(name, fetchValue, controller.signal).finally(() => {
            op.settled = true;
          }),
        };
        op.promise.catch(() => {});
        entry.download = op;
        dlOp = op;
      }
      dlOp.users++;
      try {
        const value = await awaitWithSignal(dlOp.promise, signal);
        return { value, hit: false };
      } finally {
        dlOp.users--;
        if (dlOp.users === 0 && !dlOp.settled) {
          if (entry.download === dlOp) entry.download = undefined;
          dlOp.controller.abort();
        }
      }
    } finally {
      if (--entry.users === 0) pending.delete(name);
    }
  }

  return { lookUp, statValidatedSize };
}

export function createDevAssetsHandler({
  db,
  searchDb = db,
  nameDb = searchDb,
  createClient,
  cacheDir,
  rulingsCacheDir,
  imageMemoryCacheBytes = 0,
  imageDbTimeoutMs = IMAGE_DB_TIMEOUT_MS,
}: DevAssetsOptions): DevAssetsHandler {
  const health = createHealth({ checks: [postgresCheck(() => db)] });
  function clientQueue() {
    let busy = false;
    type Waiter = {
      signal?: AbortSignal;
      admit: () => void;
    };
    const waiting = new Set<Waiter>();

    const release = () => {
      for (const next of waiting) {
        waiting.delete(next);
        if (next.signal?.aborted) continue;
        next.admit();
        return;
      }
      busy = false;
    };

    const acquire = (signal?: AbortSignal): Promise<() => void> => {
      if (signal?.aborted) return Promise.reject(new AbortedError());
      const makeAdvance = () => {
        let done = false;
        return () => {
          if (done) return;
          done = true;
          release();
        };
      };
      if (!busy) {
        busy = true;
        return Promise.resolve(makeAdvance());
      }
      return new Promise<() => void>((resolve, reject) => {
        const onAbort = () => {
          waiting.delete(waiter);
          reject(new AbortedError());
        };
        const waiter: Waiter = {
          signal,
          admit() {
            signal?.removeEventListener("abort", onAbort);
            if (signal?.aborted) {
              release();
              reject(new AbortedError());
              return;
            }
            resolve(makeAdvance());
          },
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        waiting.add(waiter);
      });
    };

    return (signal?: AbortSignal) =>
      createClient({
        beforeScryfallConnect: () => acquire(signal),
      });
  }
  const imageClient = clientQueue();
  const rulingsClient = clientQueue();

  const cachedImage = fileCache<Buffer>({
    dir: cacheDir ?? defaultImageCacheDir(),
    parse: (bytes) => (isWebp(bytes) ? bytes : null),
    serialize: (bytes) => bytes,
    trackValidatedStat: true,
  });
  const cachedRulings = fileCache<DevRuling[]>({
    dir: rulingsCacheDir ?? defaultRulingsCacheDir(),
    maxAgeMs: RULINGS_TTL_MS,
    parse: parseCachedRulings,
    serialize: (rulings) => JSON.stringify(rulings),
  });

  const imageMemoryCache =
    imageMemoryCacheBytes > 0 ? createByteLru(imageMemoryCacheBytes) : undefined;

  // Strictly linearizable per-printing DB coalescer: callers never join a SELECT whose
  // dispatch began before they arrived. Each caller's deadline starts when it enters the queue
  // and expires independently without canceling callers that still have budget left.
  interface ImageMetaWaiter {
    deadline: number;
    resolve: (value: PrintingImageMap | null) => void;
    reject: (error: unknown) => void;
    timer: NodeJS.Timeout | undefined;
    settled: boolean;
    signal?: AbortSignal;
    onAbort?: () => void;
    batch?: ImageMetaBatch;
  }

  interface ImageMetaBatch {
    controller: AbortController;
    remaining: number;
    waiters: ImageMetaWaiter[];
  }

  interface ImageMetaSlot {
    active: ImageMetaBatch | null;
    scheduled: boolean;
    waiting: Set<ImageMetaWaiter>;
  }

  const pendingImageMeta = new Map<string, ImageMetaSlot>();

  function settleMetaWaiter(waiter: ImageMetaWaiter, settle: () => void): void {
    if (waiter.settled) return;
    waiter.settled = true;
    clearTimeout(waiter.timer);
    waiter.timer = undefined;
    if (waiter.onAbort) waiter.signal?.removeEventListener("abort", waiter.onAbort);
    settle();
  }

  function pruneMetaSlot(scryfallId: string, slot: ImageMetaSlot): void {
    if (!slot.active && !slot.scheduled && slot.waiting.size === 0) {
      if (pendingImageMeta.get(scryfallId) === slot) pendingImageMeta.delete(scryfallId);
    }
  }

  // A caller that aborts or hits its deadline leaves immediately. Other callers keep waiting.
  function leaveMetaBatch(
    scryfallId: string,
    slot: ImageMetaSlot,
    waiter: ImageMetaWaiter,
    error: Error,
  ): void {
    if (waiter.settled) return;
    slot.waiting.delete(waiter);
    settleMetaWaiter(waiter, () => waiter.reject(error));
    const { batch } = waiter;
    if (batch) {
      if (--batch.remaining === 0) batch.controller.abort();
    } else {
      pruneMetaSlot(scryfallId, slot);
    }
  }

  function dispatchMetaSlot(scryfallId: string, slot: ImageMetaSlot): void {
    if (slot.active || slot.waiting.size === 0) {
      pruneMetaSlot(scryfallId, slot);
      return;
    }
    const now = performance.now();
    const live: ImageMetaWaiter[] = [];
    let maxDeadline = -Infinity;
    for (const waiter of slot.waiting) {
      slot.waiting.delete(waiter);
      if (waiter.settled) continue;
      if (now >= waiter.deadline) {
        settleMetaWaiter(waiter, () => waiter.reject(new DeadlineExceeded()));
      } else {
        live.push(waiter);
        if (waiter.deadline > maxDeadline) maxDeadline = waiter.deadline;
      }
    }
    if (live.length === 0) {
      pruneMetaSlot(scryfallId, slot);
      return;
    }
    const controller = new AbortController();
    const batch: ImageMetaBatch = {
      controller,
      remaining: live.length,
      waiters: live,
    };
    for (const waiter of live) waiter.batch = batch;
    slot.active = batch;

    void readPrintingImageMap(db, scryfallId, maxDeadline, controller.signal)
      .then(
        (value) => {
          const finishedAt = performance.now();
          for (const waiter of batch.waiters) {
            if (waiter.settled) continue;
            if (finishedAt >= waiter.deadline) {
              settleMetaWaiter(waiter, () => waiter.reject(new DeadlineExceeded()));
            } else {
              settleMetaWaiter(waiter, () => waiter.resolve(value));
            }
          }
        },
        (error: unknown) => {
          for (const waiter of batch.waiters) {
            if (waiter.settled) continue;
            settleMetaWaiter(waiter, () => waiter.reject(error));
          }
        },
      )
      .finally(() => {
        if (slot.active === batch) slot.active = null;
        if (slot.waiting.size > 0 && !slot.scheduled) {
          slot.scheduled = true;
          queueMicrotask(() => {
            slot.scheduled = false;
            dispatchMetaSlot(scryfallId, slot);
          });
        } else {
          pruneMetaSlot(scryfallId, slot);
        }
      });
  }

  function lookupPrintingImages(
    scryfallId: string,
    signal?: AbortSignal,
  ): Promise<PrintingImageMap | null> {
    if (signal?.aborted) return Promise.reject(new AbortedError());
    const now = performance.now();
    const deadline = now + imageDbTimeoutMs;
    const leftMs = deadline - now;
    if (!(leftMs > 0)) return Promise.reject(new DeadlineExceeded());

    let slot = pendingImageMeta.get(scryfallId);
    if (!slot) {
      slot = { active: null, scheduled: false, waiting: new Set() };
      pendingImageMeta.set(scryfallId, slot);
    }
    const activeSlot = slot;

    return new Promise<PrintingImageMap | null>((resolve, reject) => {
      const waiter: ImageMetaWaiter = {
        deadline,
        resolve,
        reject,
        timer: undefined,
        settled: false,
        signal,
      };
      if (Number.isFinite(leftMs)) {
        waiter.timer = setTimeout(
          () => leaveMetaBatch(scryfallId, activeSlot, waiter, new DeadlineExceeded()),
          Math.min(Math.ceil(leftMs), MAX_TIMEOUT_MS),
        );
      }
      if (signal) {
        const onAbort = () => leaveMetaBatch(scryfallId, activeSlot, waiter, new AbortedError());
        waiter.onAbort = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
      }

      activeSlot.waiting.add(waiter);
      if (!activeSlot.active && !activeSlot.scheduled) {
        activeSlot.scheduled = true;
        queueMicrotask(() => {
          activeSlot.scheduled = false;
          dispatchMetaSlot(scryfallId, activeSlot);
        });
      }
    });
  }

  const pendingPrintings = new Map<string, ReturnType<typeof lookup>>();

  async function lookup(query: PrintingQuery) {
    if ("ids" in query || "setCode" in query) {
      const printings = await readCardDetails(db, query, devPrinting);
      return printingReply(printingList(printings));
    }
    if ("name" in query) {
      // Substrings under three characters have no trigram for the folded name index.
      const pool = query.folded.length >= 3 ? nameDb : searchDb;
      const { total, ids } = await findPrintingsByName(pool, query);
      const printings = await readCardDetails(pool, { ids }, devPrinting);
      return printingReply(printingList(printings, total));
    }
    const result = await search(searchDb, {
      text: query.q,
      page: query.page,
      pageSize: query.limit,
      includeUnstocked: true,
    });
    if (!result.ok)
      return printingReply({ error: result.message }, result.refusal === "timed-out" ? 503 : 400);
    const ids = result.cards.map((card) => card.printing.scryfallId);
    const printings = await readCardDetails(searchDb, { ids }, devPrinting);
    return printingReply({
      ...printingList(printings, result.total),
      page: query.page,
      warnings: result.warnings,
    });
  }

  async function handlePrintings(params: URLSearchParams): Promise<DirectResponse> {
    const parsed = parsePrintingsQuery(params);
    if ("error" in parsed) return jsonReply(parsed, 400);
    const key = JSON.stringify(parsed);
    let pending = pendingPrintings.get(key);
    if (!pending) {
      pending = lookup(parsed).finally(() => pendingPrintings.delete(key));
      pendingPrintings.set(key, pending);
    }
    const { body, status } = await pending;
    return {
      status,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Content-Length": String(Buffer.byteLength(body)),
      },
      body,
    };
  }

  async function handleImage(
    pathname: string,
    ifNoneMatch: string | null,
    headOnly: boolean,
    signal?: AbortSignal,
  ): Promise<DirectResponse> {
    if (signal?.aborted) return abortedReply();
    const target = parseImagePath(pathname);
    if (!target) {
      const bad = jsonReply(
        {
          error:
            "Image path must be /images/<scryfallId>/<size>.webp or /images/<scryfallId>/<face>/<size>.webp (size: thumb, grid, display)",
        },
        400,
      );
      return headOnly ? { status: bad.status, headers: bad.headers, body: null } : bad;
    }

    const images = await lookupPrintingImages(target.scryfallId, signal);
    if (!images) return jsonReply({ error: `printing ${target.scryfallId} not found` }, 404);

    const faceUrls = images.get(target.face);
    if (!faceUrls) {
      return jsonReply(
        { error: `printing ${target.scryfallId} has no WebP image for face ${target.face}` },
        404,
      );
    }

    const url = faceUrls[target.size];
    if (!isScryfallUrl(url)) {
      return jsonReply({ error: "stored image link is not a Scryfall URL" }, 502);
    }

    // The link's hash too, as Scryfall changes the link's ?version when the image changes.
    // Always require revalidation (private, no-cache + ETag) so newly hidden or content-warned
    // printings stop serving on the very next load instead of staying cached in browsers.
    const { linkHash, tag, etag } = imageLinkMeta(url);
    const headers: Record<string, string> = {
      ETag: etag,
      "Cache-Control": NO_CACHE_CONTROL,
    };
    if (matchesIfNoneMatch(ifNoneMatch, tag)) {
      return { status: 304, headers, body: null };
    }

    const fileName = `${target.scryfallId}-${target.face}-${target.size}-${linkHash}.webp`;
    const memBytes = imageMemoryCache?.get(fileName);
    if (memBytes !== undefined) {
      return {
        status: 200,
        headers: {
          ...headers,
          "Content-Type": "image/webp",
          "Content-Length": String(memBytes.byteLength),
          "X-Image-Cache": "hit",
        },
        body: headOnly ? null : memBytes,
      };
    }

    if (headOnly) {
      const diskSize = await cachedImage.statValidatedSize(fileName, signal);
      if (diskSize !== null) {
        return {
          status: 200,
          headers: {
            ...headers,
            "Content-Type": "image/webp",
            "Content-Length": String(diskSize),
            "X-Image-Cache": "hit",
          },
          body: null,
        };
      }
    }

    const { value: bytes, hit } = await cachedImage.lookUp(
      fileName,
      (dlSignal) => downloadWebp(imageClient(dlSignal), url, dlSignal),
      false,
      signal,
    );
    imageMemoryCache?.set(fileName, bytes);
    return {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "image/webp",
        "Content-Length": String(bytes.byteLength),
        "X-Image-Cache": hit ? "hit" : "miss",
      },
      body: headOnly ? null : bytes,
    };
  }

  async function handleRulings(
    pathname: string,
    params: URLSearchParams,
    signal?: AbortSignal,
  ): Promise<DirectResponse> {
    if (signal?.aborted) return abortedReply();
    const scryfallId = parseRulingsPath(pathname);
    if (!scryfallId) {
      return jsonReply({ error: "Rulings path must be /rulings/<scryfallId>" }, 400);
    }

    const [row] = await readPrintingRowsByIds(db, [scryfallId]);
    if (signal?.aborted) return abortedReply();
    if (!row) return jsonReply({ error: `printing ${scryfallId} not found` }, 404);

    const url =
      typeof row.data.rulings_uri === "string"
        ? row.data.rulings_uri
        : `https://api.scryfall.com/cards/${row.scryfall_id}/rulings`;
    if (!isScryfallUrl(url)) {
      return jsonReply({ error: "stored rulings link is not a Scryfall URL" }, 502);
    }

    const refresh = params.get("refresh") === "1";
    const { value: rulings, hit } = await cachedRulings.lookUp(
      `${row.card_key}.json`,
      (dlSignal) => downloadRulings(rulingsClient(dlSignal), url, dlSignal),
      refresh,
      signal,
    );
    return jsonReply(
      {
        scryfallId: row.scryfall_id,
        oracleId: row.oracle_id,
        count: rulings.length,
        rulings,
      },
      200,
      { "X-Rulings-Cache": hit ? "hit" : "miss" },
    );
  }

  async function handleDirect(request: DirectRequest): Promise<DirectResponse> {
    if (request.signal?.aborted) return abortedReply();
    try {
      let reply: DirectResponse;
      // Fast path for /images/ without URL object allocation on normal paths.
      if (
        request.path.startsWith("/images/") &&
        !request.path.includes("#") &&
        !request.path.includes("%")
      ) {
        const q = request.path.indexOf("?");
        const pathname = q === -1 ? request.path : request.path.slice(0, q);
        reply = await handleImage(
          pathname,
          request.ifNoneMatch,
          request.method === "HEAD",
          request.signal,
        );
      } else {
        const rawUrl = `${INTERNAL_ORIGIN}${request.path}`;
        if (!URL.canParse(rawUrl)) return jsonReply({ error: "not found" }, 404);
        const url = new URL(rawUrl);
        if (url.pathname === "/") {
          reply = jsonReply({
            name: "Local Cardboard dev card assets",
            routes: {
              health: "/health",
              byName: "/printings?name=Lightning+Bolt",
              bySetNumber: "/printings?set=blb&number=100",
              byId: "/printings?id=<scryfallId>",
              bySearch: "/printings?q=t:creature+set:blb&limit=6",
              byFace: "/printings?name=Insectile+Aberration",
              withoutAccents: "/printings?q=!%22Nazgul%22",
              doubleFaced: "/printings?q=is:transform+or+is:mdfc&limit=10",
              allPrintings: "/printings?q=!%22Delver+of+Secrets%22+unique:prints&limit=50&page=1",
              rulings: "/rulings/<scryfallId>",
              image: "/images/<scryfallId>/<size>.webp",
              faceImage: "/images/<scryfallId>/<face>/<size>.webp",
            },
            imageSizes: IMAGE_SIZES,
            pictures:
              "images[] and faces[].image have the player API's CardImage shape: face, name and urls.thumb, urls.grid and urls.display. Resolve each URL against this server's address: new URL(urls.grid, replyUrl). A shared picture appears on both faces. A missing picture is null. Use images[] to download each picture once.",
            gallery:
              "Download only the size you need, two pictures at a time. Save them for repeat previews. Cold requests share one Scryfall request per second.",
            notes:
              "WebP images are cached from Scryfall and must stay unaltered with artist and copyright visible. Market prices are TCGplayer USD retail prices from MTGJSON.",
          });
        } else if (url.pathname === "/health") {
          const { report } = await health();
          reply = jsonReply({ ok: report.ok }, healthStatus(report));
        } else if (url.pathname === "/printings") {
          reply = await handlePrintings(url.searchParams);
        } else if (url.pathname.startsWith("/rulings/")) {
          reply = await handleRulings(url.pathname, url.searchParams, request.signal);
        } else if (url.pathname.startsWith("/images/")) {
          reply = await handleImage(
            url.pathname,
            request.ifNoneMatch,
            request.method === "HEAD",
            request.signal,
          );
        } else {
          reply = jsonReply({ error: "not found" }, 404);
        }
      }

      if (request.method === "HEAD" && reply.body !== null) {
        return { status: reply.status, headers: reply.headers, body: null };
      }
      return reply;
    } catch (error) {
      if (isAborted(error)) return abortedReply();
      if (error instanceof UpstreamError) return jsonReply({ error: error.message }, 502);
      // A failed query's message holds its SQL, which stays in the log.
      console.error("dev-assets:", error);
      return jsonReply({ error: "internal error, see the dev-assets log" }, 500);
    }
  }

  async function handleDevAssets(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method === "HEAD" ? "HEAD" : "GET";
    const reply = await handleDirect({
      method,
      path: `${url.pathname}${url.search}`,
      ifNoneMatch: request.headers.get("If-None-Match"),
      signal: request.signal,
    });
    const body =
      reply.body === null
        ? null
        : typeof reply.body === "string"
          ? reply.body
          : new Uint8Array(
              reply.body.buffer as ArrayBuffer,
              reply.body.byteOffset,
              reply.body.byteLength,
            );
    return new Response(body, { status: reply.status, headers: reply.headers });
  }

  directHandlers.set(handleDevAssets, handleDirect);
  return handleDevAssets;
}
