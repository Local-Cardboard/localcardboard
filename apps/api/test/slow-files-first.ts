import { createHash } from "node:crypto";
import { relative } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

// The files that took over about 8 s locally, slowest first. One that starts late keeps a single
// worker busy after the others have finished. A name that no longer matches a file does nothing.
const SLOW = [
  "test/properties/tools-verify-launch.test.ts",
  "test/search-daemon.test.ts",
  "test/db-migrate.test.ts",
  "test/properties/tools-deploy-a-model-check.test.ts",
  "test/properties/imports-data-prices.test.ts",
  "test/import-scryfall.test.ts",
  "test/properties/tools-harness-postgres.test.ts",
  "test/search-publication.test.ts",
  "test/ended-sessions.test.ts",
  "test/search-negation.test.ts",
  "test/deck-endpoint.test.ts",
];

/**
 * Starts the slow files first and the rest in an order that the run's seed picks, so
 * --sequence.seed=<the printed seed> still repeats it. Vitest's own split into shards stays.
 */
export default class SlowFilesFirst extends BaseSequencer {
  async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, sequence } = this.ctx.config;
    const placed = files.map((file) => {
      const path = relative(root, file.moduleId);
      const slow = SLOW.indexOf(path);
      const drawn = createHash("sha256").update(`${sequence.seed}\0${path}`).digest("hex");
      return { file, slow: slow === -1 ? SLOW.length : slow, drawn };
    });
    placed.sort((a, b) => a.slow - b.slow || (a.drawn < b.drawn ? -1 : 1));
    return placed.map(({ file }) => file);
  }
}
