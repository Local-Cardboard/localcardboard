import { describe, expect, it } from "vitest";
import { defaultEvalConcurrency } from "../../../tools/agent-evals/confine.ts";

const GIB = 1024 ** 3;

describe("defaultEvalConcurrency", () => {
  it("fits within both the 4-CPU taskset budget and the 2/3-RAM 5-GiB-per-agent slice cap", () => {
    expect(defaultEvalConcurrency(16, 33.5 * GIB)).toBe(4);
    expect(defaultEvalConcurrency(32, 64 * GIB)).toBe(8);
    expect(defaultEvalConcurrency(8, 16 * GIB)).toBe(2);
    expect(defaultEvalConcurrency(4, 8 * GIB)).toBe(1);
  });

  it("clamps to the tighter resource and never drops below 1", () => {
    // Plenty of CPUs, tight RAM (12 GiB -> 8 GiB slice -> 1 × 5 GiB agent).
    expect(defaultEvalConcurrency(16, 12 * GIB)).toBe(1);
    // Plenty of RAM, few CPUs (8 CPUs -> 2 × 4-CPU agents).
    expect(defaultEvalConcurrency(8, 64 * GIB)).toBe(2);
    // Tiny box still allows 1 agent.
    expect(defaultEvalConcurrency(2, 4 * GIB)).toBe(1);
  });
});
