import type { Condition, PrintingShop, StockLine } from "@localcardboard/contracts";

export type Filters = Record<"finish" | "condition" | "language", string[]>;
export type FilterName = keyof Filters;
export const NO_FILTERS: Filters = { finish: [], condition: [], language: [] };

/** "shop" keeps the nearest first, or goes by name when we don't know where the player is. */
export const SORTS = ["shop", "price", "freshness"] as const;
export type Sort = (typeof SORTS)[number];

const CONDITIONS: Record<Condition, string> = {
  near_mint: "Near Mint",
  lightly_played: "Lightly Played",
  moderately_played: "Moderately Played",
  heavily_played: "Heavily Played",
  damaged: "Damaged",
};
const FINISHES = ["nonfoil", "foil", "etched"];
// Scryfall's codes that browsers don't know by the same name.
const LANGUAGES: Record<string, string> = {
  dw: "Dwarvish",
  grc: "Ancient Greek",
  ph: "Phyrexian",
  qya: "Quenya",
  tlh: "Klingon",
  zhs: "Simplified Chinese",
  zht: "Traditional Chinese",
};
const languageNames = new Intl.DisplayNames("en", { type: "language", fallback: "code" });

export function label(name: FilterName, value: string) {
  if (name === "finish") return value;
  if (name === "condition") return CONDITIONS[value as Condition] ?? value;
  try {
    return LANGUAGES[value] ?? languageNames.of(value) ?? value;
  } catch {
    return value;
  }
}

const cents = (price: string) => Number(price.replace(".", ""));
const cost = ({ shopPrice }: StockLine) => (shopPrice === null ? Infinity : cents(shopPrice));
// Infinity minus Infinity is NaN, so compare instead.
const compare = <T extends number | string>(a: T, b: T) => (a === b ? 0 : a < b ? -1 : 1);
const cheapest = ({ lines }: PrintingShop) => Math.min(...lines.map(cost));

/** When the shop's newest listing here arrived. Every timestamp is UTC in the same format. */
export const reported = ({ lines }: PrintingShop) =>
  lines.reduce((newest, { lastUpdated }) => (lastUpdated > newest ? lastUpdated : newest), "");

/** Shops with at least one listing that fits, each with only those listings, cheapest first. */
export function matchingShops(shops: PrintingShop[], filters: Filters, sort: Sort) {
  const names = Object.keys(filters) as FilterName[];
  const found = shops.flatMap((shop) => {
    const lines = shop.lines
      .filter((line) =>
        names.every((name) => filters[name].length === 0 || filters[name].includes(line[name])),
      )
      .toSorted((a, b) => compare(cost(a), cost(b)));
    return lines.length > 0 ? [{ ...shop, lines }] : [];
  });
  const byShop = (a: PrintingShop, b: PrintingShop) =>
    compare(a.distanceMiles ?? 0, b.distanceMiles ?? 0) || a.name.localeCompare(b.name);
  return found.toSorted((a, b) => {
    if (sort === "price") return compare(cheapest(a), cheapest(b)) || byShop(a, b);
    if (sort === "freshness") return compare(reported(b), reported(a)) || byShop(a, b);
    return byShop(a, b);
  });
}

/** What each filter offers for this printing. A chosen value stays, so it can be switched off. */
export function filterOptions(shops: PrintingShop[], finishes: string[], chosen: Filters) {
  const lines = shops.flatMap((shop) => shop.lines);
  const has = (name: FilterName) => {
    const values = new Set([...lines.map((line): string => line[name]), ...chosen[name]]);
    return (value: string) => values.has(value);
  };
  const languages = new Set([...lines.map(({ language }) => language), ...chosen.language]);
  return {
    finish: FINISHES.filter((one) => finishes.includes(one) || has("finish")(one)),
    condition: Object.keys(CONDITIONS).filter(has("condition")),
    language: [...languages].toSorted((a, b) =>
      label("language", a).localeCompare(label("language", b)),
    ),
  } satisfies Filters;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "3 listings · 8 copies" and "$1.16–$1.66". Unknown counts and prices are never guessed. */
export function summary(lines: StockLine[]) {
  const priced = lines.filter(({ shopPrice }) => shopPrice !== null);
  const low = priced.length > 0 && priced.reduce((a, b) => (cost(b) < cost(a) ? b : a)).shopPrice;
  const high = priced.length > 0 && priced.reduce((a, b) => (cost(b) > cost(a) ? b : a)).shopPrice;
  const copies = lines.reduce<number | null>(
    (sum, { quantity }) => (sum === null || quantity === null ? null : sum + quantity),
    0,
  );
  const unpriced = lines.length - priced.length;
  return {
    count: `${plural(lines.length, "listing")} · ${copies === null ? "In stock" : plural(copies, "copy", "copies")}`,
    range: low && high && (low === high ? `$${low}` : `$${low}–$${high}`),
    unpriced: low && unpriced > 0 ? `${unpriced} without a price` : undefined,
  };
}

export function age(timestamp: string, now = Date.now()) {
  const hours = Math.floor((now - Date.parse(timestamp)) / 3_600_000);
  if (hours < 1) return "in the last hour";
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
