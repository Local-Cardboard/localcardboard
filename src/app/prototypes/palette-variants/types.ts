import type { Suggestion } from "@/lib/search/suggest-types";
import type { Hours, ShopEntry, Weekday, WeeklyEventEntry } from "@/lib/shop-file";

export type Distance = "10" | "25" | "50" | "any";
export type Scope = "cards" | "sets" | "shops";
export type VariantId = "ledger" | "tabs" | "wide" | "inspect";

export type PrintingStockLine = {
  finish: string;
  condition: string;
  quantity: number | null;
  shopPrice: string | null;
  shopPriceCents: number | null;
};

export type PrintingShopSummary = {
  slug: string;
  name: string;
  distanceMiles: number | null;
  copies: number | null;
  lowestPrice: string | null;
  lowestPriceCents: number | null;
  highestPrice: string | null;
  finishes: string[];
  conditions: string[];
  lines: PrintingStockLine[];
};

export type CardPrintingOption = {
  scryfallId: string;
  setCode: string;
  setName: string;
  symbol: string | null;
  collectorNumber: string;
  releasedAt: string;
  artist: string;
  image: string | null;
  thumb: string | null;
  promo: boolean;
  fullArt: boolean;
  frameEffects: string[];
  shopCount: number;
  lowestPrice: string | null;
  lowestPriceCents: number | null;
  shops: PrintingShopSummary[];
};

export type CardPrintingsResponse = {
  cardKey: string;
  name: string;
  typeLine: string;
  totalShopCount: number;
  totalPrintingCount: number;
  totalSetCount: number;
  representativeId: string;
  allShops: PrintingShopSummary[];
  printings: CardPrintingOption[];
};

export type CardSelection = {
  card: Suggestion;
  /** Defined when the player intentionally chose a specific printing/set in the palette. */
  printing: CardPrintingOption | null;
  /** The printing shown as hero image (either chosen printing or card representative). */
  displayPrinting: CardPrintingOption;
  /** All printings payload for rendering the simulated card detail screen. */
  data: CardPrintingsResponse;
  /** How this variant framed the handoff to the card detail screen. */
  handoffMode: "all-printings" | "specific-printing";
  /** Optional counted shop the player clicked directly inside the palette. */
  selectedShopSlug?: string;
  /** The variant that originated this navigation. */
  variant: VariantId;
};

export type SetItem = {
  key: string;
  name: string;
  code: string;
  released: string | null;
  cards: number | null;
  symbol?: string;
};

export type ShopItem = {
  key: string;
  name: string;
  street: string;
  place: string;
  phone?: string;
};

export type SetDetail = {
  code: string;
  symbol: string;
  cards: number;
  top: { name: string; image: string } | null;
} | null;

export type Day = Weekday;

export type ShopDetail = Pick<
  ShopEntry,
  "postalCode" | "website" | "timeZone" | "hours" | "weeklyEvents" | "scheduleCheckedOn"
> | null;

export type RecommendedShop = ShopItem & { hours?: Hours; timeZone: string };

export type Recent =
  | { kind: "card"; text: string; card: Suggestion }
  | { kind: "syntax"; text: string }
  | { kind: "set"; text: string; set: SetItem }
  | { kind: "shop"; text: string; shop: ShopItem };

export type CardExample = { name: string; setName: string; image: string };
export type ShopExample = {
  slug: string;
  name: string;
  street: string;
  city: string;
  state: string;
  website: string;
};

export type InitialPaletteSeed = {
  query: string;
  suggestions: Suggestion[];
  highlightedCard: Suggestion | null;
  highlightedPrintings: CardPrintingsResponse | null;
};

export type WeeklyEvent = WeeklyEventEntry;
