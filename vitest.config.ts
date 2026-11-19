import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { chooseTestDatabase, LOCAL_SOCKET } from "./test/test-database.js";

const checkout = fileURLToPath(new URL(".", import.meta.url));
const testDatabase = chooseTestDatabase(process.env, basename(checkout), existsSync(LOCAL_SOCKET));

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // Starting PGlite with PostGIS takes several seconds.
    hookTimeout: 60_000,
    // On Postgres each worker gets a database of its own (test/worker-databases.ts);
    // on PGlite each file has its own. Either way files run in parallel.
    provide: { testDatabase },
    globalSetup: ["test/worker-databases.ts"],
    setupFiles: ["test/worker-database-setup.ts"],
    // On real Postgres, one worker per CPU: CI's 2 CPUs get 2, where Vitest's default
    // would give 1. At most 8, as each holds one or two of the development server's 20
    // connections.
    ...(testDatabase.kind !== "pglite" && {
      maxWorkers: Math.min(availableParallelism(), 8),
    }),
  },
});
