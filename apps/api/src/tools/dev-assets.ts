import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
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
import { rows, type Db } from "@/db/query";
import { cardPrinting } from "@/db/schema";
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
}

export function defaultImageCacheDir(): string {
  return join(userInfo().homedir, ".cache", "localcardboard", "images");
}

export function defaultRulingsCacheDir(): string {
  return join(userInfo().homedir, ".cache", "localcardboard", "rulings");
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isImageSize(value: string): value is ImageSize {
  return value === "thumb" || value === "grid" || value === "display";
}

function isScryfallUrl(url: string): boolean {
  return URL.canParse(url) && isScryfall(url);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  if (Array.isArray(allParts)) {
    sanitized.all_parts = allParts.map((part) => {
      if (!isRecord(part)) return part;
      const { uri: _partUri, ...partRest } = part;
      return partRest;
    });
  }
  if (isRecord(preview)) {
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
  const cached = ({ face, name }: CardImage): CardImage => ({
    face,
    name,
    urls: {
      thumb: `/images/${scryfallId}/${face}/thumb.webp`,
      grid: `/images/${scryfallId}/${face}/grid.webp`,
      display: `/images/${scryfallId}/${face}/display.webp`,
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
  if (!scryfallId || !isScryfallId(scryfallId) || !rawSize || !isImageSize(rawSize)) return null;
  const face = rawFace === undefined ? 0 : Number(rawFace);
  return { scryfallId: scryfallId.toLowerCase(), face, size: rawSize };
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

async function downloadRulings(client: HttpClient, firstUrl: string): Promise<DevRuling[]> {
  const rulings: DevRuling[] = [];
  const pagesRead = new Set<string>();
  let pageUrl: string | null = firstUrl;
  while (pageUrl !== null) {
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
      response = await client.getResponse(pageUrl, "application/json");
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
      body = await response.json();
    } catch (error) {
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

async function downloadWebp(client: HttpClient, url: string): Promise<Buffer> {
  let response: Response;
  let bytes: Buffer;
  try {
    response = await client.getResponse(url, "image/webp");
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`${url}: HTTP ${response.status}, expected 200`);
    }
    if (response.url && !isScryfall(response.url)) {
      await response.body?.cancel();
      throw new Error(`${response.url}: redirected outside Scryfall`);
    }
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new UpstreamError(errorMessage(error));
  }
  if (mediaType(response) !== "image/webp" || !isWebp(bytes)) {
    throw new UpstreamError(`${url}: answered with no WebP image`);
  }
  return bytes;
}

function parseCachedRulings(bytes: Buffer): DevRuling[] | null {
  try {
    const parsed = cachedRulingsShape.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function writeAtomically(dir: string, name: string, content: Buffer | string) {
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.${name}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, content);
    await rename(tempPath, join(dir, name));
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

interface FileCacheOptions<T> {
  dir: string;
  maxAgeMs?: number;
  parse: (bytes: Buffer) => T | null;
  serialize: (value: T) => Buffer | string;
}

function fileCache<T>({ dir, maxAgeMs, parse, serialize }: FileCacheOptions<T>) {
  interface Pending {
    users: number;
    read?: Promise<T | null>;
    download?: Promise<T>;
  }
  const pending = new Map<string, Pending>();

  async function read(name: string): Promise<T | null> {
    const filePath = join(dir, name);
    try {
      if (maxAgeMs !== undefined) {
        const { mtimeMs } = await stat(filePath);
        if (Date.now() - mtimeMs >= maxAgeMs) return null;
      }
      return parse(await readFile(filePath));
    } catch (error) {
      if (!isMissingFile(error)) {
        console.warn(`dev-assets: cache read failed, downloading again: ${errorMessage(error)}`);
      }
      return null;
    }
  }

  async function download(name: string, fetchValue: () => Promise<T>) {
    const value = await fetchValue();
    try {
      await writeAtomically(dir, name, serialize(value));
    } catch (error) {
      console.warn(
        `dev-assets: cache write failed, serving the download uncached: ${errorMessage(error)}`,
      );
    }
    return value;
  }

  return async function lookUp(name: string, fetchValue: () => Promise<T>, refresh = false) {
    const entry: Pending = pending.get(name) ?? { users: 0 };
    pending.set(name, entry);
    entry.users++;
    try {
      if (!refresh && !entry.download) {
        const cached = await (entry.read ??= read(name));
        if (cached !== null) return { value: cached, hit: true };
      }
      const value = await (entry.download ??= download(name, fetchValue));
      return { value, hit: false };
    } finally {
      if (--entry.users === 0) pending.delete(name);
    }
  };
}

export function createDevAssetsHandler({
  db,
  searchDb = db,
  nameDb = searchDb,
  createClient,
  cacheDir,
  rulingsCacheDir,
}: DevAssetsOptions) {
  const health = createHealth({ checks: [postgresCheck(() => db)] });
  function clientQueue() {
    let ready = Promise.resolve();
    return () =>
      createClient({
        async beforeScryfallConnect() {
          const previous = ready;
          let advance!: () => void;
          ready = new Promise<void>((resolve) => {
            advance = resolve;
          });
          await previous;
          return advance;
        },
      });
  }
  const imageClient = clientQueue();
  const rulingsClient = clientQueue();

  const cachedImage = fileCache<Buffer>({
    dir: cacheDir ?? defaultImageCacheDir(),
    parse: (bytes) => (isWebp(bytes) ? bytes : null),
    serialize: (bytes) => bytes,
  });
  const cachedRulings = fileCache<DevRuling[]>({
    dir: rulingsCacheDir ?? defaultRulingsCacheDir(),
    maxAgeMs: RULINGS_TTL_MS,
    parse: parseCachedRulings,
    serialize: (rulings) => JSON.stringify(rulings),
  });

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

  async function handlePrintings(params: URLSearchParams): Promise<Response> {
    const parsed = parsePrintingsQuery(params);
    if ("error" in parsed) return jsonResponse(parsed, 400);
    const key = JSON.stringify(parsed);
    let pending = pendingPrintings.get(key);
    if (!pending) {
      pending = lookup(parsed).finally(() => pendingPrintings.delete(key));
      pendingPrintings.set(key, pending);
    }
    const { body, status } = await pending;
    return new Response(body, {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  async function handleImage(pathname: string, ifNoneMatch: string | null): Promise<Response> {
    const target = parseImagePath(pathname);
    if (!target) {
      return jsonResponse(
        {
          error:
            "Image path must be /images/<scryfallId>/<size>.webp or /images/<scryfallId>/<face>/<size>.webp (size: thumb, grid, display)",
        },
        400,
      );
    }

    const [row] = await readPrintingRowsByIds(db, [target.scryfallId]);
    if (!row) return jsonResponse({ error: `printing ${target.scryfallId} not found` }, 404);

    const face = printingImages(row.data).find((entry) => entry.face === target.face);
    if (!face) {
      return jsonResponse(
        { error: `printing ${target.scryfallId} has no WebP image for face ${target.face}` },
        404,
      );
    }

    const url = face.urls[target.size];
    if (!isScryfallUrl(url)) {
      return jsonResponse({ error: "stored image link is not a Scryfall URL" }, 502);
    }

    // The link's hash too, as Scryfall changes the link's ?version when the image changes.
    const linkHash = createHash("sha256").update(url).digest("hex").slice(0, 16);
    const tag = `"${linkHash}"`;
    const headers = { ETag: `W/${tag}`, "Cache-Control": "private, no-cache" };
    if (
      ifNoneMatch === "*" ||
      ifNoneMatch?.split(",").some((v) => v.trim().replace(/^W\//, "") === tag)
    ) {
      return new Response(null, { status: 304, headers });
    }
    const key = `${target.scryfallId}-${target.face}-${target.size}-${linkHash}`;
    const { value: bytes, hit } = await cachedImage(`${key}.webp`, () =>
      downloadWebp(imageClient(), url),
    );
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "image/webp",
        "X-Image-Cache": hit ? "hit" : "miss",
      },
    });
  }

  async function handleRulings(pathname: string, params: URLSearchParams): Promise<Response> {
    const scryfallId = parseRulingsPath(pathname);
    if (!scryfallId) {
      return jsonResponse({ error: "Rulings path must be /rulings/<scryfallId>" }, 400);
    }

    const [row] = await readPrintingRowsByIds(db, [scryfallId]);
    if (!row) return jsonResponse({ error: `printing ${scryfallId} not found` }, 404);

    const url =
      typeof row.data.rulings_uri === "string"
        ? row.data.rulings_uri
        : `https://api.scryfall.com/cards/${row.scryfall_id}/rulings`;
    if (!isScryfallUrl(url)) {
      return jsonResponse({ error: "stored rulings link is not a Scryfall URL" }, 502);
    }

    const refresh = params.get("refresh") === "1";
    const { value: rulings, hit } = await cachedRulings(
      `${row.card_key}.json`,
      () => downloadRulings(rulingsClient(), url),
      refresh,
    );
    return Response.json(
      {
        scryfallId: row.scryfall_id,
        oracleId: row.oracle_id,
        count: rulings.length,
        rulings,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Rulings-Cache": hit ? "hit" : "miss",
        },
      },
    );
  }

  return async function handleDevAssets(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ error: "only GET and HEAD are allowed" }, 405);
    }

    const url = new URL(request.url);
    try {
      let response: Response;
      if (url.pathname === "/") {
        response = jsonResponse({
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
        response = jsonResponse({ ok: report.ok }, healthStatus(report));
      } else if (url.pathname === "/printings") {
        response = await handlePrintings(url.searchParams);
      } else if (url.pathname.startsWith("/rulings/")) {
        response = await handleRulings(url.pathname, url.searchParams);
      } else if (url.pathname.startsWith("/images/")) {
        response = await handleImage(url.pathname, request.headers.get("If-None-Match"));
      } else {
        response = jsonResponse({ error: "not found" }, 404);
      }

      if (request.method === "HEAD") {
        return new Response(null, { status: response.status, headers: response.headers });
      }
      return response;
    } catch (error) {
      if (error instanceof UpstreamError) return jsonResponse({ error: error.message }, 502);
      // A failed query's message holds its SQL, which stays in the log.
      console.error("dev-assets:", error);
      return jsonResponse({ error: "internal error, see the dev-assets log" }, 500);
    }
  };
}
