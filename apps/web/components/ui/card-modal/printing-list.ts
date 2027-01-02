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

type SectionGeometry = {
  count: number;
  startIndex: number;
  rows: number;
  top: number;
  gridTop: number;
  gridHeight: number;
};

type GridLayout = {
  sections: SectionGeometry[];
  totalHeight: number;
};

type SectionSlice = {
  startRow: number;
  endRow: number;
  sliceStart: number;
  sliceEnd: number;
  paddingTop: number;
  paddingBottom: number;
};

const safeCols = (columns: number) =>
  Number.isFinite(columns) ? Math.max(1, Math.floor(columns)) : 1;
const safePositive = (value: number, fallback: number) =>
  Number.isFinite(value) && value > 0 ? value : fallback;
const safeNonNegative = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);

/** Computes vertical geometry for each section in a uniform-row virtualized grid. */
export function buildGridLayout(
  sectionCounts: readonly number[],
  columns: number,
  rowHeight: number,
  headingHeight: number,
): GridLayout {
  const cols = safeCols(columns);
  const rowPx = safePositive(rowHeight, 1);
  const headingPx = safeNonNegative(headingHeight);
  let y = 0;
  let startIndex = 0;
  const sections: SectionGeometry[] = [];
  for (const rawCount of sectionCounts) {
    const count = Math.max(0, Math.floor(rawCount));
    const rows = Math.ceil(count / cols);
    const gridTop = y + headingPx;
    const gridHeight = rows * rowPx;
    sections.push({ count, startIndex, rows, top: y, gridTop, gridHeight });
    y = gridTop + gridHeight;
    startIndex += count;
  }
  return { sections, totalHeight: y };
}

/** Vertical bounds of one item in a `GridLayout`, in O(sections). */
function itemBounds(
  sections: readonly SectionGeometry[],
  index: number,
  columns: number,
  rowHeight: number,
): { top: number; bottom: number } | undefined {
  if (!Number.isInteger(index) || index < 0) return undefined;
  const cols = safeCols(columns);
  const rowPx = safePositive(rowHeight, 1);
  for (const section of sections) {
    const offset = index - section.startIndex;
    if (offset >= 0 && offset < section.count) {
      const row = Math.floor(offset / cols);
      const top = section.gridTop + row * rowPx;
      return { top, bottom: top + rowPx };
    }
  }
  return undefined;
}

/** Computes the mounted row/item window and top/bottom spacer padding for each section. */
export function sliceGridWindow(
  layout: GridLayout,
  scrollTop: number,
  viewportHeight: number,
  columns: number,
  rowHeight: number,
  overscanRows: number,
  windowed: boolean,
): { effectiveScrollTop: number; slices: SectionSlice[] } {
  const cols = safeCols(columns);
  const rowPx = safePositive(rowHeight, 1);
  const viewPx = safePositive(viewportHeight, 1);
  const overscan = safeNonNegative(overscanRows);
  const maxTop = Math.max(0, layout.totalHeight - viewPx);
  const effectiveScrollTop = Math.min(safeNonNegative(scrollTop), maxTop);
  const bandTop = effectiveScrollTop - overscan * rowPx;
  const bandBottom = effectiveScrollTop + viewPx + overscan * rowPx;

  const slices = layout.sections.map((section): SectionSlice => {
    let startRow = 0;
    let endRow = section.rows;
    if (windowed) {
      const gridBottom = section.gridTop + section.gridHeight;
      if (section.rows === 0 || gridBottom <= bandTop || section.gridTop >= bandBottom) {
        startRow = 0;
        endRow = 0;
      } else {
        startRow = Math.max(
          0,
          Math.min(section.rows, Math.floor((bandTop - section.gridTop) / rowPx)),
        );
        endRow = Math.max(
          startRow,
          Math.min(section.rows, Math.ceil((bandBottom - section.gridTop) / rowPx)),
        );
      }
    }
    const sliceStart = Math.min(section.count, startRow * cols);
    const sliceEnd = Math.min(section.count, endRow * cols);
    const paddingTop = windowed ? startRow * rowPx : 0;
    const paddingBottom = windowed ? Math.max(0, section.rows - endRow) * rowPx : 0;
    return { startRow, endRow, sliceStart, sliceEnd, paddingTop, paddingBottom };
  });

  return { effectiveScrollTop, slices };
}

/** Computes the clamped listbox `scrollTop` that reveals `index` for `"center"` or `"nearest"`. */
export function computeScrollTarget(
  layout: GridLayout,
  index: number,
  block: "center" | "nearest",
  currentTop: number,
  viewHeight: number,
  columns: number,
  rowHeight: number,
): { nextTop: number; maxTop: number; bounds: { top: number; bottom: number } } | undefined {
  const bounds = itemBounds(layout.sections, index, columns, rowHeight);
  if (!bounds) return undefined;
  const rowPx = safePositive(rowHeight, 1);
  const viewPx = safePositive(viewHeight, 1);
  const cur = safeNonNegative(currentTop);
  let nextTop = cur;
  if (block === "center") {
    nextTop = rowPx <= viewPx ? bounds.top - (viewPx - rowPx) / 2 : bounds.top;
  } else if (rowPx > viewPx) {
    nextTop = bounds.top;
  } else if (bounds.top < cur) {
    nextTop = bounds.top;
  } else if (bounds.bottom > cur + viewPx) {
    nextTop = bounds.bottom - viewPx;
  }
  const maxTop = Math.max(0, layout.totalHeight - viewPx);
  nextTop = Math.max(0, Math.min(maxTop, Math.round(nextTop)));
  return { nextTop, maxTop, bounds };
}

/** True when `bounds` is outside the safe interior of the currently mounted overscan window. */
export function shouldShiftWindow(
  bounds: { top: number; bottom: number },
  windowScrollTop: number,
  viewHeight: number,
  maxTop: number,
  rowHeight: number,
  overscanRows: number,
): boolean {
  const rowPx = safePositive(rowHeight, 1);
  const viewPx = safePositive(viewHeight, 1);
  const overscan = safeNonNegative(overscanRows);
  const clampedScroll = Math.min(safeNonNegative(windowScrollTop), Math.max(0, maxTop));
  const curBandTop = clampedScroll - overscan * rowPx;
  const curBandBottom = clampedScroll + viewPx + overscan * rowPx;
  return bounds.top < curBandTop + rowPx * 0.5 || bounds.bottom > curBandBottom - rowPx * 0.5;
}
