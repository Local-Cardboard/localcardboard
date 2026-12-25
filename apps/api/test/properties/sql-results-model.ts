import type { Finish } from "@/db/schema";
import { hasRealPostgres } from "../db";
import { runs } from "./runs";
import { setIdFor, type Catalogue, type MadePrinting, type MadeSet } from "./sql-results-catalogue";

// What a search should show, worked out a second time in plain TypeScript from the made-up
// catalogue. The lists are spelled out, not imported, so a mistake in the search's own
// can't hide here.

// A failing property tries many smaller catalogues. Stop before the test's own time limit,
// so it reports the smallest one found. One stopped before it tried them all fails too.
// PGlite runs in WebAssembly with a 25 s limit (emptyCatalogue / nightly.yml), so give it 20 s instead of 4 s.
const DATABASE_TIME_LIMIT_MS = hasRealPostgres ? 4_000 : 20_000;

export const databaseRuns = (count: number) => ({
  ...runs(count),
  interruptAfterTimeLimit: DATABASE_TIME_LIMIT_MS * runs(1).numRuns,
  markInterruptAsFailure: true,
});

type Key = string | number | boolean | bigint | null | undefined;
type Step<T> = (row: T) => Key;

const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export type Direction = "asc" | "desc";

// Orders by each step in turn, all in one direction, text byte by byte and no value after
// every value.
export function inDirection<T>(direction: Direction, ...steps: Step<T>[]) {
  const sign = direction === "asc" ? 1 : -1;
  return (a: T, b: T): number => {
    for (const step of steps) {
      const [x, y] = [step(a) ?? null, step(b) ?? null];
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      if (typeof x === "string") return sign * bytes(x, String(y));
      return x < y ? -sign : sign;
    }
    return 0;
  };
}

export const inOrderOf = <T>(...steps: Step<T>[]) => inDirection("asc", ...steps);

// Orders by the first of these that tells two rows apart.
export const byEach =
  <T>(...orders: ((a: T, b: T) => number)[]) =>
  (a: T, b: T): number => {
    for (const order of orders) {
      const compared = order(a, b);
      if (compared !== 0) return compared;
    }
    return 0;
  };

const list = (value: unknown): string[] => (Array.isArray(value) ? (value as string[]) : []);
const has = (values: unknown, ...any: string[]) =>
  any.some((value) => list(values).includes(value));
const day = (printing: MadePrinting) => Number(printing.released_at.replaceAll("-", ""));

export const cardOf = (printing: MadePrinting) => printing.oracle_id ?? printing.id;

const setCode: Step<MadePrinting> = (printing) => printing.set;
// A number with no digits comes after every other, and first with direction:desc.
const digits: Step<MadePrinting> = ({ collector_number }) => {
  const all = collector_number.replace(/\D/g, "");
  return all === "" ? 10n ** 100n : BigInt(all);
};
const plainNumber: Step<MadePrinting> = ({ collector_number }) =>
  collector_number.replace(/[^0-9A-Za-z-]/g, " ");
export const SET_AND_NUMBER = [
  setCode,
  digits,
  plainNumber,
  (printing: MadePrinting) => printing.collector_number,
];

const setOf = (sets: MadeSet[], printing: MadePrinting) =>
  sets.find((set) => (set.id ?? setIdFor(set.code)) === printing.set_id);

const SPECIAL_FOILS = [
  ...["embossed", "ripplefoil", "rainbowfoil", "plastic", "thick"],
  ...["glossy", "surgefoil", "galaxyfoil", "fracturefoil"],
];
const SPECIAL_EDITIONS = [
  ...["stamped", "datestamped", "playtest", "serialized", "boosterfun", "upsidedown"],
];

export function isDefault(printing: MadePrinting, sets: MadeSet[]): boolean {
  const { finishes, promo_types: promos, frame_effects: effects } = printing;
  const foil = has(finishes, "foil", "etched") && !has(promos, ...SPECIAL_FOILS);
  return (
    ["1993", "1997", "2003", "2015"].includes(String(printing.frame)) &&
    ["black", "white", "silver"].includes(String(printing.border_color)) &&
    !has(effects, "showcase", "colorshifted", "extendedart", "inverted") &&
    !printing.full_art &&
    !printing.textless &&
    !printing.oversized &&
    (has(finishes, "nonfoil") || foil) &&
    !has(promos, ...SPECIAL_EDITIONS) &&
    setOf(sets, printing)?.type !== "masterpiece"
  );
}

// The printing's one market price: its nonfoil price, else its foil, else its etched, each
// only in a finish it comes in.
export function marketPrice(
  printing: MadePrinting,
  prices: Catalogue["prices"] = [],
  finishes: Finish[] = ["nonfoil", "foil", "etched"],
) {
  for (const finish of finishes) {
    const price = priceIn(printing, finish, prices);
    if (price !== null) return price;
  }
  return null;
}

export function priceIn(
  { id, finishes }: MadePrinting,
  finish: Finish,
  prices: Catalogue["prices"] = [],
): number | null {
  if (!finishes.includes(finish)) return null;
  const found = prices.find((price) => price.scryfallId === id && price.finish === finish);
  return found ? Number(found.price) : null;
}

// The order the printings of one result are picked in for a prefer: value, after those a
// shop has.
export function pickOrder(prefer: string | undefined, catalogue: Catalogue) {
  const { sets = [], printings, prices, missing = [] } = catalogue;
  const today = Number(new Date().toISOString().slice(0, 10).replaceAll("-", ""));
  const setType = (printing: MadePrinting) => setOf(sets, printing)?.type;
  const promoSet = (printing: MadePrinting) => setType(printing) === "promo";
  const promoLikeSet = (printing: MadePrinting) =>
    setType(printing) !== undefined &&
    (promoSet(printing) ||
      printings
        .filter(({ id, set }) => set === printing.set && !missing.includes(id))
        .every(({ promo }) => promo));
  const plain: Step<MadePrinting>[] = [
    (printing) => day(printing) > today,
    (printing) => printing.lang !== "en",
    (printing) => !isDefault(printing, sets),
    (printing) => -day(printing),
    ...SET_AND_NUMBER,
  ];
  const newestKind: Step<MadePrinting>[] = [
    (printing) => -day(printing),
    (printing) => !promoSet(printing),
    ...SET_AND_NUMBER,
  ];
  const beyond = (printing: MadePrinting) => has(printing.promo_types, "universesbeyond");
  const price = (sign: 1 | -1) => (printing: MadePrinting) => {
    const found = marketPrice(printing, prices);
    return found === null ? null : sign * found;
  };
  const steps: Record<string, Step<MadePrinting>[]> = {
    best: plain,
    oldest: [day, promoLikeSet],
    newest: [(printing) => -day(printing), (printing) => !promoLikeSet(printing)],
    promo: [({ promo }) => !promo, ...newestKind],
    atypical: [(printing) => isDefault(printing, sets), ...newestKind],
    default: [(printing) => !isDefault(printing, sets), ...plain],
    ub: [(printing) => !beyond(printing), ...plain],
    notub: [beyond, ...plain],
    "usd-low": [price(1), ...plain],
    "usd-high": [price(-1), ...plain],
  };
  // Two printings can share a set and a number.
  return inOrderOf(...steps[prefer ?? "best"]!, ({ id }) => id);
}
export const PREFERENCES = [
  ...["best", "oldest", "newest", "promo", "atypical", "default", "ub", "notub"],
  ...["usd-low", "usd-high"],
];

export function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

// A joke card: one of its printings is legal nowhere and is a joke, by its set, its silver
// border or as a playtest card. A printing without an oracle ID is on no such card.
export function isJokeCard({ oracle_id: card }: MadePrinting, { sets = [], printings }: Catalogue) {
  if (card === null) return false;
  return printings.some((printing) => {
    const { oracle_id, legalities, layout, border_color: border, security_stamp: stamp } = printing;
    if (oracle_id !== card) return false;
    if ((legalities as Record<string, string>).vintage !== "not_legal") return false;
    const type = String(printing.type_line).toLowerCase();
    const plainToken = layout === "token" && border !== "silver";
    const plainAttraction = type.includes("attraction") && stamp !== "acorn";
    const inFunnySet = setOf(sets, printing)?.type === "funny";
    return (
      has(printing.promo_types, "playtest") ||
      (border === "silver" && layout !== "token") ||
      (inFunnySet && !plainAttraction && !type.includes("stickers") && !plainToken)
    );
  });
}

const UN_SETS = ["ugl", "unh", "ust", "und", "unf", "sunf", "ptg"];

// Whether a search that names no extras leaves the printing out.
export function isExtra(printing: MadePrinting, catalogue: Catalogue): boolean {
  const { layout, border_color: border, promo } = printing;
  const faces = String(printing.type_line).split(" // ");
  const startsWith = (word: string) => faces.some((face) => face.split(" ")[0] === word);
  if (/\bDungeon\b/.test(faces.join(" // ").split("—")[0]!)) return false;
  if (["token", "double_faced_token"].includes(String(layout))) return true;
  if (["emblem", "art_series", "planar", "scheme", "vanguard"].includes(String(layout)))
    return true;
  if (faces.some((face) => face.toLowerCase().includes("token")) || startsWith("Card")) return true;
  const type = setOf(catalogue.sets ?? [], printing)?.type;
  if (["memorabilia", "token", "minigame"].includes(type!)) return true;
  if (UN_SETS.includes(printing.set)) return false;
  const shownJoke = border === "silver" && !promo;
  return (
    type === "funny" || startsWith("Stickers") || (isJokeCard(printing, catalogue) && !shownJoke)
  );
}
