import type { CardResponse, OfferMatch, ShopOffer } from "../../src/lib/cards";
import type { SuggestResponse } from "../../src/lib/search/suggest-types";

type Search = { warnings: ShopOffer["warnings"] } & (
  | { ok: false; refusal: string; message: string }
  | {
      ok: true;
      cards: {
        cardKey: string;
        printing: { scryfallId: string };
        shops: { slug: string; lowestShopPrice: string | null }[];
      }[];
    }
);

type DeckLine = Pick<OfferMatch, "scryfallId" | "finish" | "condition"> & {
  lang: string;
  copies: number;
  shopPriceCents: number | null;
};

type Deck = {
  shops: {
    shop: { slug: string };
    pricedSubtotalCents: string;
    needs: { lines: DeckLine[] }[];
  }[];
};

const area = { place: { lat: 36.154, lng: -95.9928 }, miles: 30 };
const nearby = { place: `${area.place.lat},${area.place.lng}`, miles: String(area.miles) };

export async function cardTrip(site: string, shop: string, filters = "") {
  const { origin, hostname, protocol } = new URL(site);
  if (protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("Use a local copy. The client requests a counted visit.");
  }

  const get = (path: string, params: Record<string, string>) =>
    fetch(`${origin}/api/${path}?${new URLSearchParams(params)}`, { redirect: "error" });
  const suggestion = await get("suggest", { q: "lightnig bolt" });
  if (!suggestion.ok) throw new Error(`Suggestion failed (${suggestion.status})`);
  const names: SuggestResponse = await suggestion.json();
  const choice = names.mode === "name" && names.names.find((n) => n.name === "Lightning Bolt");
  if (!choice) return { step: "suggest", names };

  const { name, cardKey } = choice;
  const q = `name:/^${name}$/ ${filters}`.trim();
  const search = await get("search", { ...nearby, q });
  if (search.status === 503) {
    const body: Search | { error: string } = await search.json();
    if ("ok" in body && !body.ok && body.refusal === "busy") {
      return { step: "search", ...body, retryAfter: search.headers.get("Retry-After") };
    }
  }
  if (!search.ok) throw new Error(`Search failed (${search.status})`);
  const results: Search = await search.json();
  if (!results.ok) return { step: "search", ...results };
  const result = results.cards.find((r) => r.cardKey === cardKey);
  const shown = result?.printing.scryfallId;
  const card = async (path: string, params: Record<string, string>, id?: string) => {
    const page: CardResponse = await (await get(path, { ...nearby, ...params })).json();
    if (page.ok && (page.card.cardKey !== cardKey || (id && page.printing.scryfallId !== id))) {
      throw new Error("The selected printing does not belong to this card");
    }
    return page;
  };

  const path = `cards/${cardKey}`;
  const page = await card(path, shown ? { printing: shown } : {}, shown);
  if (!page.ok) return { step: "picture", ...page };
  const picture = page.printing.scryfallId;
  const details = { name, cardKey, picture, coverage: page.coverage, warnings: results.warnings };
  const other = page.printings.find((p) => p.scryfallId !== picture)?.scryfallId;
  if (other) {
    const switched = await card(`printings/${other}`, {}, other);
    if (!switched.ok) return { step: "switch", ...switched };
  }

  const quote = result?.shops.find((s) => s.slug === shop);
  const price = quote?.lowestShopPrice;
  if (!price) return { ...details, step: quote ? "unpriced" : "no-match" };

  const priced = await card(path, { printing: picture, q, shop, price }, picture);
  if (!priced.ok) return { step: "price", ...priced };
  const { offer } = priced;
  if (!offer || offer.shop !== shop || offer.previousPrice !== price) {
    throw new Error("Missing or mismatched shop offer");
  }
  if (offer.status !== "unchanged") return { ...details, step: "price", offer };

  const match = offer.matches[0];
  const { scryfallId, setCode, collectorNumber } = match;
  const selected = await card(`printings/${scryfallId}`, {}, scryfallId);
  if (!selected.ok) return { step: "match", ...selected };
  const seller = selected.shops.find((s) => s.slug === shop);
  if (
    match.shopPrice !== price ||
    offer.currentPrice !== price ||
    !seller?.lines.some(
      (line) =>
        line.finish === match.finish &&
        line.condition === match.condition &&
        line.language === match.language &&
        line.shopPrice === price,
    )
  ) {
    return { ...details, step: "refresh" };
  }

  const list = `2 ${name} (${setCode.toUpperCase()}) ${collectorNumber}`;
  const response = await fetch(`${origin}/api/deck`, {
    method: "POST",
    redirect: "error",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ list, mode: "exact", area }),
  });
  if (!response.ok) {
    const { refusal, message } = await response.json();
    return { step: "deck", refusal, message, retryAfter: response.headers.get("Retry-After") };
  }
  const deck: Deck = await response.json();
  const cover = deck.shops.find((s) => s.shop.slug === shop);
  const lines = cover?.needs[0]?.lines;
  const cents = BigInt(price.replace(".", ""));
  const matchesOffer = (line: DeckLine) =>
    line.scryfallId === scryfallId &&
    line.shopPriceCents === Number(cents) &&
    offer.matches.some(
      (copy) =>
        copy.scryfallId === scryfallId &&
        copy.finish === line.finish &&
        copy.condition === line.condition &&
        copy.language === line.lang,
    );
  if (
    !cover ||
    !lines ||
    !lines.every(matchesOffer) ||
    lines.reduce((n, line) => n + line.copies, 0) !== 2 ||
    cover.pricedSubtotalCents !== String(2n * cents)
  ) {
    return { ...details, step: "deck", offer, cover };
  }

  const go = new URL(offer.goPath, origin);
  if (
    offer.goPath !== seller.goPath ||
    go.origin !== origin ||
    go.pathname !== "/api/go" ||
    go.searchParams.get("shop") !== shop
  ) {
    throw new Error("Missing or mismatched shop link");
  }
  go.searchParams.set("from", "card");
  go.searchParams.set("printing", scryfallId);
  const visit = await fetch(go, {
    redirect: "manual",
    headers: { "User-Agent": "LocalCardboardExample/1" },
  });
  if (visit.status === 404) return { ...details, step: "refresh" };
  if (visit.status !== 302 || !visit.headers.has("location")) {
    throw new Error(`Shop redirect failed (${visit.status})`);
  }
  return {
    ...details,
    other,
    offer,
    shopName: seller.name,
    openNow: seller.openNow,
    pricedSubtotalCents: cover.pricedSubtotalCents,
    step: "visit",
    status: visit.status,
    location: visit.headers.get("location"),
  };
}

if (import.meta.main) {
  const [, , site, shop] = process.argv;
  if (!site || !shop) throw new Error("Pass the local site URL and a shop slug");
  console.log(JSON.stringify(await cardTrip(site, shop), null, 2));
}
