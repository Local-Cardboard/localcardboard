import { describe, expect, it } from "vitest";
import { countReplies, describeObservedEngine, describeSearchConfig } from "@/tools/suggest-bench";

const pair = { socket: "@primary", standby: "@spare", fallback: "postgres" } as const;
const before = { pid: 11, served: 9 };
const after = { pid: 11, served: 13 };

describe("the reader that answered the benchmark", () => {
  it("includes both readers in the settings", () => {
    expect(describeSearchConfig(pair)).toContain("@spare");
  });

  it("counts a spare even when the primary is missing", () => {
    const replies = countReplies([null, before], [null, after]);
    expect(replies).toBe(3);
    expect(describeObservedEngine(pair, replies, 0, 3)).toMatchObject({
      unexpectedFallback: false,
    });
  });

  it("cannot measure when the counter did not even count its own question", () => {
    expect(countReplies([before], [before])).toBeNull();
    const report = describeObservedEngine(pair, null, 0, 3);
    expect(report.unexpectedFallback).toBe(true);
    expect(report.line).not.toContain("Postgres fallback");
  });

  it("does not treat unobserved replies as proof that Postgres answered", () => {
    expect(describeObservedEngine(pair, 4, 1, 3).unexpectedFallback).toBe(true);
    expect(describeObservedEngine(pair, 2, 0, 3).unexpectedFallback).toBe(true);
  });
});
