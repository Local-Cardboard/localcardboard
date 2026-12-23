import type { CardFound, PrintingSummary, Reply } from "@localcardboard/contracts";
import { sampleCard } from "./samples";

/** What the card modal can show for one request. Links and pictures are full addresses. */
export type CardReply =
  | { status: "found"; details: CardFound }
  /** The card exists, but the link's printing doesn't. */
  | { status: "gone"; name: string; printings: PrintingSummary[]; nextCursor: string | null }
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
    if (wanted.printing) url.searchParams.set("printing", wanted.printing);
    if (wanted.cursor) url.searchParams.set("cursor", wanted.cursor);
    const timeout = AbortSignal.timeout(8000);
    const response = await fetch(url, {
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const reply: Reply<"GET /api/cards/{cardKey}"> = await response.json();
    const resolve = (reference: string) => new URL(reference, response.url || url).href;
    const resolveThumbnails = (printings: PrintingSummary[]) =>
      printings.map((one) => ({ ...one, thumbnail: one.thumbnail && resolve(one.thumbnail) }));

    if (reply.ok === true && response.ok) {
      const { printing, shops, printings } = reply;
      return {
        status: "found",
        details: {
          ...reply,
          printing: {
            ...printing,
            images: printing.images.map((image) => ({
              ...image,
              urls: {
                thumb: resolve(image.urls.thumb),
                grid: resolve(image.urls.grid),
                display: resolve(image.urls.display),
              },
            })),
          },
          shops: shops.map((shop) => ({ ...shop, goPath: resolve(shop.goPath) })),
          printings: resolveThumbnails(printings),
        },
      };
    }
    if (reply.ok === false) {
      switch (reply.refusal) {
        case "printing-unavailable":
          return {
            status: "gone",
            name: reply.name,
            printings: resolveThumbnails(reply.printings),
            nextCursor: reply.nextCursor,
          };
        case "invalid-cursor":
          // The printings changed while the player was looking, so start again.
          return await loadCard({ ...wanted, cursor: undefined }, origin, signal);
        case "not-found":
        // The link was cut short or mistyped.
        case "bad-request":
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
