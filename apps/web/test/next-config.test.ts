import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a page", () => {
  it("doesn't name the web framework in its headers (#927)", async () => {
    // Loading the config fills in an unset address from a file on this machine.
    vi.stubEnv("API_BASE_URL", "http://127.0.0.1:1");
    const { default: config } = await import("../next.config");
    expect(config.poweredByHeader).toBe(false);
  });
});
