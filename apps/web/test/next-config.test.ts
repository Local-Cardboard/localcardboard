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

  it("lets the player's own browser keep the results, but no shared cache or other page", async () => {
    vi.stubEnv("API_BASE_URL", "http://127.0.0.1:1");
    const { default: config } = await import("../next.config");
    expect(await config.headers?.()).toEqual([
      { source: "/", headers: [{ key: "Cache-Control", value: "private, no-cache" }] },
      {
        source: "/card-symbols/:file",
        headers: [{ key: "Cache-Control", value: "public, max-age=604800" }],
      },
    ]);
  });
});
