import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workerBudgetFor } from "./test/local-postgres-workers.js";
import { chooseTestDatabase, LOCAL_SOCKET } from "./test/test-database.js";

const configDir = fileURLToPath(new URL(".", import.meta.url));
const REFUSE_SCRYFALL_LOOKUPS = new URL("./test/refuse-scryfall-preload.mjs", import.meta.url).href;
const testDatabase = chooseTestDatabase(process.env, configDir, existsSync(LOCAL_SOCKET));

export default defineConfig(async () => {
  // One worker per CPU, at most 8. Starting more PGlite instances at once can
  // starve subprocess tests. Local Postgres also limits workers by free connections.
  const { limit, capacity } = await workerBudgetFor(testDatabase, process.env);
  return {
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    test: {
      include: ["test/**/*.test.{ts,tsx}"],
      // Files in a worker share its loaded modules instead of each loading its own, so a
      // file restores what it stubs, patches or opens. On PGlite that also lets a worker
      // reuse one booted, migrated instance across files (test/db.ts). A new shuffled
      // order each run shows a file that leaks; --sequence.seed=<the printed seed> repeats
      // that order.
      isolate: false,
      sequence: { shuffle: true },
      // Vitest's own 5 s is too short for some proofs at full bounds, and PGlite
      // runs Postgres in WebAssembly several times slower than a native server.
      testTimeout:
        process.env.LCB_PROOFS === "full"
          ? 60_000
          : testDatabase.kind === "pglite"
            ? 25_000
            : 5_000,
      // Starting PGlite with PostGIS takes several seconds.
      hookTimeout: 60_000,
      // On Postgres each worker gets a database of its own (test/worker-databases.ts);
      // on PGlite each file has its own. Either way files run in parallel.
      provide: { testDatabase, allowedLocalWorkers: limit, localWorkerCapacity: capacity },
      // No test sends to Scryfall: with this set, in every test and every
      // command a test runs, the HTTP client's real network refuses Scryfall's hosts at
      // once, in a command started with an environment of its own too, as each worker is
      // started with it (src/lib/http-client/scryfall-refusal.ts). A test answers through a
      // fake network or a stand-in server instead.
      env: {
        REFUSE_SCRYFALL: "1",
        LCB_DB_IDLE_CONNECTIONS: "",
        LCB_TEST_RUNS: "",
        LCB_DECK_CLIENT_SOURCE: "",
        LCB_SEARCH_STANDBY_SOCKET: "",
        // Every Node process a test starts with its environment, and each worker, loads this
        // before anything else, so one that sends past the client, as a script with a fetch
        // of its own, can't look up a Scryfall host either (LOC-203).
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${REFUSE_SCRYFALL_LOOKUPS}`]
          .filter(Boolean)
          .join(" "),
      },
      // Each worker a process of its own, started with REFUSE_SCRYFALL: a thread of
      // Vitest's own process would leave a command started from scratch nothing to find.
      pool: "forks",
      globalSetup: ["test/worker-databases.ts"],
      // test/refuse-scryfall.ts first, so the baseline the second takes holds its fetch.
      setupFiles: ["test/refuse-scryfall.ts", "test/worker-database-setup.ts"],
      maxWorkers: limit,
    },
  };
});
