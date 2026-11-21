import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  resolveConfig,
  type TestSequencer,
  type TestSpecification,
  type Vitest,
} from "vitest/node";
import SlowestFirstSequencer, { SLOWEST_FILE } from "./slowest-first-sequencer";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((n) => `test/${n}.test.ts`);
const files = [...names.slice(0, 4), SLOWEST_FILE, ...names.slice(4)].map(
  (name) => ({ moduleId: `${root}/${name}` }) as TestSpecification,
);

type SequencerClass = new (ctx: Vitest) => TestSequencer;

async function order(Sequencer: SequencerClass, seed: number): Promise<string[]> {
  const sequencer = new Sequencer({ config: { root, sequence: { seed } } } as unknown as Vitest);
  const sorted = await sequencer.sort([...files]);
  return sorted.map((file) => file.moduleId.slice(root.length + 1));
}

// Vitest's own shuffled order, from the sequencer it picks for sequence.shuffle.
async function vitestShuffled(seed: number): Promise<string[]> {
  const config = await resolveConfig({ config: false, sequence: { shuffle: true } });
  return order(config.test.sequence.sequencer as SequencerClass, seed);
}

describe("slowest-first sequencer", () => {
  it("names a test file that exists", () => {
    expect(existsSync(`${root}/${SLOWEST_FILE}`)).toBe(true);
  });

  it("starts the slowest file first and keeps Vitest's shuffled order for the rest", async () => {
    for (const seed of [1, 42, 1_763_700_000_000]) {
      const sorted = await order(SlowestFirstSequencer, seed);
      const shuffled = await vitestShuffled(seed);
      expect(sorted[0]).toBe(SLOWEST_FILE);
      expect(sorted.slice(1)).toEqual(shuffled.filter((name) => name !== SLOWEST_FILE));
      expect(await order(SlowestFirstSequencer, seed)).toEqual(sorted);
    }
  });

  it("gives a different order for a different seed", async () => {
    const tails = await Promise.all(
      [1, 2, 3].map(async (seed) => (await order(SlowestFirstSequencer, seed)).join()),
    );
    expect(new Set(tails).size).toBe(3);
  });

  it("is the suite's sequencer, and tests inside each file are still shuffled", async () => {
    const config = await resolveConfig({
      config: fileURLToPath(new URL("../vitest.config.ts", import.meta.url)),
    });
    expect(config.test.sequence.sequencer?.name).toBe(SlowestFirstSequencer.name);
    expect(config.test.sequence.shuffle).toBe(true);
  });
});
