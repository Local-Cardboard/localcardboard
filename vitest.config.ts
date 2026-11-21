import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import SlowestFirstSequencer from "./test/slowest-first-sequencer.js";
import { chooseTestDatabase, LOCAL_SOCKET } from "./test/test-database.js";

const checkout = fileURLToPath(new URL(".", import.meta.url));
const testDatabase = chooseTestDatabase(process.env, basename(checkout), existsSync(LOCAL_SOCKET));

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["test/**/*.test.ts"],
    // On Postgres, files in a worker share its loaded modules instead of each loading
    // its own, so a file restores what it stubs, patches or opens. PGlite keeps each
    // file apart: shared, its run takes a gigabyte more memory (decision 90). A new
    // shuffled order each run shows a file that leaks; --sequence.seed=<the printed
    // seed> repeats that order. The slowest file starts first on every run
    // (test/slowest-first-sequencer.ts); the rest keep the shuffled order.
    isolate: testDatabase.kind === "pglite",
    sequence: { shuffle: true, sequencer: SlowestFirstSequencer },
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
