import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    // Cap worker forks at 4 (matching 4-CPU CI runners) so multi-core dev machines don't spawn
    // 16+ Node forks (~3.4 GB aggregate RSS) for 19 small test files.
    maxWorkers: Math.min(availableParallelism(), 4),
    // Vitest's own 5 s is too short for some proofs at full bounds.
    testTimeout: process.env.LCB_PROOFS === "full" ? 60_000 : 5_000,
  },
});
