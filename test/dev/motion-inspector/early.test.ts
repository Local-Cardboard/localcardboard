import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { earlyScript, PAGE_LOAD_KEY } from "@/dev/motion-inspector/early";

describe("the early script's page-load flag (#274)", () => {
  let session: Map<string, string>;
  let win: Record<string, unknown>;
  beforeEach(() => {
    session = new Map();
    win = {};
    class FakeObserver {
      observe() {}
    }
    vi.stubGlobal("sessionStorage", {
      getItem: (k: string) => session.get(k) ?? null,
      removeItem: (k: string) => void session.delete(k),
    });
    vi.stubGlobal("window", win);
    vi.stubGlobal("MutationObserver", FakeObserver);
    vi.stubGlobal("document", { addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal("performance", { now: () => 1 });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-10T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("starts a take for a flag set a moment ago", () => {
    session.set(PAGE_LOAD_KEY, JSON.stringify({ speed: 1, at: Date.now() - 1000 }));
    earlyScript();
    expect(win.__motionInspectorEarly).toBeDefined();
  });

  it("ignores a stale flag and clears it", () => {
    session.set(PAGE_LOAD_KEY, JSON.stringify({ speed: 1, at: Date.now() - 60_000 }));
    earlyScript();
    expect(win.__motionInspectorEarly).toBeUndefined();
    expect(session.has(PAGE_LOAD_KEY)).toBe(false);
  });

  it("ignores a flag with no time and clears it", () => {
    session.set(PAGE_LOAD_KEY, JSON.stringify({ speed: 1 }));
    earlyScript();
    expect(win.__motionInspectorEarly).toBeUndefined();
    expect(session.has(PAGE_LOAD_KEY)).toBe(false);
  });

  it("ignores a flag stamped in the future", () => {
    session.set(PAGE_LOAD_KEY, JSON.stringify({ speed: 1, at: Date.now() + 60_000 }));
    earlyScript();
    expect(win.__motionInspectorEarly).toBeUndefined();
    expect(session.has(PAGE_LOAD_KEY)).toBe(false);
  });
});
