import { z } from "zod";

const named = <T extends z.ZodType>(schema: T, id: string, description?: string): T =>
  schema.meta(description ? { id, description } : { id });

const money = named(
  z.string().regex(/^(?:0|[1-9]\d*)\.\d{2}$/),
  "Money",
  'US dollars as decimal text with two decimals, such as "0.98". Equal text is an equal amount. For arithmetic, BigInt(text.replace(".", "")) gives whole cents.',
);
const scryfallId = named(z.guid(), "ScryfallId", "A Scryfall UUID in lower case.");
const calendarDate = named(z.iso.date(), "CalendarDate", "A calendar date as YYYY-MM-DD.");
const timestamp = named(z.iso.datetime(), "Timestamp", "A moment in UTC as ISO 8601 text.");
const urlReference = named(
  z.string().min(1),
  "UrlReference",
  "An absolute URL or a path. Resolve it against the URL of the reply that carried it: new URL(reference, replyUrl).",
);
const goPath = named(
  z.string().regex(/^\/api\/go\?shop=[a-z0-9-]+/),
  "GoPath",
  "A complete shop link, as a path on the API's origin. Resolve it against the URL of the reply that carried it, new URL(goPath, replyUrl), and use the result unchanged as a link's href. An eligible click on it is counted.",
);
const count = z.int().min(0);

const finish = named(z.enum(["nonfoil", "foil", "etched"]), "Finish");
const condition = named(
  z.enum(["near_mint", "lightly_played", "moderately_played", "heavily_played", "damaged"]),
  "Condition",
);
const language = z.string().describe("A Scryfall language code, such as en or ja.");
const openNow = named(z.enum(["open", "closed", "unknown"]), "OpenNow");
const madeUp = z
  .literal(true)
  .optional()
  .describe("Present only on made-up development stock. Never present on a shop's real stock.");

const cardImage = named(
  z.strictObject({
    face: count.describe("Zero-based index of the first face this picture shows."),
    name: z.string(),
    urls: z.strictObject({ thumb: urlReference, grid: urlReference, display: urlReference }),
  }),
  "CardImage",
  "One distinct WebP picture of a printing, in three sizes. Show it unaltered with the artist and copyright visible.",
);

const characteristics = {
  manaCost: z.string().nullable(),
  manaValue: z.number().nullable(),
  colors: z.array(z.string()).nullable(),
  power: z.string().nullable(),
  toughness: z.string().nullable(),
  loyalty: z.string().nullable(),
  defense: z.string().nullable(),
  oracleText: z.string().nullable(),
};

const artwork = {
  illustrationId: scryfallId.nullable(),
  artist: z.string().nullable(),
  flavorName: z.string().nullable(),
  printedName: z.string().nullable(),
  printedText: z.string().nullable(),
  flavorText: z.string().nullable(),
};

const printingRef = {
  scryfallId,
  setCode: z.string(),
  collectorNumber: z.string(),
};

const copyKind = { finish, condition, language };

const shopLine = named(
  z.strictObject({
    ...copyKind,
    inStock: z.literal(true),
    quantity: count.nullable().describe("Null when the shop reported stock without a count."),
    shopPrice: money.nullable().describe("Shop price per copy. Null when the price is unknown."),
    lastUpdated: timestamp,
    madeUp,
  }),
  "StockLine",
  "One listing, identified by shop, printing, finish, condition and language. A listing can include several copies.",
);

const offerMatch = named(
  z.strictObject({ ...shopLine.shape, ...printingRef, shopPrice: money, goPath }),
  "OfferMatch",
  "A matching listing at the current lowest shop price. Its goPath names this printing.",
);

const searchWarning = named(
  z.strictObject({
    text: z.string(),
    kind: z.enum([
      "no-data",
      "unknown",
      "invalid",
      "replaced",
      "skipped",
      "no-such-shop",
      "outside-area",
    ]),
    reason: z.string(),
    span: z.strictObject({ start: count, end: count }),
  }),
  "SearchWarning",
);

const quote = {
  shop: z.string(),
  previousPrice: money,
  warnings: z.array(searchWarning),
};
const shopOffer = named(
  z.discriminatedUnion("status", [
    z.strictObject({
      ...quote,
      status: z.enum(["unchanged", "changed"]),
      currentPrice: money,
      matches: z.tuple([offerMatch], offerMatch),
    }),
    z.strictObject({
      ...quote,
      status: z.literal("unavailable"),
      currentPrice: z.null(),
      matches: z.tuple([]),
    }),
  ]),
  "ShopOffer",
  "The result of a price check. Compare the original quote (previousPrice) with currentPrice. If no priced listing matches, the offer is unavailable.",
);

const printingSummary = named(
  z.strictObject({
    ...printingRef,
    releasedAt: calendarDate,
    language,
    thumbnail: urlReference.nullable(),
    shopCount: count.describe("Counted shops reporting this printing in stock."),
  }),
  "PrintingSummary",
);

const stockCoverage = named(
  z.strictObject({
    status: z.enum(["no-shops", "unknown", "partial", "all-reported"]),
    countedShops: count,
    shopsWithArrivals: count,
  }),
  "StockCoverage",
  "How many counted shops have ever reported stock. Empty and old reports count.",
);

const printingPage = {
  coverage: stockCoverage,
  printings: z
    .array(printingSummary)
    .describe(
      "Printings in stock at counted shops come first. The first entry on the first page is the default printing.",
    ),
  nextCursor: scryfallId.nullable(),
};

const foundShop = {
  slug: z.string(),
  name: z.string(),
  distanceMiles: z.number().optional().describe("Present only when the request gave an area."),
};

const printingShop = named(
  z.strictObject({
    ...foundShop,
    openNow,
    goPath,
    lines: z.array(shopLine),
  }),
  "PrintingShop",
);

const marketPrice = z.strictObject({ price: money, priceDate: calendarDate });

const cardFound = named(
  z.strictObject({
    ok: z.literal(true),
    card: z.strictObject({
      cardKey: scryfallId,
      oracleId: scryfallId.nullable(),
      name: z.string(),
      typeLine: z.string(),
      keywords: z.array(z.string()),
      colorIdentity: z.array(z.string()),
      ...characteristics,
    }),
    printing: z.strictObject({
      ...printingRef,
      releasedAt: calendarDate,
      language,
      setId: scryfallId.nullable(),
      setName: z.string().nullable(),
      setType: z.string().nullable(),
      rarity: z.string(),
      layout: z.string(),
      legalities: z.record(z.string(), z.string()),
      finishes: z.array(z.string()),
      marketPrices: z
        .partialRecord(finish, marketPrice)
        .describe("TCGplayer market prices via MTGJSON, by finish. Never a shop's price."),
      frame: z.string(),
      promoTypes: z.array(z.string()),
      frameEffects: z.array(z.string()),
      borderColor: z.string(),
      fullArt: z.boolean().nullable(),
      textless: z.boolean().nullable(),
      variation: z.boolean().nullable(),
      ...artwork,
      images: z.array(cardImage).describe("Each distinct picture once."),
    }),
    faces: z.array(
      z.strictObject({
        name: z.string(),
        oracleId: scryfallId.nullable(),
        layout: z.string().nullable(),
        typeLine: z.string().nullable(),
        ...characteristics,
        ...artwork,
        image: cardImage
          .nullable()
          .describe(
            "This face's picture, also listed in printing.images. Faces that share a picture carry equal entries. Null when the face has none.",
          ),
      }),
    ),
    shops: z.array(printingShop),
    ...printingPage,
    offer: shopOffer.optional(),
  }),
  "CardFound",
);

const refused = <
  const Codes extends [string, ...string[]],
  Extra extends z.ZodRawShape = Record<never, never>,
>(
  codes: Codes,
  extra: Extra = {} as Extra,
) =>
  z.strictObject({
    ok: z.literal(false),
    refusal: z.enum(codes),
    message: z.string().describe("One plain sentence a player can read."),
    ...extra,
  });

const searchRefused = named(
  refused(
    ["too-long", "nul-character", "empty", "all-ignored", "option-in-brackets", "unpaired-bracket"],
    { warnings: z.array(searchWarning) },
  ),
  "SearchRefused",
  "The search text can't run as typed. The same text always gets the same refusal. Show the message and warnings and let the player edit.",
);

const searchTooSlow = named(
  refused(["too-slow"], { warnings: z.array(searchWarning) }),
  "SearchTooSlow",
  "The search used up its time. Show the message and let the player narrow the search. Never resend it by yourself.",
);

const badRequest = named(
  refused(["bad-request"]),
  "BadRequest",
  "The client sent a parameter or body the API can't read. Fix the request. Never resend it unchanged.",
);
const invalidCursor = named(
  refused(["invalid-cursor"]),
  "InvalidCursor",
  "The cursor no longer points into this card's printings. Start again without a cursor.",
);
const notFound = named(
  refused(["not-found"]),
  "NotFound",
  "Nothing shown has this ID any more. Refresh the list the ID came from.",
);
const retryAfterSeconds = z
  .int()
  .min(1)
  .describe(
    "Wait at least this many seconds before sending the same request again. Equals the Retry-After header. Follow the resend rule for the route.",
  );
const busy = named(
  refused(["busy"], { retryAfterSeconds }),
  "Busy",
  "The server's line was full. Nothing is wrong with the request.",
);
const timedOut = named(
  refused(["timed-out"], { retryAfterSeconds: retryAfterSeconds.optional() }),
  "TimedOut",
  "The server ran out of time. Nothing is wrong with the request.",
);
const unavailable = named(
  refused(["unavailable"]),
  "Unavailable",
  "The server can't answer now. Let the player try again later.",
);
const NOT_NOW =
  "The server did not finish. Resend by yourself only after a retryAfterSeconds of a few seconds, and only once. Otherwise keep the player's input, show the message and let them try again.";

const printingUnavailable = named(
  refused(["printing-unavailable"], {
    cardKey: scryfallId,
    name: z.string(),
    requestedPrintingId: scryfallId,
    ...printingPage,
  }),
  "PrintingUnavailable",
  "The card is shown but the requested printing is not one of its shown printings. Let the player choose from printings.",
);

const cardReplies = {
  200: named(z.union([cardFound, searchRefused]), "CardAnswer"),
  400: named(z.union([badRequest, invalidCursor]), "CardBadRequest"),
  404: notFound,
  409: printingUnavailable,
  503: named(z.union([busy, timedOut, unavailable]), "CardNotNow", NOT_NOW),
};
// The printing route takes no shop price and finds its card through the printing, so it
// never refuses a search and never names a card whose printing is gone.
const printingReplies = {
  200: cardFound,
  400: cardReplies[400],
  404: notFound,
  503: cardReplies[503],
};

const suggestion = named(
  z.strictObject({
    name: z.string(),
    face: z.string(),
    cardKey: scryfallId,
    tier: z.enum(["exact", "prefix", "word", "infix", "fuzzy"]),
  }),
  "Suggestion",
);

const suggested = named(
  z.discriminatedUnion("mode", [
    z.strictObject({ ok: z.literal(true), mode: z.literal("syntax"), query: z.string() }),
    z.strictObject({
      ok: z.literal(true),
      mode: z.literal("name"),
      query: z.string(),
      names: z.array(suggestion),
      confident: z.boolean(),
    }),
  ]),
  "Suggested",
);

const searchShop = named(
  z.strictObject({
    ...foundShop,
    lowestShopPrice: money
      .nullable()
      .describe(
        "The shop's quote for this result, or null if no matching copy has a known price. The lowest shop price can be for a different printing than the pictured printing.",
      ),
    goPath,
  }),
  "SearchShop",
);

const searchCard = named(
  z.strictObject({
    cardKey: scryfallId,
    oracleId: scryfallId.nullable(),
    name: z.string(),
    printing: z
      .strictObject({
        ...printingRef,
        releasedAt: calendarDate,
        images: z
          .array(cardImage)
          .describe("Each distinct picture once, in face order. Empty when none is available."),
      })
      .describe("The pictured printing. Open it with /api/printings/{scryfallId}."),
    inStock: z.boolean(),
    shops: z.array(searchShop),
  }),
  "SearchCard",
);

const searchFound = named(
  z.strictObject({
    ok: z.literal(true),
    cards: z.array(searchCard),
    coverage: stockCoverage,
    total: count,
    leftOut: count.describe(
      "Matches excluded from total because no matching copies were reported. Check stock coverage before describing them. Zero with include:unstocked.",
    ),
    page: z.int().min(1),
    pageSize: z.int().min(1),
    lastPage: z.int().min(1).describe("When page is greater, offer this page instead."),
    warnings: z.array(searchWarning),
    didYouMean: z.strictObject({ name: z.string(), search: z.string() }).optional(),
  }),
  "SearchFound",
);

const weeklyEvent = {
  day: z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]),
  startsAt: z.string(),
  format: z.string(),
  name: z.string().optional(),
  fee: money.optional(),
  note: z.string().optional(),
};
const openingSpans = z.array(z.tuple([z.string(), z.string()]));

const listedShop = named(
  z.strictObject({
    ...foundShop,
    street: z.string(),
    city: z.string(),
    state: z.string(),
    postalCode: z.string(),
    phone: z.string().nullable(),
    website: z.string(),
    location: z.strictObject({ lat: z.number(), lng: z.number() }),
    scheduleCheckedOn: calendarDate.nullable(),
    timeZone: z.string(),
    hours: z
      .strictObject({
        mon: openingSpans,
        tue: openingSpans,
        wed: openingSpans,
        thu: openingSpans,
        fri: openingSpans,
        sat: openingSpans,
        sun: openingSpans,
      })
      .nullable(),
    weeklyEvents: z.array(z.strictObject(weeklyEvent)),
    eventsThisWeek: z.array(z.strictObject({ date: calendarDate, ...weeklyEvent })),
    openNow,
    noStockYet: z.boolean(),
    madeUpStock: z
      .literal(true)
      .optional()
      .describe("Present only when this shop holds made-up development listings."),
    goPath,
  }),
  "ListedShop",
);

const deckEntry = named(
  z.strictObject({
    section: z.string(),
    quantity: z.int().min(1),
    name: z.string(),
    scryfallId: scryfallId.optional(),
    setCode: z.string().optional(),
    collectorNumber: z.string().optional(),
    language: z.string().optional(),
    finish: finish.optional(),
    isAlter: z.boolean().optional(),
    isProxy: z.boolean().optional(),
  }),
  "DeckEntry",
);

const namedCard = { cardKey: scryfallId, name: z.string() };
const writtenCard = named(
  z.discriminatedUnion("found", [
    z.strictObject({
      found: z.literal("card"),
      by: z.enum(["id", "digital-id", "set-and-number", "name", "flavor-name", "rebalanced-name"]),
      ...namedCard,
      printing: z.strictObject(printingRef).nullable(),
    }),
    z.strictObject({ found: z.literal("several"), cards: z.array(z.strictObject(namedCard)) }),
    z.strictObject({ found: z.enum(["not-shown", "digital-only", "none"]) }),
  ]),
  "WrittenCard",
);

const deckLine = named(
  z.strictObject({
    ...printingRef,
    ...copyKind,
    copies: z
      .int()
      .min(1)
      .describe("Number of copies from this listing counted toward deck coverage."),
    shopPrice: money.nullable(),
    lastUpdated: timestamp,
    madeUp,
    goPath,
  }),
  "DeckLine",
  "A listing that supplies copies for this deck. Its goPath names this printing.",
);

const checkedEntry = z.strictObject({ entry: deckEntry, card: writtenCard });
const deckChecked = named(
  z.strictObject({
    ok: z.literal(true),
    entries: z.array(checkedEntry),
    basicLandsLeftOut: z
      .array(checkedEntry)
      .describe(
        "Entries for Plains, Island, Swamp, Mountain and Forest, which no shop is compared on. Tell the player. Snow-covered basics and Wastes are in entries.",
      ),
    notCounted: z.array(deckEntry),
    leftOut: z.array(
      z.strictObject({
        kind: z.enum(["unknown-board", "unparsed-line"]),
        label: z.string(),
        detail: z.string(),
      }),
    ),
    exactShortfall: count,
    shops: z.array(
      z.strictObject({
        shop: z.strictObject({ ...foundShop, noStockYet: z.boolean() }),
        covered: count.describe("Deck coverage in copies at this shop, including unpriced copies."),
        mayHaveMore: z.boolean(),
        pricedSubtotal: money.describe(
          "The sum of copies times shopPrice across priced listings used for this deck.",
        ),
        unpricedCopies: count,
        goPath,
        needs: z.array(
          z.strictObject({
            entry: count.describe("Index into entries."),
            covered: count,
            mayHaveMore: z.boolean(),
            hasExactPrinting: z.boolean(),
            lines: z.array(deckLine),
          }),
        ),
      }),
    ),
    shopsLeftOut: count,
  }),
  "DeckChecked",
);

const deckRefused = named(
  refused(["unreadable-list", "unreadable-link"]),
  "DeckRefused",
  "The pasted list or deck link can't be used as written. Show the message and let the player edit.",
);

export const deckRequest = named(
  z.strictObject({
    list: z.string().optional(),
    link: z.string().optional(),
    mode: z.enum(["any", "exact"]).optional(),
    include: z.array(z.enum(["maybe", "tokens", "planes", "schemes"])).optional(),
    area: z
      .strictObject({
        place: z.strictObject({ lat: z.number(), lng: z.number() }),
        miles: z.number(),
      })
      .optional(),
  }),
  "DeckRequest",
  "The JSON body of POST /api/deck. Send exactly one of list and link. Both or neither is a bad-request.",
);

const upstream = ["mismatch", "shape", "upstream-too-large", "aborted", "trouble"] as const;

const tooLarge = named(refused(["too-large"]), "TooLarge");
export const placesRequest = named(
  z.strictObject({ q: z.string() }),
  "PlacesRequest",
  "The JSON body of POST /api/places.",
);

const place = named(
  z.strictObject({
    name: z.string().min(1),
    state: z
      .string()
      .length(2)
      .nullable()
      .describe("Two-letter code for a city, null for a ZIP area."),
    kind: z.enum(["city", "zip"]),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  "Place",
);

export const RESPONSES = {
  "GET /api/suggest": {
    200: suggested,
    503: unavailable,
  },
  "GET /api/search": {
    200: named(z.union([searchFound, searchRefused, searchTooSlow]), "SearchAnswer"),
    400: badRequest,
    503: named(z.union([busy, unavailable]), "SearchNotNow", NOT_NOW),
  },
  "GET /api/cards/{cardKey}": cardReplies,
  "GET /api/printings/{printingId}": printingReplies,
  "GET /api/shops": {
    200: named(z.strictObject({ ok: z.literal(true), shops: z.array(listedShop) }), "ShopsListed"),
    400: badRequest,
    503: named(z.union([timedOut, unavailable]), "ShopsNotNow", NOT_NOW),
  },
  "POST /api/places": {
    200: named(
      z.union([
        z.strictObject({ ok: z.literal(true), places: z.array(place).max(8) }),
        refused(["unreadable-place"]),
      ]),
      "PlacesAnswer",
    ),
    400: badRequest,
    413: tooLarge,
  },
  "GET /api/go": {
    404: notFound,
    503: named(
      z.union([timedOut, unavailable]),
      "GoNotNow",
      "The shop link didn't open. Never resend it by yourself. Show the message and let the player try the link again.",
    ),
  },
  "POST /api/deck": {
    200: named(z.union([deckChecked, deckRefused]), "DeckAnswer"),
    400: badRequest,
    404: named(
      refused(["not-found-or-private", "private"]),
      "DeckNotFound",
      "Moxfield has no public or unlisted deck at this link.",
    ),
    413: tooLarge,
    502: named(
      refused([...upstream]),
      "UpstreamFailed",
      "Moxfield's answer couldn't be used. Offer a pasted list instead.",
    ),
    503: named(
      z.union([
        busy,
        timedOut,
        refused(["paused"], { retryAfterSeconds: retryAfterSeconds.optional() }),
        refused(["upstream-busy", "unconfigured", "unavailable"]),
      ]),
      "DeckNotNow",
      "Only the player can retry a deck link, even after a busy reply. You may resend a pasted list once, only if a busy reply asks for a short wait. Wait at least retryAfterSeconds first. Otherwise keep the player's input and show the message. If a reply is lost, require a new player submission for both links and lists.",
    ),
  },
} as const;

type Shape<Schema> = Schema extends z.ZodType ? z.infer<Schema> : never;
type Replies = typeof RESPONSES;
type Reply<Route extends keyof Replies> = Shape<Replies[Route][keyof Replies[Route]]>;

export type CardResponse = Reply<"GET /api/cards/{cardKey}">;
export type SearchResponse = Reply<"GET /api/search">;
export type SuggestResponse = z.infer<typeof suggested>;
export type Place = z.infer<typeof place>;
export type PlacesResponse = Reply<"POST /api/places">;
export type ShopsResponse = Reply<"GET /api/shops">;
export type DeckResponse = Reply<"POST /api/deck">;
export type GoRefusal = Reply<"GET /api/go">;
export type Money = z.infer<typeof money>;
export type CardImage = z.infer<typeof cardImage>;
export type OfferMatch = z.infer<typeof offerMatch>;
export type ShopOffer = z.infer<typeof shopOffer>;
export type PrintingShop = z.infer<typeof printingShop>;
export type PrintingSummary = z.infer<typeof printingSummary>;
export type StockCoverage = z.infer<typeof stockCoverage>;
export type ListedShop = z.infer<typeof listedShop>;
export type DeckChecked = z.infer<typeof deckChecked>;
export type DeckRequest = z.infer<typeof deckRequest>;

export type Refusal = Extract<
  CardResponse | SearchResponse | PlacesResponse | ShopsResponse | DeckResponse | GoRefusal,
  { ok: false }
>;
