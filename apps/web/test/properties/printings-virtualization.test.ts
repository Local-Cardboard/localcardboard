import { describe, expect, it } from "vitest";
import {
  buildGridLayout,
  computeScrollTarget,
  shouldShiftWindow,
  sliceGridWindow,
  stepTo,
} from "../../components/ui/card-modal/printing-list";

/** Deterministic PRNG so fuzz tests are fast and 100% reproducible. */
function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (next: () => number, min: number, max: number) =>
  min + Math.floor(next() * (max - min + 1));

/** Geometric Corner[] reference matching the original DOM-rect stepTo algorithm. */
function referenceStepTo(sectionLengths: number[], columns: number, from: number, key: string) {
  const cols = Math.max(1, columns);
  const corners: { top: number; left: number }[] = [];
  let y = 0;
  for (const len of sectionLengths) {
    if (len === 0) continue;
    y += 40;
    for (let i = 0; i < len; i++) {
      corners.push({ top: y + Math.floor(i / cols) * 150, left: (i % cols) * 96 });
    }
    y += Math.ceil(len / cols) * 150;
  }
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  const here = corners[from];
  const beside = from + step;
  if (!here || !corners[beside]) return from;
  if (key === "ArrowLeft" || key === "ArrowRight") return beside;
  let best = from;
  let row: number | undefined;
  for (let at = beside; corners[at]; at += step) {
    const { top, left } = corners[at]!;
    if (Math.abs(top - here.top) < 2) continue;
    row ??= top;
    if (Math.abs(top - row) >= 2) break;
    if (best === from || Math.abs(left - here.left) < Math.abs(corners[best]!.left - here.left)) {
      best = at;
    }
  }
  return best;
}

describe("printings virtual grid properties", () => {
  it("preserves exact height, valid bounds, full viewport coverage, and unique active option across 800 random states", () => {
    const rand = prng(0x10_4e_57);
    const sectionModes = ["both", "in-stock-only", "none-only", "empty"] as const;

    for (let trial = 0; trial < 800; trial++) {
      const mode = sectionModes[trial % sectionModes.length]!;
      const counts =
        mode === "empty"
          ? []
          : mode === "in-stock-only"
            ? [int(rand, 1, 900)]
            : mode === "none-only"
              ? [int(rand, 1, 900)]
              : [int(rand, 1, 600), int(rand, 1, 600)];
      const total = counts.reduce((sum, n) => sum + n, 0);
      const columns = int(rand, 1, 8);
      // Include fractional heights from 63/88 aspect ratios and large zoom font sizes.
      const rowHeight = 72 + rand() * 220;
      const headingHeight = 20 + rand() * 60;
      const viewportHeight = int(rand, 48, 900);
      const overscanRows = int(rand, 1, 4);
      const windowed = total > 24;

      const layout = buildGridLayout(counts, columns, rowHeight, headingHeight);
      expect(Number.isFinite(layout.totalHeight)).toBe(true);
      expect(layout.totalHeight).toBeGreaterThanOrEqual(0);

      // Test scroll positions from 0, mid-list, bottom, and past-end overshoot.
      const scrollTop =
        trial % 5 === 0
          ? 0
          : trial % 5 === 1
            ? layout.totalHeight + 500
            : rand() * (layout.totalHeight + 200);
      const { effectiveScrollTop, slices } = sliceGridWindow(
        layout,
        scrollTop,
        viewportHeight,
        columns,
        rowHeight,
        overscanRows,
        windowed,
      );

      expect(Number.isFinite(effectiveScrollTop)).toBe(true);
      expect(effectiveScrollTop).toBeGreaterThanOrEqual(0);
      expect(effectiveScrollTop).toBeLessThanOrEqual(
        Math.max(0, layout.totalHeight - viewportHeight),
      );

      let sumHeight = 0;
      let lastGlobal = -1;
      let mountedTotal = 0;
      const mountedIndices = new Set<number>();

      for (let s = 0; s < layout.sections.length; s++) {
        const geom = layout.sections[s]!;
        const slice = slices[s]!;
        expect(Number.isFinite(slice.paddingTop)).toBe(true);
        expect(Number.isFinite(slice.paddingBottom)).toBe(true);
        expect(slice.paddingTop).toBeGreaterThanOrEqual(0);
        expect(slice.paddingBottom).toBeGreaterThanOrEqual(0);
        expect(slice.startRow).toBeGreaterThanOrEqual(0);
        expect(slice.endRow).toBeGreaterThanOrEqual(slice.startRow);
        expect(slice.endRow).toBeLessThanOrEqual(geom.rows);
        expect(slice.sliceStart).toBeGreaterThanOrEqual(0);
        expect(slice.sliceEnd).toBeGreaterThanOrEqual(slice.sliceStart);
        expect(slice.sliceEnd).toBeLessThanOrEqual(geom.count);

        // Height conservation: top spacer + mounted rows + bottom spacer === section gridHeight.
        const mountedRowsHeight = (slice.endRow - slice.startRow) * rowHeight;
        const reconstructed = windowed
          ? slice.paddingTop + mountedRowsHeight + slice.paddingBottom
          : geom.gridHeight;
        expect(Math.abs(reconstructed - geom.gridHeight)).toBeLessThan(1e-6);
        sumHeight += headingHeight + geom.gridHeight;

        for (let offset = slice.sliceStart; offset < slice.sliceEnd; offset++) {
          const globalIdx = geom.startIndex + offset;
          expect(globalIdx).toBeGreaterThan(lastGlobal);
          lastGlobal = globalIdx;
          mountedIndices.add(globalIdx);
          mountedTotal++;
        }
      }
      expect(Math.abs(sumHeight - layout.totalHeight)).toBeLessThan(1e-6);

      if (total > 0) {
        // Non-empty list always mounts at least one visible tile.
        expect(mountedTotal).toBeGreaterThan(0);

        // Every item intersecting the visible viewport MUST be mounted (zero blank gaps).
        const viewTop = effectiveScrollTop;
        const viewBottom = effectiveScrollTop + viewportHeight;
        for (let s = 0; s < layout.sections.length; s++) {
          const geom = layout.sections[s]!;
          for (let row = 0; row < geom.rows; row++) {
            const top = geom.gridTop + row * rowHeight;
            const bottom = top + rowHeight;
            if (bottom > viewTop && top < viewBottom) {
              const firstInRow = geom.startIndex + row * columns;
              const lastInRow = Math.min(
                geom.startIndex + geom.count - 1,
                firstInRow + columns - 1,
              );
              expect(mountedIndices.has(firstInRow)).toBe(true);
              expect(mountedIndices.has(lastInRow)).toBe(true);
            }
          }
        }

        // Active-option invariant: inSlice + offscreenProxy === 1 for any highlighted index.
        const highlighted = int(rand, 0, total - 1);
        let activeOptionNodes = 0;
        for (let s = 0; s < layout.sections.length; s++) {
          const geom = layout.sections[s]!;
          const slice = slices[s]!;
          const inSection =
            highlighted >= geom.startIndex && highlighted < geom.startIndex + geom.count;
          const inSlice =
            highlighted >= geom.startIndex + slice.sliceStart &&
            highlighted < geom.startIndex + slice.sliceEnd;
          if (inSlice) activeOptionNodes++;
          if (inSection && !inSlice) activeOptionNodes++;
        }
        expect(activeOptionNodes).toBe(1);
      }
    }
  });

  it("visits every item without skipping any index across dense scroll sweeps", () => {
    const rand = prng(0x5c_01_15);
    for (let trial = 0; trial < 40; trial++) {
      const counts =
        trial === 0 ? [509, 372] : [int(rand, 1, 250), int(rand, 0, 250)].filter((n) => n > 0);
      const total = counts.reduce((sum, n) => sum + n, 0);
      const columns = int(rand, 1, 6);
      const rowHeight = 110 + rand() * 80;
      const headingHeight = 32 + rand() * 24;
      const viewportHeight = int(rand, 96, 640);
      const layout = buildGridLayout(counts, columns, rowHeight, headingHeight);

      const seen = new Set<number>();
      const step = Math.max(1, viewportHeight * 0.5);
      for (let y = 0; y <= layout.totalHeight + step; y += step) {
        const { slices } = sliceGridWindow(layout, y, viewportHeight, columns, rowHeight, 2, true);
        for (let s = 0; s < layout.sections.length; s++) {
          const geom = layout.sections[s]!;
          const slice = slices[s]!;
          for (let offset = slice.sliceStart; offset < slice.sliceEnd; offset++) {
            seen.add(geom.startIndex + offset);
          }
        }
      }
      expect(seen.size).toBe(total);
    }
  });

  it("matches the geometric Corner[] reference for stepTo across 1,000 random multi-section grids and key walks", () => {
    const rand = prng(0x4e_a1_77);
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;

    for (let trial = 0; trial < 1000; trial++) {
      const sectionCount = int(rand, 1, 3);
      const lengths = Array.from({ length: sectionCount }, () => int(rand, 1, 45));
      const total = lengths.reduce((sum, n) => sum + n, 0);
      const columns = int(rand, 1, 7);
      let at = int(rand, 0, total - 1);

      for (let step = 0; step < 8; step++) {
        const key = keys[int(rand, 0, keys.length - 1)]!;
        const actual = stepTo(lengths, columns, at, key);
        const expected = referenceStepTo(lengths, columns, at, key);
        expect(actual).toBe(expected);
        expect(actual).toBeGreaterThanOrEqual(0);
        expect(actual).toBeLessThan(total);
        at = actual;
      }
    }
  });

  it("always mounts the keyboard target after computeScrollTarget + shouldShiftWindow across 800 random jumps and short viewports", () => {
    const rand = prng(0x88_10_42);
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const;

    for (let trial = 0; trial < 800; trial++) {
      const counts = [int(rand, 1, 520), int(rand, 0, 380)].filter((n) => n > 0);
      const total = counts.reduce((sum, n) => sum + n, 0);
      const columns = int(rand, 1, 6);
      const rowHeight = 120 + rand() * 130;
      const headingHeight = 30 + rand() * 30;
      // Include ultra-short viewports where viewHeight < rowHeight (e.g. 320x400 phone landscape).
      const viewHeight = trial % 3 === 0 ? int(rand, 48, 120) : int(rand, 160, 760);
      const overscanRows = 2;
      const layout = buildGridLayout(counts, columns, rowHeight, headingHeight);

      let at = int(rand, 0, total - 1);
      let currentTop = Math.round(rand() * Math.max(0, layout.totalHeight - viewHeight));
      let windowTop = currentTop;

      for (let press = 0; press < 6; press++) {
        const key = keys[int(rand, 0, keys.length - 1)]!;
        const next = stepTo(counts, columns, at, key);
        const block = press === 0 && trial % 4 === 0 ? "center" : "nearest";
        const target = computeScrollTarget(
          layout,
          next,
          block,
          currentTop,
          viewHeight,
          columns,
          rowHeight,
        );
        expect(target).toBeDefined();
        const { nextTop, maxTop, bounds } = target!;
        expect(Number.isFinite(nextTop)).toBe(true);
        expect(nextTop).toBeGreaterThanOrEqual(0);
        expect(nextTop).toBeLessThanOrEqual(maxTop);

        currentTop = nextTop;
        if (shouldShiftWindow(bounds, windowTop, viewHeight, maxTop, rowHeight, overscanRows)) {
          windowTop = nextTop;
        }

        // Regardless of whether the window shifted or stayed in overscan, `next` MUST be mounted.
        const { slices } = sliceGridWindow(
          layout,
          windowTop,
          viewHeight,
          columns,
          rowHeight,
          overscanRows,
          true,
        );
        let mounted = false;
        for (let s = 0; s < layout.sections.length; s++) {
          const geom = layout.sections[s]!;
          const slice = slices[s]!;
          if (
            next >= geom.startIndex + slice.sliceStart &&
            next < geom.startIndex + slice.sliceEnd
          ) {
            mounted = true;
          }
        }
        expect(mounted).toBe(true);
        at = next;
      }
    }
  });

  it("survives mid-scroll resizes, orientation flips, zoom changes, and adversarial inputs without NaN or empty windows", () => {
    const rand = prng(0x20_27_01);
    let scrollTop = 14_000;
    const counts = [509, 372];

    for (let step = 0; step < 500; step++) {
      const columns = int(rand, 1, 7);
      const rowHeight = 90 + rand() * 180;
      const headingHeight = 24 + rand() * 48;
      const viewHeight = int(rand, 64, 800);
      const layout = buildGridLayout(counts, columns, rowHeight, headingHeight);
      // Browser clamps scrollTop when totalHeight shrinks.
      scrollTop = Math.min(scrollTop, Math.max(0, layout.totalHeight - viewHeight));
      const { slices } = sliceGridWindow(
        layout,
        scrollTop,
        viewHeight,
        columns,
        rowHeight,
        2,
        true,
      );
      const mounted = slices.reduce((sum, s) => sum + (s.sliceEnd - s.sliceStart), 0);
      expect(mounted).toBeGreaterThan(0);
      expect(mounted).toBeLessThan(200);
      scrollTop = rand() * layout.totalHeight;
    }

    // Degenerate / adversarial inputs never throw, never yield NaN, and never produce negative padding.
    const badLayout = buildGridLayout([0, -5, 40], Number.NaN, -10, Number.NaN);
    expect(Number.isFinite(badLayout.totalHeight)).toBe(true);
    const badSlice = sliceGridWindow(badLayout, Number.NaN, -1, 0, 0, -2, true);
    expect(Number.isFinite(badSlice.effectiveScrollTop)).toBe(true);
    for (const s of badSlice.slices) {
      expect(s.paddingTop).toBeGreaterThanOrEqual(0);
      expect(s.paddingBottom).toBeGreaterThanOrEqual(0);
    }
    expect(computeScrollTarget(badLayout, -1, "nearest", Number.NaN, 0, 0, 0)).toBeUndefined();
    expect(stepTo([], 0, 0, "ArrowDown")).toBe(0);
    expect(stepTo([5], 0, 2, "ArrowDown")).toBe(3);
  });
});
