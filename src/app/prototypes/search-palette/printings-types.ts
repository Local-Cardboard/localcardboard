export type PaletteDistance = "10" | "25" | "50" | "any";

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
  finishes: string[];
  image: string | null;
  thumb: string | null;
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
  representativeId: string;
  printings: CardPrintingOption[];
};
