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

/** Lowercase and without accents, so “pokémon” and “Pokemon” match. */
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The printings with every typed word in their set, code, number, year or language. */
export function search(printings: ModalPrinting[], query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return printings;
  return printings.filter((one) => {
    const { setCode, collectorNumber, language } = one;
    const text = plain(
      [setName(one), setCode, collectorNumber, year(one), label("language", language)].join(" "),
    );
    return words.every((word) => text.includes(word));
  });
}

/** Printings from the same set together. Sets keep the order in which their first printing came. */
function bySet(printings: ModalPrinting[]) {
  // Safari 16.4 has no Map.groupBy.
  const sets = new Map<string, ModalPrinting[]>();
  for (const one of printings) {
    const name = setName(one);
    const set = sets.get(name);
    if (set) set.push(one);
    else sets.set(name, [one]);
  }
  return [...sets.values()].flat();
}

const inShops = (one: ModalPrinting) => one.shopCount > 0;

/**
 * The order to list printings in. Those already listed keep their places, and new ones go after
 * them, so no picture moves under a pointer while the rest of a long list loads.
 */
export function arrange(listed: ModalPrinting[], printings: ModalPrinting[]) {
  const left = new Map(printings.map((one) => [one.scryfallId, one]));
  const kept = listed.flatMap(({ scryfallId }) => {
    const one = left.get(scryfallId);
    left.delete(scryfallId);
    return one ? [one] : [];
  });
  const added = [...left.values()];
  return [...kept, ...bySet(added.filter(inShops)), ...bySet(added.filter((one) => !inShops(one)))];
}

/** The printings that shops reported, then the rest. */
export const byStock = (printings: ModalPrinting[]) =>
  [
    { title: "In shops", items: printings.filter(inShops) },
    { title: "None reported", items: printings.filter((one) => !inShops(one)) },
  ].filter(({ items }) => items.length > 0);

type Corner = { top: number; left: number };

/** The picture an arrow key leads to, from where the pictures are. Up and down keep the column. */
export function stepTo(pictures: Corner[], from: number, key: string) {
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  const here = pictures[from];
  const beside = from + step;
  if (!here || !pictures[beside]) return from;
  if (key === "ArrowLeft" || key === "ArrowRight") return beside;
  let best = from;
  let row: number | undefined;
  for (let at = beside; pictures[at]; at += step) {
    const { top, left } = pictures[at]!;
    // Browsers can place one row's pictures a fraction of a pixel apart.
    if (Math.abs(top - here.top) < 2) continue;
    row ??= top;
    if (Math.abs(top - row) >= 2) break;
    if (best === from || Math.abs(left - here.left) < Math.abs(pictures[best]!.left - here.left)) {
      best = at;
    }
  }
  return best;
}
