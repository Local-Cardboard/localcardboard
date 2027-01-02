import { afterAll, beforeAll, inject } from "vitest";
import { captureEnvironment, findEnvironmentLeaks } from "./test-isolation";
import { createDatabase, templateDatabaseName, workerDatabaseUrl } from "./worker-databases";

const testDatabase = inject("testDatabase");
const testDatabaseSkipped = inject("testDatabaseSkipped") === true;
let workerDatabaseUrlCreated: string | undefined;
if (!testDatabaseSkipped && testDatabase.kind !== "pglite") {
  const url = workerDatabaseUrl(testDatabase.url, process.env.VITEST_POOL_ID!);
  const template = process.env.LCB_TEST_TEMPLATE_DB || templateDatabaseName(testDatabase.url);
  await createDatabase(testDatabase.url, url, template);
  process.env.DATABASE_URL = url;
  workerDatabaseUrlCreated = url;
}

const baseline = captureEnvironment();

afterAll(() => {
  const leaks = findEnvironmentLeaks(baseline);
  if (leaks.length > 0) {
    const list = leaks.join("\n- ");
    throw new Error(
      `Test file leaked shared worker state; restore in afterEach/afterAll:\n- ${list}`,
    );
  }
});

// Loaded here, before the test file: a file that mocks a module test/db.ts imports would
// otherwise be the one to load it, and every later file in the worker would get the mocked
// helper (LCB-299). An import statement would load it before DATABASE_URL is set above.
// Skip loading ./db (PGlite + PostGIS + Drizzle) when no scheduled test uses a database.
let closeOpenTestDatabases: (() => Promise<string[]>) | undefined;
if (!testDatabaseSkipped) {
  const dbModule = await import("./db");
  closeOpenTestDatabases = dbModule.closeOpenTestDatabases;
  if (workerDatabaseUrlCreated) dbModule.markDatabaseMigrated(workerDatabaseUrlCreated);
}

const DECK_SUBMISSIONS = Symbol.for("localcardboard.deckSubmissions");
const SUBMISSION_SWEEP = Symbol.for("localcardboard.deckSubmissionSweep");

// A beforeAll's cleanup runs once every afterAll and later cleanup in the file has run, so a
// database or kept deck answer the file clears in one of those counts as clean.
beforeAll(() => async () => {
  const leaks: string[] = [];
  // A real timer left here can fire while another file is using a fake clock.
  if (SUBMISSION_SWEEP in globalThis) {
    const { resetSubmissionSweep } = await import("@/lib/deck/submission-claims");
    resetSubmissionSweep();
    leaks.push(
      "Test file left a deck submission sweep planned; call resetSubmissionSweep() in afterEach/afterAll",
    );
  }
  const open = closeOpenTestDatabases ? await closeOpenTestDatabases() : [];
  if (open.length > 0) {
    leaks.push(
      `Test file left ${open.length} test database(s) open; close each in its afterAll:\n${open.join("\n\n")}`,
    );
  }
  if (DECK_SUBMISSIONS in globalThis) {
    const { keptDeckSubmissions, resetDeckSubmissions } =
      await import("@/lib/deck/same-submission");
    const { answers } = keptDeckSubmissions();
    resetDeckSubmissions();
    if (answers > 0) {
      leaks.push(
        `Test file left ${answers} kept deck submission answer(s); call resetDeckSubmissions() in afterEach/afterAll`,
      );
    }
  }
  if (leaks.length > 0) throw new Error(leaks.join("\n\n"));
});
