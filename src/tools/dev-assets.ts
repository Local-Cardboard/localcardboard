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

export interface PrintingImageLinks {
  face: number;
  name: string;
  thumb: string;
  grid: string;
  display: string;
}

export interface DevRuling {
  source: string;
  publishedAt: string;
  comment: string;
}

export type DevPrinting = ReturnType<typeof devPrinting>;

export interface DevAssetsOptions {
  db: Db;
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
  input: string,
  limit: number,
): Promise<{ total: number; ids: string[] }> {
  const name = straightQuoteMarks(input.normalize("NFC")).replace(/\s+/g, " ");
  const asFaces = name.replace(/\s*\/{1,2}\s*/g, " // ");
  const contains = (text: string) =>
    sql`${cardPrinting.name} ILIKE ${`%${text.replace(/[\\%_]/g, "\\$&")}%`} ESCAPE '\\'`;
  const matches =
    name === asFaces ? contains(name) : sql`(${contains(name)} OR ${contains(asFaces)})`;
  const folded = foldedNameText(name);
  const foldedFilter =
    folded.length >= 3 ? sql` AND ${cardPrinting.foldedName} LIKE ${`%${folded}%`}` : sql``;
  const found = await rows<{ scryfall_id: string; total: number }>(
    db,
    sql`
      WITH card AS (
        SELECT DISTINCT ON (card_key) card_key, scryfall_id, name, closeness, extra, printings
        FROM (
          SELECT
            ${cardKey} AS card_key,
            ${cardPrinting.scryfallId} AS scryfall_id,
            ${cardPrinting.name} AS name,
            CASE
              WHEN lower(${cardPrinting.name}) IN (lower(${name}::text), lower(${asFaces}::text)) THEN 0
              WHEN lower(${name}::text) = ANY(string_to_array(lower(${cardPrinting.name}), ' // '))
                THEN 1
              ELSE 2
            END AS closeness,
            ${extraPrinting} AS extra,
            count(*) OVER (PARTITION BY ${cardKey}) AS printings,
            ${cardPrinting.lang} = 'en' AS english,
            ${cardPrinting.releasedAt} AS released_at
          FROM ${cardPrinting}
          WHERE ${isShown}${foldedFilter} AND ${matches}
        ) printing
        ORDER BY card_key, closeness, extra, english DESC, released_at DESC, scryfall_id
      )
      SELECT scryfall_id::text, count(*) OVER ()::int AS total
      FROM card
      ORDER BY closeness, extra, printings DESC, name, card_key
      LIMIT ${limit}
    `,
  );
  return { total: found[0]?.total ?? 0, ids: found.map((row) => row.scryfall_id) };
}

function devPrinting({ card, printing, faces }: CardDetails, data: StoredPrinting) {
  const { scryfallId } = printing;
  const images: PrintingImageLinks[] = printing.images.map(({ face, name }) => ({
    face,
    name,
    thumb: `/images/${scryfallId}/${face}/thumb.webp`,
    grid: `/images/${scryfallId}/${face}/grid.webp`,
    display: `/images/${scryfallId}/${face}/display.webp`,
  }));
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
    images,
    faces: faces.map((face, index) => ({
      ...face,
      image: images.find((picture) => picture.face === (data.image_uris ? 0 : index)) ?? null,
    })),
    rulings: `/rulings/${scryfallId}`,
    scryfall: sanitizeScryfall(data),
  };
}

function printingList(printings: DevPrinting[], total = printings.length) {
  return { total, count: printings.length, printings };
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

async function downloadRulings(client: HttpClient, firstUrl: string): Promise<DevRuling[]> {
  const rulings: DevRuling[] = [];
  let pageUrl: string | null = firstUrl;
  for (let page = 0; pageUrl !== null; page++) {
    if (page >= MAX_RULINGS_PAGES) {
      throw new UpstreamError(`${firstUrl}: exceeded ${MAX_RULINGS_PAGES} rulings pages`);
    }
    if (!isScryfallUrl(pageUrl)) {
      throw new UpstreamError(`${pageUrl}: rulings page is not a Scryfall URL`);
    }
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
      const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (mediaType !== "application/json") {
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

function isWebp(contentType: string | null, bytes: Buffer): boolean {
  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "image/webp" || bytes.length < 20) return false;
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP") {
    return false;
  }
  if (bytes.readUInt32LE(4) !== bytes.length - 8) return false;
  if (!WEBP_CHUNKS.has(bytes.toString("latin1", 12, 16))) return false;
  const chunkSize = bytes.readUInt32LE(16);
  return chunkSize > 0 && 20 + chunkSize <= bytes.length;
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
  if (!isWebp(response.headers.get("content-type"), bytes)) {
    throw new UpstreamError(`${url}: answered with no WebP image`);
  }
  return bytes;
}

export function createDevAssetsHandler({
  db,
  createClient,
  cacheDir,
  rulingsCacheDir,
}: DevAssetsOptions) {
  const imageCacheDir = cacheDir ?? defaultImageCacheDir();
  const health = createHealth({ checks: [postgresCheck(() => db)] });
  const rulingsDir = rulingsCacheDir ?? defaultRulingsCacheDir();
  const inFlight = new Map<string, Promise<Buffer>>();
  const inFlightRulings = new Map<string, Promise<DevRuling[]>>();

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

  async function writeAtomically(
    dir: string,
    filePath: string,
    key: string,
    content: Buffer | string,
  ) {
    await mkdir(dir, { recursive: true });
    const tempPath = join(dir, `.${key}.${randomUUID()}.tmp`);
    try {
      await writeFile(tempPath, content);
      await rename(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true });
      throw error;
    }
  }

  async function readOrFetchImage(
    key: string,
    filePath: string,
    url: string,
  ): Promise<{ bytes: Buffer; hit: boolean }> {
    try {
      const bytes = await readFile(filePath);
      return { bytes, hit: true };
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }

    let pending = inFlight.get(key);
    if (!pending) {
      pending = (async () => {
        const bytes = await downloadWebp(imageClient(), url);
        await writeAtomically(imageCacheDir, filePath, key, bytes);
        return bytes;
      })().finally(() => {
        inFlight.delete(key);
      });
      inFlight.set(key, pending);
    }

    return { bytes: await pending, hit: false };
  }

  async function readCachedRulings(filePath: string): Promise<DevRuling[] | null> {
    try {
      const info = await stat(filePath);
      if (Date.now() - info.mtimeMs >= RULINGS_TTL_MS) return null;
      const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
      const parsed = cachedRulingsShape.safeParse(raw);
      return parsed.success ? parsed.data : null;
    } catch (error) {
      if (isMissingFile(error) || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  async function readOrFetchRulings(
    key: string,
    url: string,
    refresh: boolean,
  ): Promise<{ rulings: DevRuling[]; hit: boolean }> {
    const filePath = join(rulingsDir, `${key}.json`);
    if (!refresh) {
      const cached = await readCachedRulings(filePath);
      if (cached) return { rulings: cached, hit: true };
    }

    let pending = inFlightRulings.get(key);
    if (!pending) {
      pending = (async () => {
        const rulings = await downloadRulings(rulingsClient(), url);
        await writeAtomically(rulingsDir, filePath, key, JSON.stringify(rulings));
        return rulings;
      })().finally(() => {
        inFlightRulings.delete(key);
      });
      inFlightRulings.set(key, pending);
    }

    return { rulings: await pending, hit: false };
  }

  async function handlePrintings(params: URLSearchParams): Promise<Response> {
    for (const [key, value] of params) {
      if (!isStorableText(value)) {
        return jsonResponse(
          { error: `${key} can't hold a NUL character or a lone surrogate` },
          400,
        );
      }
    }
    const id = params.get("id")?.trim();
    const set = params.get("set")?.trim();
    const number = params.get("number")?.trim();
    const name = params.get("name")?.trim();
    const q = params.get("q")?.trim();

    if (params.has("page") && (!q || id || set || number || name)) {
      return jsonResponse({ error: "Use page with q only" }, 400);
    }
    if (id) {
      if (!isScryfallId(id)) return jsonResponse({ error: `id must be a Scryfall UUID` }, 400);
      const printings = await readCardDetails(db, { ids: [id] }, devPrinting);
      return jsonResponse(printingList(printings));
    }

    if (set || number) {
      if (!set || !number) {
        return jsonResponse({ error: "set and number must be given together" }, 400);
      }
      const printings = await readCardDetails(
        db,
        { setCode: set, collectorNumber: number },
        devPrinting,
      );
      return jsonResponse(printingList(printings));
    }

    const limit = readNumber(
      params,
      "limit",
      name ? DEFAULT_NAME_LIMIT : DEFAULT_SEARCH_LIMIT,
      MAX_LIMIT,
    );
    if (typeof limit !== "number") return jsonResponse(limit, 400);
    if (name) {
      const { total, ids } = await findPrintingsByName(db, name, limit);
      const printings = await readCardDetails(db, { ids }, devPrinting);
      return jsonResponse(printingList(printings, total));
    }

    if (q) {
      const page = readNumber(params, "page", 1, Math.floor(Number.MAX_SAFE_INTEGER / limit));
      if (typeof page !== "number") return jsonResponse(page, 400);
      const result = await search(db, {
        text: q,
        page,
        pageSize: limit,
        includeUnstocked: true,
      });
      if (!result.ok) {
        return jsonResponse({ error: result.message }, result.refusal === "timed-out" ? 503 : 400);
      }
      const ids = result.cards.map((card) => card.printing.scryfallId);
      const printings = await readCardDetails(db, { ids }, devPrinting);
      return jsonResponse({
        ...printingList(printings, result.total),
        page,
        warnings: result.warnings,
      });
    }

    return jsonResponse({ error: "Give one of: name, q, id, or set + number" }, 400);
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
    const filePath = join(imageCacheDir, `${key}.webp`);
    const { bytes, hit } = await readOrFetchImage(key, filePath, url);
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

    const cacheKey = row.card_key;
    const refresh = params.get("refresh") === "1";
    const { rulings, hit } = await readOrFetchRulings(cacheKey, url, refresh);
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
            doubleFaced: "/printings?q=is:transform+or+is:mdfc&limit=10",
            allPrintings: "/printings?q=!%22Delver+of+Secrets%22+unique:prints&limit=50&page=1",
            rulings: "/rulings/<scryfallId>",
            image: "/images/<scryfallId>/<size>.webp",
            faceImage: "/images/<scryfallId>/<face>/<size>.webp",
          },
          imageSizes: IMAGE_SIZES,
          faces:
            "Use faces[].image for each face. A shared picture appears on both faces. A missing picture is null. Use images[] to download each picture once.",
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
