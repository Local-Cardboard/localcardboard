interface Characteristics {
  manaCost: string | null;
  manaValue: number | null;
  colors: string[] | null;
  power: string | null;
  toughness: string | null;
  loyalty: string | null;
  defense: string | null;
  oracleText: string | null;
}

interface Artwork {
  illustrationId: string | null;
  artist: string | null;
  flavorName: string | null;
  printedName: string | null;
  printedText: string | null;
  flavorText: string | null;
}

interface PrintingIdentity {
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
  releasedAt: string;
  language: string;
}

export interface PrintingSummary extends PrintingIdentity {
  thumbnail: string | null;
  shopCount: number;
}

export interface StockCoverage {
  status: "no-shops" | "unknown" | "partial" | "all-reported";
  countedShops: number;
  shopsWithArrivals: number;
}

export interface PrintingShop {
  slug: string;
  name: string;
  distanceMiles?: number;
  openNow: "open" | "closed" | "unknown";
  goPath: string;
  lines: StockLine[];
}

interface StockLine {
  finish: "nonfoil" | "foil" | "etched";
  condition: "near_mint" | "lightly_played" | "moderately_played" | "heavily_played" | "damaged";
  language: string;
  inStock: true;
  quantity: number | null;
  shopPrice: string | null;
  lastUpdated: string;
}

interface SearchWarning {
  text: string;
  kind:
    | "no-data"
    | "unknown"
    | "invalid"
    | "replaced"
    | "skipped"
    | "no-such-shop"
    | "outside-area";
  reason: string;
  span: { start: number; end: number };
}

export interface OfferMatch extends StockLine {
  scryfallId: string;
  setCode: string;
  collectorNumber: string;
  shopPrice: string;
}

export type ShopOffer = {
  shop: string;
  previousPrice: string;
  warnings: SearchWarning[];
} & (
  | {
      status: "unchanged" | "changed";
      currentPrice: string;
      goPath: string;
      matches: [OfferMatch, ...OfferMatch[]];
    }
  | { status: "unavailable"; currentPrice: null; matches: [] }
);

interface PrintingPage {
  coverage: StockCoverage;
  printings: PrintingSummary[];
  nextCursor: string | null;
}

export interface CardDetails {
  card: Characteristics & {
    cardKey: string;
    oracleId: string | null;
    name: string;
    typeLine: string;
    keywords: string[];
    colorIdentity: string[];
  };
  printing: PrintingIdentity &
    Artwork & {
      setId: string | null;
      setName: string | null;
      setType: string | null;
      rarity: string;
      layout: string;
      legalities: Record<string, string>;
      finishes: string[];
      marketPrices: Partial<
        Record<"nonfoil" | "foil" | "etched", { price: string; priceDate: string }>
      >;
      frame: string;
      promoTypes: string[];
      frameEffects: string[];
      borderColor: string;
      fullArt: boolean | null;
      textless: boolean | null;
      variation: boolean | null;
      images: {
        face: number;
        name: string;
        urls: { thumb: string; grid: string; display: string };
      }[];
    };
  faces: (Characteristics &
    Artwork & {
      name: string;
      oracleId: string | null;
      layout: string | null;
      typeLine: string | null;
    })[];
}

export type CardResponse =
  | ({ ok: true; shops: PrintingShop[]; offer?: ShopOffer } & CardDetails & PrintingPage)
  | ({
      ok: false;
      refusal: "printing-unavailable";
      cardKey: string;
      name: string;
      requestedPrintingId: string;
    } & PrintingPage)
  | {
      ok: false;
      refusal: "search-refused";
      search: {
        ok: false;
        refusal:
          | "too-long"
          | "nul-character"
          | "empty"
          | "all-ignored"
          | "option-in-brackets"
          | "unpaired-bracket";
        message: string;
        warnings: SearchWarning[];
      };
    }
  | { ok: false; refusal: "bad-request" | "invalid-cursor" | "not-found" | "busy" | "timed-out" };
