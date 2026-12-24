import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.{ts,tsx}"],
    // Vitest's own 5 s is too short for some proofs at full bounds.
    testTimeout: process.env.LCB_PROOFS === "full" ? 60_000 : 5_000,
  },
});
