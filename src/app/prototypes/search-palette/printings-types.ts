export type PaletteDistance = "10" | "25" | "50" | "any";

export type PrintingShopSummary = {
  slug: string;
  name: string;
  distanceMiles: number | null;
  copies: number | null;
  lowestPrice: string | null;
  finishes: string[];
  conditions: string[];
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
  shops: PrintingShopSummary[];
};

export type CardPrintingsResponse = {
  representativeId: string;
  printings: CardPrintingOption[];
};
