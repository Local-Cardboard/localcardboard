import type { CardImage, PrintingSummary, Reply } from "@localcardboard/contracts";
import type { CardDetails, ModalPrinting } from "../../components/ui/card-modal/context";
import { UNCOMPRESSED } from "../uncompressed";
import { sampleCard } from "./samples";

/** What the card modal can show for one request. Links and pictures are full addresses. */
export type CardReply =
  | { status: "found"; details: CardDetails }
  /** The card exists, but the link's printing doesn't. */
  | { status: "gone"; name: string; printings: ModalPrinting[]; nextCursor: string | null }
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
    url.searchParams.set("printingListings", "none");
    if (wanted.printing) url.searchParams.set("printing", wanted.printing);
    if (wanted.cursor) url.searchParams.set("cursor", wanted.cursor);
    const timeout = AbortSignal.timeout(8000);
    const response = await fetch(url, {
      cache: "no-store",
      headers: UNCOMPRESSED,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const reply: Reply<"GET /api/cards/{cardKey}"> = await response.json();
    const resolve = (reference: string) => new URL(reference, response.url || url).href;
    const resolveImage = (image: CardImage) => ({
      ...image,
      urls: {
        thumb: resolve(image.urls.thumb),
        grid: resolve(image.urls.grid),
        display: resolve(image.urls.display),
      },
    });
    const resolvePrintings = (printings: PrintingSummary[]) =>
      printings.map(({ listings: _listings, ...one }) => ({
        ...one,
        setSymbol: one.setSymbol && resolve(one.setSymbol),
        thumbnail: one.thumbnail && resolve(one.thumbnail),
      }));

    if (reply.ok === true && response.ok) {
      const { printing, faces, shops, printings } = reply;
      return {
        status: "found",
        details: {
          ...reply,
          printing: {
            ...printing,
            setSymbol: printing.setSymbol && resolve(printing.setSymbol),
            images: printing.images.map(resolveImage),
          },
          faces: faces.map((face) => ({ ...face, image: face.image && resolveImage(face.image) })),
          shops: shops.map((shop) => ({ ...shop, goPath: resolve(shop.goPath) })),
          printings: resolvePrintings(printings),
        },
      };
    }
    if (reply.ok === false) {
      switch (reply.refusal) {
        case "printing-unavailable":
          return {
            status: "gone",
            name: reply.name,
            printings: resolvePrintings(reply.printings),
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
