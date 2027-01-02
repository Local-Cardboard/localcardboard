import { z } from "zod";

const named = <T extends z.ZodType>(schema: T, id: string, description?: string): T =>
  schema.meta(description ? { id, description } : { id });

const money = named(
  z.string().regex(/^(?:0|[1-9]\d*)\.\d{2}$/),
  "Money",
  'US dollars as text with two decimals, such as "0.98". Equal text means an equal amount. To do math, convert to whole cents with BigInt(text.replace(".", "")).',
);
const scryfallId = named(z.guid(), "ScryfallId", "A Scryfall ID: a lowercase UUID.");
const calendarDate = named(z.iso.date(), "CalendarDate", "A calendar date as YYYY-MM-DD.");
const timestamp = named(z.iso.datetime(), "Timestamp", "A UTC time in ISO 8601 format.");
const urlReference = named(
  z.string().min(1),
  "UrlReference",
  "An absolute URL or a path. Resolve it against the URL of the response that contained it: new URL(reference, response.url).",
);
const goPath = named(
  z.string().regex(/^\/api\/go\?shop=[a-z0-9-]+/),
  "GoPath",
  "A ready-made shop link, as a path on the API server. Resolve it with new URL(goPath, response.url) and use the result, unchanged, as a link's href. Clicks on it are counted.",
);
const count = z.int().min(0);

const finish = named(
  z.enum(["nonfoil", "foil", "etched"]),
  "Finish",
  "The surface treatment of a copy. Special foils such as surge and textured count as foil.",
);
const condition = named(
  z.enum(["near_mint", "lightly_played", "moderately_played", "heavily_played", "damaged"]),
  "Condition",
  "How worn a copy is.",
);
const language = z.string().describe("A Scryfall language code, such as en or ja.");
const openNow = named(
  z.enum(["open", "closed", "unknown"]),
  "OpenNow",
  "Whether the shop was open when the request was made, in the shop's local time. unknown means we don't have its hours.",
);
const madeUp = z
  .literal(true)
  .optional()
  .describe(
    "Present and true only on made-up test stock. If it's absent, that does not prove the stock is real.",
  );

const cardImage = named(
  z.strictObject({
    face: count.describe("Index of the first face this picture shows, starting at 0."),
    name: z.string().describe("Name of the card or face this picture shows."),
    urls: z
      .strictObject({ thumb: urlReference, grid: urlReference, display: urlReference })
      .describe("The picture in three sizes: thumb is smallest and display is largest."),
  }),
  "CardImage",
  "One WebP picture of a printing. Show it unaltered, with the artist and copyright visible.",
);

const characteristics = {
  manaCost: z.string().nullable().describe("Mana cost in symbols, such as {1}{R}."),
  manaValue: z.number().nullable(),
  colors: z.array(z.string()).nullable().describe("Color letters: W, U, B, R and G."),
  power: z.string().nullable().describe("Text, because some cards use values such as *."),
  toughness: z.string().nullable(),
  loyalty: z.string().nullable(),
  defense: z.string().nullable(),
  oracleText: z.string().nullable().describe("The card's current official rules text."),
};

const artwork = {
  illustrationId: scryfallId.nullable().describe("Scryfall's ID for the artwork."),
  artist: z.string().nullable(),
  flavorName: z
    .string()
    .nullable()
    .describe("An alternate name printed on some special versions of a card."),
  printedName: z
    .string()
    .nullable()
    .describe("The name as printed on the card, when Scryfall records it."),
  printedText: z
    .string()
    .nullable()
    .describe("The rules text as printed on the card, when Scryfall records it."),
  flavorText: z.string().nullable(),
};

const printingRef = {
  scryfallId,
  setCode: z.string().describe("Scryfall's set code in lower case, such as m11."),
  collectorNumber: z.string().describe("Number within the set. It can contain letters or symbols."),
};

const copyKind = { finish, condition, language };

const shopLine = named(
  z.strictObject({
    ...copyKind,
    inStock: z.literal(true),
    quantity: count
      .nullable()
      .describe("Number of copies. Null means at least one, but the shop did not say how many."),
    shopPrice: money
      .nullable()
      .describe("The shop's price for one copy. Null means unknown, not free."),
    lastUpdated: timestamp.describe("When the shop's stock report with this listing arrived."),
    madeUp,
  }),
  "StockLine",
  "One shop's stock of one printing in one finish, condition and language. It can cover several copies.",
);

const offerMatch = named(
  z.strictObject({ ...shopLine.shape, ...printingRef, shopPrice: money, goPath }),
  "OfferMatch",
  "A listing that matches the price check at the current lowest price. Its goPath links to this printing.",
);

const searchWarning = named(
  z.strictObject({
    text: z.string().describe("The part of the search this warning is about."),
    kind: z.enum([
      "no-data",
      "unknown",
      "invalid",
      "replaced",
      "skipped",
      "no-such-shop",
      "outside-area",
    ]),
    reason: z.string().describe("A short explanation a player can read."),
    span: z
      .strictObject({ start: count, end: count })
      .describe(
        "Where text starts and ends in the search, counted like a JavaScript string index.",
      ),
  }),
  "SearchWarning",
  "A note about one part of a search. Show it to the player.",
);

const quote = {
  shop: z.string().describe("Slug of the shop that was checked."),
  previousPrice: money.describe("The price the request sent."),
  warnings: z.array(searchWarning),
};
const shopOffer = named(
  z.discriminatedUnion("status", [
    z.strictObject({
      ...quote,
      status: z.enum(["unchanged", "changed"]),
      currentPrice: money.describe("The shop's lowest matching price now."),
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
  "The result of a price check. unchanged or changed compares previousPrice with currentPrice. unavailable means no priced listing matches anymore.",
);

const setSymbol = urlReference
  .nullable()
  .describe(
    "The set's symbol, one black SVG. Null when the set has no symbol of its own or we have no copy yet. Show the set code instead.",
  );

const printingListing = named(
  z.strictObject({
    shop: z.string().describe("The shop's slug. Get its name and distance from GET /api/shops."),
    ...copyKind,
    shopPrice: shopLine.shape.shopPrice,
    madeUp,
  }),
  "PrintingListing",
  "One shop's listing of a printing, with just enough to filter by. Open the printing for the quantity and date.",
);

const printingSummary = named(
  z.strictObject({
    ...printingRef,
    setName: z.string().nullable(),
    setSymbol,
    releasedAt: calendarDate,
    language,
    thumbnail: urlReference.nullable(),
    shopCount: count.describe("Number of shops in the area that have this printing in stock."),
    listings: z
      .array(printingListing)
      .describe(
        "Every listing behind shopCount, nearest shop first. After a filter, count the different shops left and take their lowest known price.",
      ),
  }),
  "PrintingSummary",
  "A short entry for one printing, used to list the printings of a card.",
);

const stockCoverage = named(
  z.strictObject({
    status: z
      .enum(["no-shops", "unknown", "partial", "all-reported"])
      .describe(
        "no-shops: no shops in the area. unknown: no shop has reported stock. partial: some have. all-reported: all have.",
      ),
    countedShops: count.describe("Number of shops in the area."),
    shopsWithArrivals: count.describe("How many of them have ever sent a stock report."),
  }),
  "StockCoverage",
  "How complete the stock data is for the area. It does not say how recent the data is. Read it before telling a player that nothing is in stock.",
);

const printingPage = {
  coverage: stockCoverage,
  printings: z
    .array(printingSummary)
    .describe(
      "The card's printings, one page at a time. Printings in stock in the area come first. The first entry on the first page is the default printing.",
    ),
  nextCursor: scryfallId
    .nullable()
    .describe("Send as cursor to get the next page. Null on the last page."),
};

const foundShop = {
  slug: z.string().describe("The shop's permanent short ID."),
  name: z.string(),
  distanceMiles: z
    .number()
    .optional()
    .describe("Distance from the search point. Present only when the request gave an area."),
};

const printingShop = named(
  z.strictObject({
    ...foundShop,
    openNow,
    goPath,
    lines: z.array(shopLine).describe("The shop's listings for the selected printing."),
  }),
  "PrintingShop",
  "A shop that has the selected printing in stock.",
);

const ruling = named(
  z.strictObject({
    publishedAt: calendarDate,
    source: z
      .enum(["wotc", "scryfall"])
      .describe("Who wrote it: wotc is Wizards of the Coast, scryfall is a note by Scryfall."),
    text: z.string().describe("Plain text. It can hold mana symbols such as {R}."),
  }),
  "Ruling",
  "An explanation of how a card works in play.",
);

const marketPrice = z.strictObject({ price: money, priceDate: calendarDate });

const cardFound = named(
  z.strictObject({
    ok: z.literal(true),
    card: z.strictObject({
      cardKey: scryfallId.describe(
        "Our ID for the card across all its printings. It is the oracle ID when there is one.",
      ),
      oracleId: scryfallId.nullable(),
      name: z.string(),
      typeLine: z.string(),
      keywords: z.array(z.string()),
      colorIdentity: z.array(z.string()).describe("Color letters, as used by Commander rules."),
      ...characteristics,
    }),
    printing: z.strictObject({
      ...printingRef,
      releasedAt: calendarDate,
      language,
      setId: scryfallId.nullable(),
      setName: z.string().nullable(),
      setSymbol,
      setType: z.string().nullable(),
      rarity: z.string(),
      layout: z.string(),
      legalities: z.record(z.string(), z.string()),
      finishes: z.array(z.string()),
      marketPrices: z
        .partialRecord(finish, marketPrice)
        .describe(
          "TCGplayer market prices from MTGJSON, by finish. For reference only, never a shop's price.",
        ),
      frame: z.string(),
      promoTypes: z.array(z.string()),
      frameEffects: z.array(z.string()),
      borderColor: z.string(),
      fullArt: z.boolean().nullable(),
      textless: z.boolean().nullable(),
      variation: z.boolean().nullable(),
      ...artwork,
      images: z.array(cardImage).describe("Each different picture once, in face order."),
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
            "This face's picture, also listed in printing.images. Faces that share a picture repeat it. Null when there is none.",
          ),
      }),
    ),
    rulings: z
      .array(ruling)
      .describe("The card's rulings, oldest first. Empty when it has none, or none are loaded."),
    shops: z
      .array(printingShop)
      .describe("Shops in the area with the selected printing, nearest first."),
    ...printingPage,
    offer: shopOffer.optional(),
  }),
  "CardFound",
  "A card, one selected printing of it and the shops that have that printing. offer is present only after a price check.",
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
    refusal: z.enum(codes).describe("A stable code your app can branch on."),
    message: z
      .string()
      .describe("An explanation you can show to the player. Its wording can change."),
    ...extra,
  });

const searchRefused = named(
  refused(
    ["too-long", "nul-character", "empty", "all-ignored", "option-in-brackets", "unpaired-bracket"],
    { warnings: z.array(searchWarning) },
  ),
  "SearchRefused",
  "The search can't run as written, and sending it again won't help. Show the message and warnings and let the player edit.",
);

const searchTooSlow = named(
  refused(["too-slow"], { warnings: z.array(searchWarning) }),
  "SearchTooSlow",
  "The search took too long. Ask the player to narrow it. Don't resend it automatically.",
);

const badRequest = named(
  refused(["bad-request"]),
  "BadRequest",
  "A parameter or body is invalid. Fix the request before sending it again.",
);
const invalidCursor = named(
  refused(["invalid-cursor"]),
  "InvalidCursor",
  "The cursor no longer matches this card's printings. Start again without a cursor.",
);
const notFound = named(
  refused(["not-found"]),
  "NotFound",
  "Nothing has this ID. Refresh the list the ID came from.",
);
const retryAfterSeconds = z
  .int()
  .min(1)
  .describe(
    "Wait at least this many seconds before trying again. Matches the Retry-After header. See the retry rules in the API guide.",
  );
const busy = named(
  refused(["busy"], { retryAfterSeconds }),
  "Busy",
  "The server is busy. The request itself is fine.",
);
const timedOut = named(
  refused(["timed-out"], { retryAfterSeconds: retryAfterSeconds.optional() }),
  "TimedOut",
  "The server took too long. The request itself is fine.",
);
const unavailable = named(
  refused(["unavailable"]),
  "Unavailable",
  "The server can't answer right now. Let the player try again later.",
);
const NOT_NOW =
  "The server could not finish. You may retry once, and only if retryAfterSeconds asks for a few seconds. Otherwise show the message and let the player try again.";

const printingUnavailable = named(
  refused(["printing-unavailable"], {
    cardKey: scryfallId,
    name: z.string(),
    requestedPrintingId: scryfallId,
    ...printingPage,
  }),
  "PrintingUnavailable",
  "The card exists, but the requested printing is not one you can show. Let the player choose from printings.",
);

const cardPrintingsFound = named(
  z.strictObject({
    ok: z.literal(true),
    printings: printingPage.printings,
    nextCursor: printingPage.nextCursor,
  }),
  "CardPrintingsFound",
  "A page of a card's printings, without the selected printing, rulings or shop details.",
);

const cardReplies = {
  200: named(z.union([cardFound, searchRefused]), "CardAnswer"),
  400: named(z.union([badRequest, invalidCursor]), "CardBadRequest"),
  404: notFound,
  409: printingUnavailable,
  503: named(z.union([busy, timedOut, unavailable]), "CardNotNow", NOT_NOW),
};
const cardPrintingsReplies = {
  200: cardPrintingsFound,
  400: cardReplies[400],
  404: notFound,
  503: cardReplies[503],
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
    name: z.string().describe("The card's full name."),
    face: z
      .string()
      .describe("The name that matched: the card, one of its faces or an alternate name."),
    cardKey: scryfallId.describe("Open the card with GET /api/cards/{cardKey}."),
    tier: z
      .enum(["exact", "prefix", "word", "infix", "fuzzy"])
      .describe("How closely the name matched, from exact (best) to fuzzy."),
  }),
  "Suggestion",
  "One card name offered while the player types.",
);

const suggested = named(
  z.discriminatedUnion("mode", [
    z.strictObject({ ok: z.literal(true), mode: z.literal("syntax"), query: z.string() }),
    z.strictObject({
      ok: z.literal(true),
      mode: z.literal("name"),
      query: z.string().describe("The text you sent."),
      names: z.array(suggestion).describe("Up to 10 names, best first."),
      confident: z
        .boolean()
        .describe("True when the first name is very likely the one the player means."),
    }),
  ]),
  "Suggested",
  "Name suggestions. mode is syntax when the text looks like a search expression, so there are no names to offer.",
);

const searchShop = named(
  z.strictObject({
    ...foundShop,
    lowestShopPrice: money
      .nullable()
      .describe(
        "The lowest price this shop has for a matching copy, or null if unknown. It may be for a different printing than the one pictured.",
      ),
    goPath,
  }),
  "SearchShop",
  "A shop with a matching copy of a search result.",
);

const searchCard = named(
  z.strictObject({
    cardKey: scryfallId.describe("Open the card with GET /api/cards/{cardKey}."),
    oracleId: scryfallId.nullable(),
    name: z.string(),
    printing: z
      .strictObject({
        ...printingRef,
        releasedAt: calendarDate,
        images: z
          .array(cardImage)
          .describe("Each different picture once, in face order. Empty when there is none."),
      })
      .describe("The printing to show for this result."),
    inStock: z.boolean().describe("Whether any shop in the area has a matching copy."),
    shops: z.array(searchShop).describe("Shops with a matching copy."),
  }),
  "SearchCard",
  "One search result. Depending on unique:, it stands for a card, a printing or an artwork.",
);

const searchFound = named(
  z.strictObject({
    ok: z.literal(true),
    cards: z.array(searchCard).describe("This page of results."),
    coverage: stockCoverage,
    total: count.describe("Number of results across all pages."),
    leftOut: count.describe(
      "Matches hidden because no matching copy was reported. Add include:unstocked to the search to include them. Check coverage before telling a player why.",
    ),
    page: z.int().min(1),
    pageSize: z.int().min(1),
    lastPage: z
      .int()
      .min(1)
      .describe("The final page number. If page is higher and total is above 0, offer this page."),
    warnings: z.array(searchWarning),
    didYouMean: z
      .strictObject({
        name: z.string().describe("The suggested card name."),
        search: z.string().describe("The search to run if the player accepts."),
      })
      .optional()
      .describe("A spelling suggestion, sometimes present when nothing matched."),
  }),
  "SearchFound",
  "A page of search results.",
);

const weeklyEvent = {
  day: z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]),
  startsAt: z.string().describe("Local start time, 24-hour HH:MM."),
  format: z.string().describe("The Magic format, such as commander or draft."),
  name: z.string().optional(),
  fee: money.optional().describe("Entry fee."),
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
    website: z.string().describe("For display. To link to the shop, use goPath."),
    location: z.strictObject({ lat: z.number(), lng: z.number() }),
    scheduleCheckedOn: calendarDate
      .nullable()
      .describe("When the hours and events were last confirmed."),
    timeZone: z.string().describe("IANA time zone, such as America/Chicago."),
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
      .nullable()
      .describe(
        "Opening hours by day as [opens, closes] pairs in local time. An empty day is closed. A close time earlier than the open time runs past midnight. Null when unknown.",
      ),
    weeklyEvents: z.array(z.strictObject(weeklyEvent)),
    eventsThisWeek: z
      .array(z.strictObject({ date: calendarDate, ...weeklyEvent }))
      .describe("Events from today through the next six days, in the shop's time zone."),
    openNow,
    noStockYet: z.boolean().describe("True if this shop has never sent a stock report."),
    madeUpStock: z
      .literal(true)
      .optional()
      .describe("Present and true when this shop has made-up test listings."),
    goPath,
  }),
  "ListedShop",
  "A shop on Local Cardboard.",
);

const deckEntry = named(
  z.strictObject({
    section: z.string().describe("Deck section, such as main, commander or sideboard."),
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
  "One line of the deck, as read from the list or link.",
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
  "Which card an entry refers to. card: found. several: more than one card fits. none: no match. not-shown and digital-only: found, but not a card we can show in paper.",
);

const deckLine = named(
  z.strictObject({
    ...printingRef,
    ...copyKind,
    copies: z.int().min(1).describe("Copies this listing supplies to the deck."),
    shopPrice: money.nullable().describe("Price for one copy. Null means unknown."),
    lastUpdated: timestamp,
    madeUp,
    goPath,
  }),
  "DeckLine",
  "A listing that supplies copies for this deck. Its goPath links to this printing.",
);

const checkedEntry = z.strictObject({ entry: deckEntry, card: writtenCard });
const deckChecked = named(
  z.strictObject({
    ok: z.literal(true),
    entries: z.array(checkedEntry).describe("The entries compared against shop stock."),
    basicLandsLeftOut: z
      .array(checkedEntry)
      .describe(
        "Plains, Island, Swamp, Mountain and Forest entries. They are never compared, so tell the player. Snow-covered basics and Wastes are in entries.",
      ),
    notCounted: z
      .array(deckEntry)
      .describe("Entries in sections that were not requested, such as the maybeboard."),
    leftOut: z
      .array(
        z.strictObject({
          kind: z.enum(["unknown-board", "unparsed-line"]),
          label: z.string().describe("The board's name or the line number."),
          detail: z.string(),
        }),
      )
      .describe("Parts of the deck that could not be read."),
    exactShortfall: count.describe(
      "In exact mode, copies of found cards with no specific printing. Always 0 when mode is any.",
    ),
    shops: z
      .array(
        z.strictObject({
          shop: z.strictObject({
            ...foundShop,
            noStockYet: z.boolean().describe("True if this shop has never sent a stock report."),
          }),
          covered: count.describe(
            "Number of requested card copies this shop can supply, priced or not.",
          ),
          mayHaveMore: z
            .boolean()
            .describe("True when an unknown quantity means covered may be too low."),
          pricedSubtotal: money.describe("Total price of the supplied copies that have a price."),
          unpricedCopies: count.describe("Supplied copies with no known price."),
          goPath,
          needs: z.array(
            z.strictObject({
              entry: count.describe("Index into entries."),
              covered: count,
              mayHaveMore: z.boolean(),
              hasExactPrinting: z
                .boolean()
                .describe("Whether the shop has the printing the entry names."),
              lines: z.array(deckLine),
            }),
          ),
        }),
      )
      .describe("Every shop in the area that was checked, best coverage first, then nearest."),
    shopsLeftOut: count.describe("Shops the check could not include. Tell the player."),
  }),
  "DeckChecked",
  "The result of checking a deck against each shop's stock.",
);

const deckRefused = named(
  refused(["unreadable-list", "unreadable-link"]),
  "DeckRefused",
  "The pasted list or link can't be read. Show the message and let the player edit.",
);

export const deckRequest = named(
  z.strictObject({
    list: z.string().optional().describe("A pasted deck list, such as 4 Shock, one card per line."),
    link: z.string().optional().describe("A link to a public or unlisted Moxfield deck."),
    mode: z
      .enum(["any", "exact"])
      .optional()
      .describe("any (default) accepts any printing of a card. exact requires the listed one."),
    include: z
      .array(z.enum(["maybe", "tokens", "planes", "schemes"]))
      .optional()
      .describe("Optional deck sections to compare as well."),
    area: z
      .strictObject({
        place: z.strictObject({ lat: z.number(), lng: z.number() }),
        miles: z.number().describe("Must be greater than 0."),
      })
      .optional()
      .describe("Only check shops within this distance. Omit to check every shop."),
  }),
  "DeckRequest",
  "The body of POST /api/deck. Send exactly one of list and link.",
);

export const deckSubmissionHeaders = named(
  z.strictObject({
    "Deck-Submission-ID": z
      .uuidv4()
      .describe(
        "A random ID from crypto.randomUUID(). Make a new one each time the player presses the button.",
      ),
    "Deck-Submission-Attempt": z
      .enum(["original", "recovery"])
      .optional()
      .describe(
        "original (default) or recovery, for the one automatic retry of a pasted list. A link refuses recovery.",
      ),
  }),
  "DeckSubmissionHeaders",
  "Optional request headers for POST /api/deck. With an ID, repeated copies of one submission can't start the check again.",
);

const upstream = ["mismatch", "shape", "upstream-too-large", "aborted", "trouble"] as const;

const tooLarge = named(refused(["too-large"]), "TooLarge", "The request body is too large.");
export const placesRequest = named(
  z.strictObject({ q: z.string().describe("A city, a city and state, or a ZIP code.") }),
  "PlacesRequest",
  "The body of POST /api/places.",
);

const place = named(
  z.strictObject({
    name: z.string().min(1).describe("A city name or ZIP code."),
    state: z.string().length(2).describe("Two-letter state code."),
    kind: z.enum(["city", "zip"]),
    city: z.string().nullable().describe("The city a ZIP code belongs to. Null for a city."),
    county: z
      .string()
      .nullable()
      .describe(
        "Set only when another place in the reply has the same name and state. Show it to tell them apart.",
      ),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  "Place",
  "A location the player can choose. Send its lat and lng as the search point.",
);

/** Every JSON response schema, keyed by route and then HTTP status. */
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
  "GET /api/cards/{cardKey}/printings": cardPrintingsReplies,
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
    503: unavailable,
  },
  "GET /api/go": {
    404: notFound,
    503: named(
      z.union([timedOut, unavailable]),
      "GoNotNow",
      "The shop link did not open. Don't retry automatically. Let the player try again.",
    ),
  },
  "POST /api/deck": {
    200: named(z.union([deckChecked, deckRefused]), "DeckAnswer"),
    400: badRequest,
    404: named(
      refused(["not-found-or-private", "private"]),
      "DeckNotFound",
      "No public or unlisted Moxfield deck is at this link.",
    ),
    409: named(
      refused(["already-submitted"]),
      "DeckAlreadySubmitted",
      "This attempt under this submission ID already started and its reply is gone. Treat it as a lost reply.",
    ),
    413: tooLarge,
    502: named(
      refused([...upstream]),
      "UpstreamFailed",
      "Moxfield's response could not be used. Offer a pasted list instead.",
    ),
    503: named(
      z.union([
        busy,
        timedOut,
        refused(["paused"], { retryAfterSeconds: retryAfterSeconds.optional() }),
        refused(["upstream-busy", "unconfigured", "unavailable"]),
      ]),
      "DeckNotNow",
      "The deck was not checked. Only the player can retry a deck link, even after a busy reply. You may retry a pasted list once, after a busy refusal that asks for a short wait. If a response is lost, you may use that one retry only for a pasted list sent with a submission ID. Otherwise have the player submit again.",
    ),
  },
} as const;

type Shape<Schema> = Schema extends z.ZodType ? z.infer<Schema> : never;
type Replies = typeof RESPONSES;
type Reply<Route extends keyof Replies> = Shape<Replies[Route][keyof Replies[Route]]>;

export type CardResponse = Reply<"GET /api/cards/{cardKey}">;
export type CardPrintingsResponse = Reply<"GET /api/cards/{cardKey}/printings">;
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
export type PrintingListing = z.infer<typeof printingListing>;
export type PrintingSummary = z.infer<typeof printingSummary>;
export type Ruling = z.infer<typeof ruling>;
export type StockCoverage = z.infer<typeof stockCoverage>;
export type ListedShop = z.infer<typeof listedShop>;
export type WrittenCard = z.infer<typeof writtenCard>;
export type DeckChecked = z.infer<typeof deckChecked>;
export type DeckRequest = z.infer<typeof deckRequest>;

export type Refusal = Extract<
  CardResponse | SearchResponse | PlacesResponse | ShopsResponse | DeckResponse | GoRefusal,
  { ok: false }
>;
