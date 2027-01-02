import type { CardImage, PrintingSummary, Reply } from "@localcardboard/contracts";
import type { CardDetails, ModalPrinting } from "../../components/ui/card-modal/context";
import { FORMATS } from "../../components/ui/card-modal/listings";
import { headersForApi } from "../uncompressed";
import { sampleCard } from "./samples";

/**
 * What the card modal can show for one request. Links and card pictures are full addresses;
 * API-served set symbols stay same-origin paths proxied through `/api/set-symbols/[file]`.
 */
export type CardReply =
  | { status: "found"; details: CardDetails }
  /** The card exists, but the link's printing doesn't. */
  | { status: "gone"; name: string; printings: ModalPrinting[]; nextCursor: string | null }
  | { status: "missing" }
  | { status: "failed"; message?: string };

/** A page of a card's remaining printings without repeating the selected printing or shop copies. */
export type PrintingsReply =
  | { status: "printings"; printings: ModalPrinting[]; nextCursor: string | null }
  | { status: "missing" }
  | { status: "failed"; message?: string };

type Wanted = {
  card: string;
  printing?: string;
  /** Where the next page of printings starts. */
  cursor?: string;
  /** Printings per page. */
  size?: string;
};

type PrintingsWanted = Pick<Wanted, "card" | "cursor" | "size">;

const NORMAL_CARD_PAGE_SIZE = 48;

function isApiRefusal(value: unknown): value is { ok: false; refusal: string; message?: string } {
  return (
    value !== null &&
    typeof value === "object" &&
    "ok" in value &&
    value.ok === false &&
    "refusal" in value &&
    typeof value.refusal === "string"
  );
}

async function readJsonIfPresent(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType && !/\bjson\b/i.test(contentType)) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function fallbackCardSize(size?: string): string | undefined {
  if (!size || !/^[1-9]\d?$/.test(size)) return undefined;
  return Number(size) <= NORMAL_CARD_PAGE_SIZE ? size : undefined;
}

async function fallbackToCard(
  wanted: PrintingsWanted,
  origin: string,
  signal?: AbortSignal,
): Promise<PrintingsReply> {
  const size = fallbackCardSize(wanted.size);
  const fallback = await loadCard(
    { card: wanted.card, cursor: wanted.cursor, ...(size && { size }) },
    origin,
    signal,
  );
  switch (fallback.status) {
    case "found":
      return {
        status: "printings",
        printings: fallback.details.printings,
        nextCursor: fallback.details.nextCursor,
      };
    case "gone":
      return {
        status: "printings",
        printings: fallback.printings,
        nextCursor: fallback.nextCursor,
      };
    case "missing":
      return { status: "missing" };
    case "failed":
      return fallback.message
        ? { status: "failed", message: fallback.message }
        : { status: "failed" };
  }
}

function fetchApi(url: URL, origin: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(8000);
  return fetch(url, {
    cache: "no-store",
    headers: headersForApi(origin),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

function makeResolvers(base: string | URL) {
  const baseOrigin = new URL(base).origin;
  const resolve = (reference: string) => new URL(reference, base).href;
  const resolveSetSymbol = (reference: string) => {
    const resolved = new URL(reference, base);
    return resolved.origin === baseOrigin &&
      /^\/api\/set-symbols\/[a-z0-9_]+\.svg$/.test(resolved.pathname)
      ? `${resolved.pathname}${resolved.search}`
      : resolved.href;
  };
  return { resolve, resolveSetSymbol };
}

function resolvePrintings(printings: PrintingSummary[], base: string | URL): ModalPrinting[] {
  const { resolve, resolveSetSymbol } = makeResolvers(base);
  return printings.map(({ listings: _listings, ...one }) => ({
    ...one,
    setSymbol: one.setSymbol && resolveSetSymbol(one.setSymbol),
    thumbnail: one.thumbnail && resolve(one.thumbnail),
  }));
}

/** Keep displayed formats plus any format where the card is allowed, so extra-card detection stays exact. */
function slimLegalities(legalities: Partial<Record<string, string>>) {
  const kept: Partial<Record<string, string>> = {};
  for (const [format, status] of Object.entries(legalities)) {
    if (status && (FORMATS.includes(format) || status !== "not_legal")) kept[format] = status;
  }
  return kept;
}

export async function loadCard(
  wanted: Wanted,
  origin?: string,
  signal?: AbortSignal,
): Promise<CardReply> {
  if (!origin) return sampleCard(wanted.card, wanted.printing);
  // The ID goes into a path, so take nothing that could change which address we call.
  if (!/^[\w-]+$/.test(wanted.card)) return { status: "missing" };

  try {
    const url = new URL(`/api/cards/${wanted.card}`, origin);
    url.searchParams.set("pageSize", wanted.size ?? "48");
    url.searchParams.set("printingListings", "none");
    if (wanted.printing) url.searchParams.set("printing", wanted.printing);
    if (wanted.cursor) url.searchParams.set("cursor", wanted.cursor);
    const response = await fetchApi(url, origin, signal);
    const reply: Reply<"GET /api/cards/{cardKey}"> = await response.json();
    const base = response.url || url;
    const { resolve, resolveSetSymbol } = makeResolvers(base);
    const resolveImage = (image: CardImage) => ({
      ...image,
      urls: {
        thumb: resolve(image.urls.thumb),
        grid: resolve(image.urls.grid),
        display: resolve(image.urls.display),
      },
    });

    if (reply.ok === true && response.ok) {
      const { card, printing, faces, rulings, shops, coverage, printings, nextCursor } = reply;
      return {
        status: "found",
        details: {
          card: {
            cardKey: card.cardKey,
            name: card.name,
            typeLine: card.typeLine,
            manaCost: card.manaCost,
            power: card.power,
            toughness: card.toughness,
            loyalty: card.loyalty,
            defense: card.defense,
            oracleText: card.oracleText,
          },
          printing: {
            scryfallId: printing.scryfallId,
            setCode: printing.setCode,
            collectorNumber: printing.collectorNumber,
            releasedAt: printing.releasedAt,
            language: printing.language,
            setName: printing.setName,
            setSymbol: printing.setSymbol && resolveSetSymbol(printing.setSymbol),
            setType: printing.setType,
            rarity: printing.rarity,
            layout: printing.layout,
            legalities: slimLegalities(printing.legalities),
            finishes: printing.finishes,
            marketPrices: printing.marketPrices,
            artist: printing.artist,
            flavorText: printing.flavorText,
            images: printing.images.map(resolveImage),
          },
          faces: faces.map((face) => ({
            name: face.name,
            typeLine: face.typeLine,
            manaCost: face.manaCost,
            power: face.power,
            toughness: face.toughness,
            loyalty: face.loyalty,
            defense: face.defense,
            oracleText: face.oracleText,
            artist: face.artist,
            flavorText: face.flavorText,
            image: face.image && resolveImage(face.image),
          })),
          rulings,
          shops: shops.map((shop) => ({ ...shop, goPath: resolve(shop.goPath) })),
          coverage,
          printings: resolvePrintings(printings, base),
          nextCursor,
        },
      };
    }
    if (reply.ok === false) {
      switch (reply.refusal) {
        case "printing-unavailable":
          return {
            status: "gone",
            name: reply.name,
            printings: resolvePrintings(reply.printings, base),
            nextCursor: reply.nextCursor,
          };
        case "invalid-cursor":
          // The printings changed while the player was looking, so start again.
          return await loadCard({ ...wanted, cursor: undefined }, origin, signal);
        // The link was cut short or mistyped. Its last part is the printing, so the card can
        // still be there.
        case "bad-request": {
          if (!wanted.printing) return { status: "missing" };
          const { card, size } = wanted;
          const whole = await loadCard({ card, size }, origin, signal);
          if (whole.status !== "found") return whole;
          const { details } = whole;
          const { printings, nextCursor } = details;
          return { status: "gone", name: details.card.name, printings, nextCursor };
        }
        case "not-found":
          return { status: "missing" };
        default:
          return { status: "failed", message: reply.message };
      }
    }
  } catch {
    // The modal says what didn't load and offers a retry.
  }
  return { status: "failed" };
}

export async function loadCardPrintings(
  wanted: PrintingsWanted,
  origin?: string,
  signal?: AbortSignal,
): Promise<PrintingsReply> {
  if (!origin) {
    const sample = sampleCard(wanted.card);
    if (sample.status === "found") {
      return {
        status: "printings",
        printings: sample.details.printings,
        nextCursor: sample.details.nextCursor,
      };
    }
    return sample.status === "missing" ? { status: "missing" } : { status: "failed" };
  }
  // The ID goes into a path, so take nothing that could change which address we call.
  if (!/^[\w-]+$/.test(wanted.card)) return { status: "missing" };

  try {
    const url = new URL(`/api/cards/${wanted.card}/printings`, origin);
    url.searchParams.set("pageSize", wanted.size ?? "1000");
    url.searchParams.set("printingListings", "none");
    if (wanted.cursor) url.searchParams.set("cursor", wanted.cursor);
    const response = await fetchApi(url, origin, signal);
    let reply: Reply<"GET /api/cards/{cardKey}/printings">;
    if (response.status === 404) {
      const parsed = await readJsonIfPresent(response);
      // An older API release without /printings returns a framework 404 instead of an API refusal.
      if (!isApiRefusal(parsed)) return await fallbackToCard(wanted, origin, signal);
      reply = parsed as Reply<"GET /api/cards/{cardKey}/printings">;
    } else {
      reply = await response.json();
    }
    const base = response.url || url;

    if (reply.ok === true && response.ok) {
      return {
        status: "printings",
        printings: resolvePrintings(reply.printings, base),
        nextCursor: reply.nextCursor,
      };
    }
    if (reply.ok === false) {
      switch (reply.refusal) {
        case "invalid-cursor":
          // The printings changed while the player was looking, so start again.
          if (wanted.cursor) {
            return await loadCardPrintings({ ...wanted, cursor: undefined }, origin, signal);
          }
          return { status: "failed", message: reply.message };
        case "bad-request":
        case "not-found":
          return { status: "missing" };
        default:
          return { status: "failed", message: reply.message };
      }
    }
  } catch {
    // The modal says some printings didn't load and offers a retry.
  }
  return { status: "failed" };
}
