import type { Reporter, TestModule } from "vitest/node";

const LIMIT_MS = 60_000;
const TITLE = "Test file tripwire";

// CI's Test step adds this reporter (decision 21). After the run it writes a GitHub warning
// for each test file over 60 s. A file's time is the one Vitest's default reporter prints
// beside it, in whole milliseconds, which counts its beforeAll and afterAll hooks. Once
// loaded it never throws, so measuring can't change the step's result. Vitest loads it
// before any test runs, so a change that stops it loading, to this file or to how Vitest
// resolves files, fails the Test step at startup ("Failed to load custom Reporter") on the
// PR that made the change.
export default class TestFileTripwire implements Reporter {
  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    try {
      const files = testModules
        .map((module) => ({
          file: module.relativeModuleId,
          ms: Math.round(module.diagnostic().duration),
        }))
        .sort((a, b) => b.ms - a.ms);
      const slowest = files[0];
      if (slowest) {
        console.log(
          `Slowest test file: ${slowest.file}, ${slowest.ms} ms; the limit is ${LIMIT_MS} ms.`,
        );
      }
      for (const { file, ms } of files.filter((f) => f.ms > LIMIT_MS)) {
        console.log(
          `::warning file=${file},title=${TITLE}::${file} took ${ms} ms, over the ${LIMIT_MS} ms limit.`,
        );
      }
    } catch (error) {
      try {
        console.log(`::notice title=${TITLE}::Could not measure test files: ${String(error)}`);
      } catch {
        // Not even the notice: the step's result still stands.
      }
    }
  }
}
