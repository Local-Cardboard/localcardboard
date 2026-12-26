import type { Reply } from "@localcardboard/contracts";
import type { ShopContact } from "../../components/ui/card-modal/context";
import { sampleContacts } from "../card-details/samples";
import { UNCOMPRESSED } from "../uncompressed";

type Contacts = Record<string, ShopContact>;

/** A card opened this long after a phone or address changes always shows the new one. */
const KEPT_MS = 60_000;

let kept: { origin: string; until: number; contacts: Promise<Contacts> } | undefined;

/** Remaining whole seconds that the current contacts reply may stay in a browser's private cache. */
export function contactsMaxAge(origin?: string): number {
  if (!origin) return Math.floor(KEPT_MS / 1000);
  if (kept?.origin !== origin) return 0;
  return Math.max(
    0,
    Math.min(Math.floor(KEPT_MS / 1000), Math.ceil((kept.until - performance.now()) / 1000)),
  );
}

/** Each shop's phone and address by slug. Empty when they can't load, so the modal leaves them out. */
export function loadContacts(origin?: string): Promise<Contacts> {
  if (!origin) return Promise.resolve(sampleContacts);
  if (kept?.origin === origin && performance.now() < kept.until) return kept.contacts;
  // Counts from before the request, as the reply can't be older than that. Keeps the request
  // itself, so cards opened at the same moment share it.
  const asked = { origin, until: performance.now() + KEPT_MS, contacts: askContacts(origin) };
  kept = asked;
  void asked.contacts.then((contacts) => {
    // Keep no failure, and no empty list.
    if (kept === asked && Object.keys(contacts).length === 0) kept = undefined;
  });
  return asked.contacts;
}

async function askContacts(origin: string): Promise<Contacts> {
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
