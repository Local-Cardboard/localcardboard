import { describe, expect, it } from "vitest";
import { describeObservedEngine, describeSearchConfig } from "@/tools/suggest-bench";

const daemon = { socket: "/run/lcb/search.sock", fallback: "postgres" as const };

describe("suggest-bench search reporting", () => {
  it("describes configured search settings", () => {
    expect(describeSearchConfig(undefined)).toBe(
      "Postgres alone (LCB_SEARCH_SOCKET is unset or empty)",
    );
    expect(describeSearchConfig(daemon)).toBe(
      "the search daemon at /run/lcb/search.sock, with Postgres as its fallback",
    );
    expect(describeSearchConfig({ ...daemon, fallback: "off" })).toBe(
      "the search daemon at /run/lcb/search.sock, with no fallback",
    );
  });

  it("distinguishes daemon runs, Postgres runs, unreachable daemons, and mixed fallbacks", () => {
    expect(describeObservedEngine(undefined, null, null, 120, 100)).toEqual({
      line: "Postgres alone (120 card_name_index scans)",
      unexpectedFallback: false,
    });
    expect(describeObservedEngine(daemon, 5, 106, 0, 100)).toEqual({
      line: "the search daemon (100 replies observed; 0 card_name_index scans)",
      unexpectedFallback: false,
    });
    expect(describeObservedEngine(daemon, null, null, 100, 100)).toMatchObject({
      unexpectedFallback: true,
    });
    // An incompatible daemon still replies to suggest, then the client falls back to Postgres.
    expect(describeObservedEngine(daemon, 5, 106, 100, 100)).toEqual({
      line: "mixed or incompatible daemon (100 daemon replies, 100 card_name_index scans)",
      unexpectedFallback: true,
    });
    // Mid-run fallback: daemon answered only part of the run.
    expect(describeObservedEngine(daemon, 5, 60, 0, 100)).toEqual({
      line: "mixed (54 daemon replies for 100 name answers)",
      unexpectedFallback: true,
    });
  });
});
