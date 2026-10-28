import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // Starting PGlite with PostGIS takes several seconds.
    hookTimeout: 60_000,
    // In CI every test file shares one real database, so files take turns.
    // Locally each file has its own PGlite and can run in parallel.
    fileParallelism: !process.env.DATABASE_URL,
  },
});
