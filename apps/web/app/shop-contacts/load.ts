import type { Reply } from "@localcardboard/contracts";
import type { ShopContact } from "../../components/ui/card-modal/context";
import { sampleContacts } from "../card-details/samples";
import { UNCOMPRESSED } from "../uncompressed";

/** Each shop's phone and address by slug. Empty when they can't load, so the modal leaves them out. */
export async function loadContacts(origin?: string): Promise<Record<string, ShopContact>> {
  if (!origin) return sampleContacts;
  try {
    const url = new URL("/api/shops", origin);
    const response = await fetch(url, {
      cache: "no-store",
      headers: UNCOMPRESSED,
      signal: AbortSignal.timeout(8000),
    });
    const reply: Reply<"GET /api/shops"> = await response.json();
    if (response.ok && reply.ok === true) {
      return Object.fromEntries(
        reply.shops.map(({ slug, phone, street, city, state, postalCode }) => [
          slug,
          { phone, address: `${street}, ${city}, ${state} ${postalCode}` },
        ]),
      );
    }
  } catch {
    // Prices and stock matter more, so the modal carries on without these.
  }
  return {};
}
