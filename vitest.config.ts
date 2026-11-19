import { availableParallelism } from "node:os";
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
    // With DATABASE_URL each worker gets a database of its own (test/worker-databases.ts);
    // without it each file has its own PGlite. Either way files run in parallel.
    globalSetup: ["test/worker-databases.ts"],
    setupFiles: ["test/worker-database-setup.ts"],
    // On real Postgres, one worker per CPU: CI's 2 CPUs get 2, where Vitest's default
    // would give 1. At most 8, as each holds one or two of the development server's 20
    // connections.
    ...(process.env.DATABASE_URL && {
      maxWorkers: Math.min(availableParallelism(), 8),
    }),
  },
});
