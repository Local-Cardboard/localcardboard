import type { Reporter, TestModule } from "vitest/node";

const LIMIT_SECONDS = 60;
const TITLE = "Test file tripwire";

// CI's Test step adds this reporter (decision 21). After the run it writes a GitHub warning
// for each test file over 60 s. A file's time is the one Vitest's default reporter prints
// beside it, which counts its beforeAll and afterAll hooks. The reporter never throws, so
// measuring can't change the step's result.
export default class TestFileTripwire implements Reporter {
  onTestRunEnd(testModules: ReadonlyArray<TestModule>): void {
    try {
      const files = testModules
        .map((module) => ({
          file: module.relativeModuleId,
          seconds: module.diagnostic().duration / 1000,
        }))
        .sort((a, b) => b.seconds - a.seconds);
      const slowest = files[0];
      if (slowest) {
        console.log(
          `Slowest test file: ${slowest.file}, ${slowest.seconds.toFixed(1)} s; the limit is ${LIMIT_SECONDS} s.`,
        );
      }
      for (const { file, seconds } of files.filter((f) => f.seconds > LIMIT_SECONDS)) {
        console.log(
          `::warning file=${file},title=${TITLE}::${file} took ${seconds.toFixed(1)} s, over the ${LIMIT_SECONDS} s limit.`,
        );
      }
    } catch (error) {
      console.log(`::notice title=${TITLE}::Could not measure test files: ${String(error)}`);
    }
  }
}
