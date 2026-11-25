import { describe, expect, it, vi } from "vitest";
import { captureEnvironment, findEnvironmentLeaks } from "./test-isolation";

describe("shared-worker test isolation checks (decision 93)", () => {
  it("reports no leaks when state is unchanged", () => {
    const before = captureEnvironment();
    expect(findEnvironmentLeaks(before)).toEqual([]);
  });

  it("reports added, changed and deleted environment variables", () => {
    const previousPath = process.env.PATH;
    process.env.LCB_TEST_LEAK_CHANGED = "before";
    const before = captureEnvironment();
    process.env.LCB_TEST_LEAK_ADDED = "1";
    process.env.LCB_TEST_LEAK_CHANGED = "after";
    delete process.env.PATH;
    try {
      expect(findEnvironmentLeaks(before)).toEqual([
        "process.env.LCB_TEST_LEAK_CHANGED was changed",
        "process.env.LCB_TEST_LEAK_ADDED was added",
        "process.env.PATH was deleted",
      ]);
    } finally {
      delete process.env.LCB_TEST_LEAK_ADDED;
      delete process.env.LCB_TEST_LEAK_CHANGED;
      process.env.PATH = previousPath;
    }
    expect(findEnvironmentLeaks(captureEnvironment())).toEqual([]);
  });

  it("reports an added global such as globalThis.window (#504)", () => {
    const before = captureEnvironment();
    vi.stubGlobal("window", { location: { href: "http://example.test/" } });
    try {
      expect(findEnvironmentLeaks(before)).toContain("globalThis.window was added");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(findEnvironmentLeaks(before)).toEqual([]);
  });

  it("reports mutated process.argv and process.exitCode", () => {
    const before = captureEnvironment();
    const savedExitCode = process.exitCode;
    process.argv.push("--leaked-flag");
    process.exitCode = 1;
    try {
      expect(findEnvironmentLeaks(before)).toEqual([
        "process.argv was changed",
        "process.exitCode changed from undefined to 1",
      ]);
    } finally {
      process.argv.pop();
      process.exitCode = savedExitCode;
    }
    expect(findEnvironmentLeaks(before)).toEqual([]);
  });

  it("reports unrestored spies on watched globals and methods", () => {
    const before = captureEnvironment();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(findEnvironmentLeaks(before)).toEqual([
        "globalThis.fetch was left replaced or spied on",
        "console.error was left replaced or spied on",
      ]);
    } finally {
      fetchSpy.mockRestore();
      errorSpy.mockRestore();
    }
    expect(findEnvironmentLeaks(before)).toEqual([]);
  });

  it("reports fake timers left enabled", () => {
    const before = captureEnvironment();
    vi.useFakeTimers();
    try {
      expect(findEnvironmentLeaks(before)).toEqual(
        expect.arrayContaining(["fake timers were left enabled"]),
      );
    } finally {
      vi.useRealTimers();
    }
    expect(findEnvironmentLeaks(before)).toEqual([]);
  });
});
