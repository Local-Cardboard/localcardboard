import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { nameLettersAsRead } from "@/db/fold";
import { printingMarketPrices, type PrintingMarketPrices } from "@/db/prices";
import { rows, type Db } from "@/db/query";
import { cardPrinting, cardSet } from "@/db/schema";
import { search } from "@/db/search/engine";
import { extraPrinting } from "@/db/search/extras";
import { isCurrent } from "@/db/search/set-lookup";
import { cardKey, isShown } from "@/db/shown-printings";
import { errorMessage } from "@/lib/error-message";
import type { HttpClient } from "@/lib/http-client";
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

export interface DevPrinting {
  scryfallId: string;
  oracleId: string | null;
  name: string;
  setCode: string;
  setName: string | null;
  setType: string | null;
  collectorNumber: string;
  releasedAt: string;
  rarity: string;
  layout: string;
  manaCost: string | null;
  typeLine: string;
  oracleText: string | null;
  flavorText: string | null;
  artist: string | null;
  finishes: string[];
  legalities: Record<string, string>;
  marketPrices: PrintingMarketPrices;
  images: PrintingImageLinks[];
  rulings: string;
  scryfall: Record<string, unknown>;
}

interface StoredImageUris {
  thumb?: unknown;
  grid?: unknown;
  display?: unknown;
}

interface StoredFace extends Record<string, unknown> {
  name?: unknown;
  oracle_text?: unknown;
  flavor_text?: unknown;
  image_uris?: StoredImageUris | null;
}

interface StoredPrintingData extends Record<string, unknown> {
  name?: unknown;
  mana_cost?: unknown;
  oracle_text?: unknown;
  flavor_text?: unknown;
  artist?: unknown;
  set_name?: unknown;
  set_type?: unknown;
  rulings_uri?: unknown;
  image_uris?: StoredImageUris | null;
  card_faces?: StoredFace[] | null;
}

interface PrintingRow {
  scryfall_id: string;
  oracle_id: string | null;
  name: string;
  set_code: string;
  collector_number: string;
  released_at: string;
  rarity: string;
  layout: string;
  type_line: string;
  face_mana_cost: string[];
  finishes: string[];
  legalities: Record<string, string>;
  data: StoredPrintingData;
}

interface FaceSource {
  face: number;
  name: string;
  urls: Record<ImageSize, string>;
}

export interface DevAssetsOptions {
  db: Db;
  createClient: () => HttpClient;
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

function readWebpUrls(uris: StoredImageUris | null | undefined): Record<ImageSize, string> | null {
  if (!uris) return null;
  const { thumb, grid, display } = uris;
  if (typeof thumb !== "string" || typeof grid !== "string" || typeof display !== "string") {
    return null;
  }
  return { thumb, grid, display };
}

function extractFaces(row: PrintingRow): FaceSource[] {
  const whole = readWebpUrls(row.data.image_uris);
  if (whole) return [{ face: 0, name: row.name, urls: whole }];
  const faces = Array.isArray(row.data.card_faces) ? row.data.card_faces : [];
  const found: FaceSource[] = [];
  for (const [index, face] of faces.entries()) {
    const urls = readWebpUrls(face.image_uris);
    if (!urls) continue;
    const faceName = typeof face.name === "string" && face.name.length > 0 ? face.name : row.name;
    found.push({ face: index, name: faceName, urls });
  }
  return found;
}

// Scryfall's own mana cost, or else each face's joined as Scryfall joins a split card's:
// a transform or reversible card has one only on its faces.
function manaCostOf(row: PrintingRow): string | null {
  if (typeof row.data.mana_cost === "string" && row.data.mana_cost !== "") {
    return row.data.mana_cost;
  }
  const costs = row.face_mana_cost.filter((cost) => cost !== "");
  return costs.length > 0 ? costs.join(" // ") : null;
}

function isScryfallUrl(url: string): boolean {
  return URL.canParse(url) && isScryfall(url);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractFaceText(
  data: StoredPrintingData,
  field: "oracle_text" | "flavor_text",
): string | null {
  const whole = data[field];
  if (typeof whole === "string" && whole !== "") return whole;
  if (!Array.isArray(data.card_faces)) return null;
  const parts = data.card_faces
    .map((face) => {
      const text = face[field];
      return typeof text === "string" && text !== "" ? text : null;
    })
    .filter((text): text is string => text !== null);
  return parts.length > 0 ? parts.join("\n//\n") : null;
}

function sanitizeScryfall(data: StoredPrintingData): Record<string, unknown> {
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

function parseLimit(raw: string | null, fallback: number): number | { error: string } {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    return { error: `limit takes a whole number from 1 to ${MAX_LIMIT}, not ${raw}` };
  }
  const value = Number(raw);
  if (value < 1 || value > MAX_LIMIT) {
    return { error: `limit takes a whole number from 1 to ${MAX_LIMIT}, not ${raw}` };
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

const PRINTING_SELECT = sql`
  SELECT
    ${cardPrinting.scryfallId}::text AS scryfall_id,
    ${cardPrinting.oracleId}::text AS oracle_id,
    ${cardPrinting.name} AS name,
    ${cardPrinting.setCode} AS set_code,
    ${cardPrinting.collectorNumber} AS collector_number,
    ${cardPrinting.releasedAt}::text AS released_at,
    ${cardPrinting.rarity} AS rarity,
    ${cardPrinting.layout} AS layout,
    ${cardPrinting.typeLine} AS type_line,
    ${cardPrinting.faceManaCost} AS face_mana_cost,
    ${cardPrinting.finishes} AS finishes,
    ${cardPrinting.legalities} AS legalities,
    ${cardPrinting.data} AS data
  FROM ${cardPrinting}
`;

async function fetchPrintingRowsByIds(db: Db, ids: readonly string[]): Promise<PrintingRow[]> {
  if (ids.length === 0) return [];
  const idList = sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const found = await rows<PrintingRow>(
    db,
    sql`${PRINTING_SELECT} WHERE ${cardPrinting.scryfallId} IN (${idList}) AND ${isShown}`,
  );
  const byId = new Map(found.map((row) => [row.scryfall_id, row]));
  const ordered: PrintingRow[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (row) ordered.push(row);
  }
  return ordered;
}

async function fetchPrintingRowBySetNumber(
  db: Db,
  setCode: string,
  collectorNumber: string,
): Promise<PrintingRow[]> {
  const normalizedSet = setCode.trim().toLowerCase();
  const normalizedNumber = collectorNumber.trim();
  const currentSet = isCurrent(cardSet);
  const currentSetId = sql`(
    SELECT ${cardSet.scryfallId} FROM ${cardSet}
    WHERE ${currentSet} AND ${cardSet.code} = ${normalizedSet}
    LIMIT 1
  )`;
  return rows<PrintingRow>(
    db,
    sql`
      ${PRINTING_SELECT}
      WHERE ${cardPrinting.setCode} = ${normalizedSet}
        AND lower(${cardPrinting.collectorNumber}) = lower(${normalizedNumber})
        AND ${isShown}
      ORDER BY
        (${cardPrinting.setId} = ${currentSetId}) DESC NULLS LAST,
        (${cardPrinting.collectorNumber} = ${normalizedNumber}) DESC,
        (${cardPrinting.lang} = 'en') DESC,
        ${cardPrinting.releasedAt} DESC,
        ${cardPrinting.scryfallId} ASC
      LIMIT 1
    `,
  );
}

async function findPrintingsByName(
  db: Db,
  name: string,
  limit: number,
): Promise<{ total: number; ids: string[] }> {
  const holdsName = `%${name.replace(/[\\%_]/g, "\\$&")}%`;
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
              WHEN lower(${cardPrinting.name}) = lower(${name}::text) THEN 0
              WHEN lower(${name}::text) = ANY(string_to_array(lower(${cardPrinting.name}), ' // '))
                THEN 1
              ELSE 2
            END AS closeness,
            ${extraPrinting} AS extra,
            count(*) OVER (PARTITION BY ${cardKey}) AS printings,
            ${cardPrinting.lang} = 'en' AS english,
            ${cardPrinting.releasedAt} AS released_at
          FROM ${cardPrinting}
          WHERE ${isShown}${foldedFilter} AND ${cardPrinting.name} ILIKE ${holdsName} ESCAPE '\\'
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

async function hydratePrintings(
  db: Db,
  printingRows: readonly PrintingRow[],
): Promise<DevPrinting[]> {
  const ids = printingRows.map((row) => row.scryfall_id);
  const pricesByPrinting = await printingMarketPrices(db, ids);
  return printingRows.map((row) => {
    const faces = extractFaces(row);
    const images: PrintingImageLinks[] = faces.map(({ face, name }) => ({
      face,
      name,
      thumb: `/images/${row.scryfall_id}/${face}/thumb.webp`,
      grid: `/images/${row.scryfall_id}/${face}/grid.webp`,
      display: `/images/${row.scryfall_id}/${face}/display.webp`,
    }));
    return {
      scryfallId: row.scryfall_id,
      oracleId: row.oracle_id,
      name: row.name,
      setCode: row.set_code,
      setName: typeof row.data.set_name === "string" ? row.data.set_name : null,
      setType: typeof row.data.set_type === "string" ? row.data.set_type : null,
      collectorNumber: row.collector_number,
      releasedAt: row.released_at,
      rarity: row.rarity,
      layout: row.layout,
      manaCost: manaCostOf(row),
      typeLine: row.type_line,
      oracleText: extractFaceText(row.data, "oracle_text"),
      flavorText: extractFaceText(row.data, "flavor_text"),
      artist:
        typeof row.data.artist === "string" && row.data.artist !== "" ? row.data.artist : null,
      finishes: row.finishes,
      legalities: row.legalities,
      marketPrices: pricesByPrinting.get(row.scryfall_id) ?? {},
      images,
      rulings: `/rulings/${row.scryfall_id}`,
      scryfall: sanitizeScryfall(row.data),
    };
  });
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
  const rulingsDir = rulingsCacheDir ?? defaultRulingsCacheDir();
  const inFlight = new Map<string, Promise<Buffer>>();
  const inFlightRulings = new Map<string, Promise<DevRuling[]>>();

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
        const bytes = await downloadWebp(createClient(), url);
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
        const rulings = await downloadRulings(createClient(), url);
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

    if (id) {
      if (!isScryfallId(id)) return jsonResponse({ error: `id must be a Scryfall UUID` }, 400);
      const found = await fetchPrintingRowsByIds(db, [id.toLowerCase()]);
      const printings = await hydratePrintings(db, found);
      return jsonResponse({ count: printings.length, printings });
    }

    if (set || number) {
      if (!set || !number) {
        return jsonResponse({ error: "set and number must be given together" }, 400);
      }
      const found = await fetchPrintingRowBySetNumber(db, set, number);
      const printings = await hydratePrintings(db, found);
      return jsonResponse({ count: printings.length, printings });
    }

    if (name) {
      const limit = parseLimit(params.get("limit"), DEFAULT_NAME_LIMIT);
      if (typeof limit !== "number") return jsonResponse(limit, 400);
      const { total, ids } = await findPrintingsByName(db, name, limit);
      const found = await fetchPrintingRowsByIds(db, ids);
      const printings = await hydratePrintings(db, found);
      return jsonResponse({ total, count: printings.length, printings });
    }

    if (q) {
      const limit = parseLimit(params.get("limit"), DEFAULT_SEARCH_LIMIT);
      if (typeof limit !== "number") return jsonResponse(limit, 400);
      const result = await search(db, {
        text: q,
        page: 1,
        pageSize: limit,
        includeUnstocked: true,
      });
      if (!result.ok) return jsonResponse({ error: result.message }, 400);
      const ids = result.cards.map((card) => card.printing.scryfallId);
      const found = await fetchPrintingRowsByIds(db, ids);
      const printings = await hydratePrintings(db, found);
      return jsonResponse({
        total: result.total,
        count: printings.length,
        printings,
      });
    }

    return jsonResponse(
      {
        error: "Give one of: name, q, id, or set + number",
      },
      400,
    );
  }

  async function handleImage(pathname: string): Promise<Response> {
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

    const [row] = await fetchPrintingRowsByIds(db, [target.scryfallId]);
    if (!row) return jsonResponse({ error: `printing ${target.scryfallId} not found` }, 404);

    const face = extractFaces(row).find((entry) => entry.face === target.face);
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
    const key = `${target.scryfallId}-${target.face}-${target.size}-${linkHash}`;
    const filePath = join(imageCacheDir, `${key}.webp`);
    const { bytes, hit } = await readOrFetchImage(key, filePath, url);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "no-store",
        "X-Image-Cache": hit ? "hit" : "miss",
      },
    });
  }

  async function handleRulings(pathname: string, params: URLSearchParams): Promise<Response> {
    const scryfallId = parseRulingsPath(pathname);
    if (!scryfallId) {
      return jsonResponse({ error: "Rulings path must be /rulings/<scryfallId>" }, 400);
    }

    const [row] = await fetchPrintingRowsByIds(db, [scryfallId]);
    if (!row) return jsonResponse({ error: `printing ${scryfallId} not found` }, 404);

    const url =
      typeof row.data.rulings_uri === "string"
        ? row.data.rulings_uri
        : `https://api.scryfall.com/cards/${row.scryfall_id}/rulings`;
    if (!isScryfallUrl(url)) {
      return jsonResponse({ error: "stored rulings link is not a Scryfall URL" }, 502);
    }

    const cacheKey = row.oracle_id ?? row.scryfall_id;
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
            rulings: "/rulings/<scryfallId>",
            image: "/images/<scryfallId>/<size>.webp",
            faceImage: "/images/<scryfallId>/<face>/<size>.webp",
          },
          imageSizes: IMAGE_SIZES,
          notes:
            "WebP images are cached from Scryfall and must stay unaltered with artist and copyright visible. Market prices are TCGplayer USD retail prices from MTGJSON.",
        });
      } else if (url.pathname === "/health") {
        response = jsonResponse({ ok: true });
      } else if (url.pathname === "/printings") {
        response = await handlePrintings(url.searchParams);
      } else if (url.pathname.startsWith("/rulings/")) {
        response = await handleRulings(url.pathname, url.searchParams);
      } else if (url.pathname.startsWith("/images/")) {
        response = await handleImage(url.pathname);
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
