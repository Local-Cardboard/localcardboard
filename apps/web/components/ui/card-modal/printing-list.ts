import type { ModalPrinting } from "./context";
import { label, plural } from "./listings";

export const shopCount = (count: number) => (count === 0 ? "None reported" : plural(count, "shop"));

export const setName = (one: ModalPrinting) => one.setName ?? one.setCode.toUpperCase();
const year = (one: ModalPrinting) => one.releasedAt.slice(0, 4);

/** The year, and the language unless it's English. */
export const when = (one: ModalPrinting) =>
  one.language === "en" ? year(one) : `${year(one)} · ${label("language", one.language)}`;

export const facts = (one: ModalPrinting) => `${when(one)} · ${shopCount(one.shopCount)}`;

/** Printings can share everything but their picture, so screen readers also hear the number. */
export const spoken = (one: ModalPrinting) =>
  `${setName(one)}, number ${one.collectorNumber}, ${facts(one)}`;

/** Everything a player can search a printing by. */
export const searchText = (one: ModalPrinting) =>
  [setName(one), one.setCode, one.collectorNumber, year(one), label("language", one.language)].join(
    " ",
  );

/** Finds each typed word on its own, so “secret lair 2024” works. */
export const everyWord =
  (contains: (text: string, word: string) => boolean) => (text: string, query: string) =>
    query
      .trim()
      .split(/\s+/)
      .every((word) => contains(text, word));

/** "2022–2026" */
export function years(printings: ModalPrinting[]) {
  const all = printings.map(year).toSorted();
  const [first] = all;
  const last = all.at(-1);
  return first === last ? first : `${first}–${last}`;
}

/** Printings under their set's name. Sets keep the order in which their first printing came. */
function bySet(printings: ModalPrinting[]) {
  // Safari 16.4 has no Map.groupBy.
  const sets = new Map<string, ModalPrinting[]>();
  for (const one of printings) {
    const name = setName(one);
    const set = sets.get(name);
    if (set) set.push(one);
    else sets.set(name, [one]);
  }
  return [...sets].map(([name, items]) => ({ name, items }));
}

/** The printings that shops reported, then the rest. A set can be in both. */
export const byStock = (printings: ModalPrinting[]) =>
  [
    { title: "In shops", sets: bySet(printings.filter((one) => one.shopCount > 0)) },
    { title: "None reported", sets: bySet(printings.filter((one) => one.shopCount === 0)) },
  ].filter(({ sets }) => sets.length > 0);
