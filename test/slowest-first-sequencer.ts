import { BaseSequencer, type TestSpecification } from "vitest/node";

// The slowest test file, started on the first worker so it no longer runs last while
// the other worker sits idle. Every other file keeps the shuffled order: the same one
// Vitest's own shuffle gives for the seed, with this file taken out.
// The file includes real PostgreSQL deadline tests.
export const SLOWEST_FILE = "test/search-names.test.ts";

// Vitest's seeded shuffle (its RandomSequencer, which it doesn't export), copied so a
// printed seed still repeats the whole order.
function random(seed: number): number {
  const x = Math.sin(seed) * 1e4;
  return x - Math.floor(x);
}

function shuffle<T>(array: T[], seed: number): T[] {
  let length = array.length;
  while (length) {
    const index = Math.floor(random(seed) * length--);
    const previous = array[length] as T;
    array[length] = array[index] as T;
    array[index] = previous;
    ++seed;
  }
  return array;
}

export default class SlowestFirstSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, sequence } = this.ctx.config;
    const isSlowest = (file: TestSpecification) => file.moduleId === `${root}/${SLOWEST_FILE}`;
    const shuffled = shuffle([...files], sequence.seed);
    return [...shuffled.filter(isSlowest), ...shuffled.filter((file) => !isSlowest(file))];
  }
}
