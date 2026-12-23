import type { CardFound, DeckLine, Reply, Responses } from "./contract";

const MOST_WAIT_SECONDS = 5;
const area = { place: { lat: 36.154, lng: -95.9928 }, miles: 30 };
const nearby = { place: `${area.place.lat},${area.place.lng}`, miles: String(area.miles) };

const cents = (amount: string) => BigInt(amount.replace(".", ""));
const dollars = (amount: bigint) => `${amount / 100n}.${String(amount % 100n).padStart(2, "0")}`;

function lostConnection(error: unknown) {
  const cause = error instanceof Error ? error.cause : undefined;
  if (!(cause instanceof Error) || !("code" in cause)) return false;
  return cause.code === "UND_ERR_SOCKET" || cause.code === "ECONNRESET" || cause.code === "EPIPE";
}

async function request<Route extends keyof Responses>(
  step: string,
  url: string,
  paste?: string,
): Promise<Reply<Route>> {
  const send = async () => {
    const response = await fetch(url, {
      redirect: "error",
      ...(paste !== undefined && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: paste,
      }),
    });
    const failed = new Error(`${step} failed (${response.status})`);
    let body;
    try {
      body = await response.json();
    } catch (error) {
      throw error instanceof SyntaxError ? failed : error;
    }
    if (typeof body?.ok !== "boolean") throw failed;
    return body;
  };
  let first;
  try {
    first = await send();
  } catch (error) {
    if (paste === undefined && lostConnection(error)) return send();
    throw error;
  }
  const reply: Reply<keyof Responses> = first;
  if (reply.ok || !("retryAfterSeconds" in reply)) return first;
  if (paste !== undefined && reply.refusal !== "busy") return first;
  const { retryAfterSeconds: seconds } = reply;
  if (seconds === undefined || seconds > MOST_WAIT_SECONDS) return first;
  await new Promise((resolve) => setTimeout(resolve, seconds * 1_000));
  return send();
}

function pictures({ printing, faces }: CardFound, replyUrl: string) {
  const shown = faces.length ? faces.map((face) => face.image) : [printing.images[0] ?? null];
  return shown.map((image) => image && new URL(image.urls.grid, replyUrl).href);
}

export async function cardTrip(site: string, shop: string, marker: string, filters = "") {
  // Bun can resend a GET when a reused connection closes before the reply. The shop link
  // may already have counted the first one.
  if ("Bun" in globalThis) {
    throw new Error("Use Node 26 instead of Bun, which can count the shop visit twice.");
  }
  const { origin, hostname, protocol } = new URL(site);
  if (protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("Use a local copy. The client requests a counted visit.");
  }
  const endpoint = (path: string, params: Record<string, string>) =>
    `${origin}/api/${path}?${new URLSearchParams(params)}`;
  // Other sites run on loopback too, and one started from the copy's build folder serves the
  // copy's build. Only a site that reads the copy's database can show the random marker the
  // caller just saved there as a shop's phone. Never send the marker to the site.
  const wrongSite =
    "Use the verification copy. This site does not show the marker you saved in it.";
  if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(marker)) throw new Error(wrongSite);
  const listed = await request<"GET /api/shops">("Shop list", endpoint("shops", {}));
  if (!listed.ok) return { step: "shops", ...listed };
  if (!listed.shops.some((s) => s.phone === marker)) throw new Error(wrongSite);

  const names = await request<"GET /api/suggest">(
    "Suggestion",
    endpoint("suggest", { q: "lightnig bolt" }),
  );
  if (!names.ok) return { step: "suggest", ...names };
  const choice = names.mode === "name" && names.names.find((n) => n.name === "Lightning Bolt");
  if (!choice) return { step: "suggest", names };

  const { name, cardKey } = choice;
  const card = async (path: string, params: Record<string, string>, id?: string) => {
    const url = endpoint(path, { ...nearby, ...params });
    const page = await request<"GET /api/cards/{cardKey}">("Card", url);
    if (page.ok && (page.card.cardKey !== cardKey || (id && page.printing.scryfallId !== id))) {
      throw new Error("The selected printing does not belong to this card");
    }
    return { page, url };
  };

  const path = `cards/${cardKey}`;
  const { page: opened, url: openedUrl } = await card(path, {});
  if (!opened.ok) return { step: "open", ...opened };

  const q = `name:/^${name}$/ ${filters}`.trim();
  const results = await request<"GET /api/search">("Search", endpoint("search", { ...nearby, q }));
  if (!results.ok) return { step: "search", ...results };
  const result = results.cards.find((r) => r.cardKey === cardKey);
  const shown = result?.printing.scryfallId;
  const { page: pictured } = await card(path, shown ? { printing: shown } : {}, shown);
  // The pictured printing can leave between the search and this request.
  // The refusal lists the card's shown printings, starting with the default.
  const next =
    !pictured.ok && pictured.refusal === "printing-unavailable"
      ? pictured.printings[0]?.scryfallId
      : undefined;
  const page = next ? (await card(path, { printing: next }, next)).page : pictured;
  if (!page.ok) return { step: "picture", ...page };
  const picture = page.printing.scryfallId;
  const details = {
    name,
    cardKey,
    opened: opened.printing.scryfallId,
    openedAt: opened.shops.map((s) => s.slug),
    pictures: pictures(opened, openedUrl),
    picture,
    ...(next && { gone: shown }),
    coverage: page.coverage,
    warnings: results.warnings,
  };
  // The original quote may not apply to the replacement.
  if (next) return { ...details, step: "replaced" };
  const other = page.printings.find((p) => p.scryfallId !== picture)?.scryfallId;
  if (other) {
    const { page: switched } = await card(`printings/${other}`, {}, other);
    if (!switched.ok) return { step: "switch", ...switched };
  }

  const quote = result?.shops.find((s) => s.slug === shop);
  const price = quote?.lowestShopPrice;
  if (!price) return { ...details, step: quote ? "unpriced" : "no-match" };

  const { page: priced } = await card(path, { printing: picture, q, shop, price }, picture);
  if (!priced.ok) return { step: "price", ...priced };
  const { offer } = priced;
  if (!offer || offer.shop !== shop || offer.previousPrice !== price) {
    throw new Error("Missing or mismatched shop offer");
  }
  if (offer.status !== "unchanged") return { ...details, step: "price", offer };

  const match = offer.matches[0];
  const { scryfallId, setCode, collectorNumber } = match;
  const { page: selected } = await card(`printings/${scryfallId}`, {}, scryfallId);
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
  const deck = await request<"POST /api/deck">(
    "Deck",
    `${origin}/api/deck`,
    JSON.stringify({ list, mode: "exact", area }),
  );
  if (!deck.ok) return { step: "deck", ...deck };
  const cover = deck.shops.find((s) => s.shop.slug === shop);
  const lines = cover?.needs[0]?.lines;
  const matchesOffer = (line: DeckLine) =>
    line.scryfallId === scryfallId &&
    line.shopPrice === price &&
    offer.matches.some(
      (copy) =>
        copy.scryfallId === scryfallId &&
        copy.finish === line.finish &&
        copy.condition === line.condition &&
        copy.language === line.language,
    );
  if (
    !cover ||
    !lines ||
    !lines.every(matchesOffer) ||
    lines.reduce((n, line) => n + line.copies, 0) !== 2 ||
    cover.pricedSubtotal !== dollars(2n * cents(price))
  ) {
    return { ...details, step: "deck", offer, cover };
  }

  const go = new URL(match.goPath, origin);
  if (
    match.goPath !== seller.goPath ||
    go.origin !== origin ||
    go.pathname !== "/api/go" ||
    go.searchParams.get("shop") !== shop ||
    go.searchParams.get("from") !== "card" ||
    go.searchParams.get("printing") !== scryfallId
  ) {
    throw new Error("Missing or mismatched shop link");
  }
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
    pricedSubtotal: cover.pricedSubtotal,
    step: "visit",
    status: visit.status,
    location: visit.headers.get("location"),
  };
}

if (import.meta.main) {
  const [, , site, shop, marker] = process.argv;
  if (!site || !shop || !marker) {
    throw new Error(
      "Pass the verification copy's URL, a shop slug and the marker you saved in the copy",
    );
  }
  console.log(JSON.stringify(await cardTrip(site, shop, marker), null, 2));
}
