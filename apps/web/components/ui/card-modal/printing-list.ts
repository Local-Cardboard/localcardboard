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

const NON_ASCII = /[^\x00-\x7f]/;

/** Lowercase and without accents, so “pokémon” and “Pokemon” match. */
const plain = (text: string) =>
  NON_ASCII.test(text)
    ? text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    : text.toLowerCase();

const foldedKeys = new WeakMap<ModalPrinting, string>();

/** Pre-folded search text for one printing, cached per printing object. */
function searchKey(one: ModalPrinting) {
  let key = foldedKeys.get(one);
  if (key === undefined) {
    key = plain(
      [
        setName(one),
        one.setCode,
        one.collectorNumber,
        year(one),
        label("language", one.language),
      ].join(" "),
    );
    foldedKeys.set(one, key);
  }
  return key;
}

/** The printings with every typed word in their set, code, number, year or language. */
export function search(printings: ModalPrinting[], query: string) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return printings;
  return printings.filter((one) => {
    const text = searchKey(one);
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

/**
 * O(1) arrow-key navigation across a multi-section grid without measuring DOM rects.
 * Left and right step linearly across sections; up and down keep the column across short rows
 * and section boundaries.
 */
export function stepTo(sectionLengths: number[], columns: number, from: number, key: string) {
  const total = sectionLengths.reduce((sum, len) => sum + len, 0);
  if (total === 0 || from < 0 || from >= total) return from;
  if (key === "ArrowLeft") return Math.max(0, from - 1);
  if (key === "ArrowRight") return Math.min(total - 1, from + 1);
  if (key !== "ArrowUp" && key !== "ArrowDown") return from;

  const cols = Math.max(1, columns);
  let sectionIndex = 0;
  let sectionStart = 0;
  while (sectionIndex < sectionLengths.length) {
    const len = sectionLengths[sectionIndex]!;
    if (from < sectionStart + len) break;
    sectionStart += len;
    sectionIndex++;
  }
  const len = sectionLengths[sectionIndex] ?? 0;
  if (len === 0) return from;

  const offset = from - sectionStart;
  const row = Math.floor(offset / cols);
  const col = offset % cols;

  if (key === "ArrowDown") {
    const rowsInSection = Math.ceil(len / cols);
    if (row + 1 < rowsInSection) {
      return sectionStart + Math.min(len - 1, (row + 1) * cols + col);
    }
    let nextStart = sectionStart + len;
    for (let s = sectionIndex + 1; s < sectionLengths.length; s++) {
      const nextLen = sectionLengths[s]!;
      if (nextLen > 0) return nextStart + Math.min(col, nextLen - 1);
      nextStart += nextLen;
    }
    return from;
  }

  // ArrowUp
  if (row > 0) return from - cols;
  let prevEnd = sectionStart;
  for (let s = sectionIndex - 1; s >= 0; s--) {
    const prevLen = sectionLengths[s]!;
    const prevStart = prevEnd - prevLen;
    if (prevLen > 0) {
      const lastRowStart = Math.floor((prevLen - 1) / cols) * cols;
      return prevStart + Math.min(prevLen - 1, lastRowStart + col);
    }
    prevEnd = prevStart;
  }
  return from;
}
