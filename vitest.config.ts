import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { workerBudgetFor } from "./test/local-postgres-workers.js";
import { chooseTestDatabase, LOCAL_SOCKET } from "./test/test-database.js";

const checkout = fileURLToPath(new URL(".", import.meta.url));
const REFUSE_SCRYFALL_LOOKUPS = new URL("./test/refuse-scryfall-lookups.ts", import.meta.url).href;
const testDatabase = chooseTestDatabase(process.env, basename(checkout), existsSync(LOCAL_SOCKET));

export default defineConfig(async () => {
  // On real Postgres, one worker per CPU: CI's 4 CPUs get 4, where Vitest's default would
  // give fewer. At most 6, and on this machine's Postgres no more than the connections other
  // sessions leave free allow (test/local-postgres-workers.ts). The global setup refuses a
  // --maxWorkers above that count there.
  const { limit, capacity } = await workerBudgetFor(testDatabase, process.env);
  return {
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    test: {
      include: ["test/**/*.test.{ts,tsx}"],
      // On Postgres, files in a worker share its loaded modules instead of each loading
      // its own, so a file restores what it stubs, patches or opens. PGlite keeps each
      // file apart: shared, its run takes a gigabyte more memory (decision 93). A new
      // shuffled order each run shows a file that leaks; --sequence.seed=<the printed
      // seed> repeats that order.
      isolate: testDatabase.kind === "pglite",
      sequence: { shuffle: true },
      // Starting PGlite with PostGIS takes several seconds.
      hookTimeout: 60_000,
      // On Postgres each worker gets a database of its own (test/worker-databases.ts);
      // on PGlite each file has its own. Either way files run in parallel.
      provide: { testDatabase, allowedLocalWorkers: limit, localWorkerCapacity: capacity },
      // No test sends to Scryfall (decision 139): with this set, in every test and every
      // command a test runs, the HTTP client's real network refuses Scryfall's hosts at
      // once, in a command started with an environment of its own too, as each worker is
      // started with it (src/lib/http-client/scryfall-refusal.ts). A test answers through a
      // fake network or a stand-in server instead.
      env: {
        REFUSE_SCRYFALL: "1",
        // Every Node process a test starts with its environment, and each worker, loads this
        // before anything else, so one that sends past the client, as a script with a fetch
        // of its own, can't look up a Scryfall host either (LOC-203).
        NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import=${REFUSE_SCRYFALL_LOOKUPS}`]
          .filter(Boolean)
          .join(" "),
        // A deep proof a test starts takes this lock file, never the machine's heavy-run
        // lock that real runs share (src/tools/machine-lock.ts, decision 140).
        HEAVY_RUN_LOCK_FILE: join(tmpdir(), "localcardboard-tests-heavy-run.lock"),
      },
      // Each worker a process of its own, started with REFUSE_SCRYFALL: a thread of
      // Vitest's own process would leave a command started from scratch nothing to find.
      pool: "forks",
      globalSetup: ["test/worker-databases.ts"],
      // test/refuse-scryfall.ts first, so the baseline the second takes holds its fetch.
      setupFiles: ["test/refuse-scryfall.ts", "test/worker-database-setup.ts"],
      ...(testDatabase.kind !== "pglite" && { maxWorkers: limit }),
    },
  };
});
