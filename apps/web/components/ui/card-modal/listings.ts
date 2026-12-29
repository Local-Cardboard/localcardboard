import type { Condition, PrintingShop, StockLine } from "@localcardboard/contracts";

export type Filters = Record<"finish" | "condition" | "language", string[]>;
export type FilterName = keyof Filters;
export const NO_FILTERS: Filters = { finish: [], condition: [], language: [] };

/** "shop" keeps the nearest first, or goes by name when we don't know where the player is. */
export const SORTS = ["shop", "price", "freshness"] as const;
export type Sort = (typeof SORTS)[number];

/** Formats shown in the card modal's legality section. */
export const FORMATS = [
  "standard",
  "pioneer",
  "modern",
  "legacy",
  "vintage",
  "commander",
  "pauper",
];

const CONDITIONS: Record<Condition, string> = {
  near_mint: "Near Mint",
  lightly_played: "Lightly Played",
  moderately_played: "Moderately Played",
  heavily_played: "Heavily Played",
  damaged: "Damaged",
};
const CONDITION_KEYS = Object.keys(CONDITIONS);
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
const languageCache = new Map<string, string>();
const collator = new Intl.Collator();

export function label(name: FilterName, value: string) {
  if (name === "finish") return value;
  if (name === "condition") return CONDITIONS[value as Condition] ?? value;
  const known = LANGUAGES[value];
  if (known !== undefined) return known;
  const cached = languageCache.get(value);
  if (cached !== undefined) return cached;
  let display = value;
  try {
    display = languageNames.of(value) ?? value;
  } catch {
    display = value;
  }
  languageCache.set(value, display);
  return display;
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
  const { finish, condition, language } = filters;
  const hasFinish = finish.length > 0;
  const hasCondition = condition.length > 0;
  const hasLanguage = language.length > 0;
  const filtering = hasFinish || hasCondition || hasLanguage;

  const found: PrintingShop[] = [];
  const minCost = new Map<PrintingShop, number>();
  const newest = new Map<PrintingShop, string>();

  for (const shop of shops) {
    const matched = filtering
      ? shop.lines.filter(
          (line) =>
            (!hasFinish || finish.includes(line.finish)) &&
            (!hasCondition || condition.includes(line.condition)) &&
            (!hasLanguage || language.includes(line.language)),
        )
      : shop.lines;
    if (matched.length === 0) continue;
    const lines = matched.toSorted((a, b) => compare(cost(a), cost(b)));
    const entry = { ...shop, lines };
    found.push(entry);
    if (sort === "price") minCost.set(entry, cost(lines[0]!));
    else if (sort === "freshness") newest.set(entry, reported(entry));
  }

  const byShop = (a: PrintingShop, b: PrintingShop) =>
    compare(a.distanceMiles ?? 0, b.distanceMiles ?? 0) || collator.compare(a.name, b.name);
  return found.toSorted((a, b) => {
    if (sort === "price")
      return compare(minCost.get(a) ?? cheapest(a), minCost.get(b) ?? cheapest(b)) || byShop(a, b);
    if (sort === "freshness")
      return compare(newest.get(b) ?? reported(b), newest.get(a) ?? reported(a)) || byShop(a, b);
    return byShop(a, b);
  });
}

/** What each filter offers for this printing. A chosen value stays, so it can be switched off. */
export function filterOptions(shops: PrintingShop[], finishes: string[], chosen: Filters) {
  const seenFinishes = new Set<string>(finishes);
  for (const one of chosen.finish) seenFinishes.add(one);
  const seenConditions = new Set<string>(chosen.condition);
  const seenLanguages = new Set<string>(chosen.language);

  for (const shop of shops) {
    for (const line of shop.lines) {
      seenFinishes.add(line.finish);
      seenConditions.add(line.condition);
      seenLanguages.add(line.language);
    }
  }

  return {
    finish: FINISHES.filter((one) => seenFinishes.has(one)),
    condition: CONDITION_KEYS.filter((one) => seenConditions.has(one)),
    language: [...seenLanguages].toSorted((a, b) =>
      collator.compare(label("language", a), label("language", b)),
    ),
  } satisfies Filters;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** "3 listings · 8 copies" and "$1.16–$1.66". Unknown counts and prices are never guessed. */
export function summary(lines: StockLine[]) {
  let lowCost = Infinity;
  let highCost = -Infinity;
  let lowPrice: string | false = false;
  let highPrice: string | false = false;
  let pricedCount = 0;
  let copies: number | null = 0;

  for (const line of lines) {
    if (line.shopPrice !== null) {
      pricedCount++;
      const c = cents(line.shopPrice);
      if (c < lowCost) {
        lowCost = c;
        lowPrice = line.shopPrice;
      }
      if (c > highCost) {
        highCost = c;
        highPrice = line.shopPrice;
      }
    }
    if (copies !== null) {
      copies = line.quantity === null ? null : copies + line.quantity;
    }
  }

  const unpriced = lines.length - pricedCount;
  return {
    count: `${plural(lines.length, "listing")} · ${copies === null ? "In stock" : plural(copies, "copy", "copies")}`,
    range:
      lowPrice &&
      highPrice &&
      (lowPrice === highPrice ? `$${lowPrice}` : `$${lowPrice}–$${highPrice}`),
    unpriced: lowPrice && unpriced > 0 ? `${unpriced} without a price` : undefined,
  };
}

export function age(timestamp: string, now = Date.now()) {
  const hours = Math.floor((now - Date.parse(timestamp)) / 3_600_000);
  if (hours < 1) return "in the last hour";
  if (hours < 24) return `${plural(hours, "hour")} ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}
