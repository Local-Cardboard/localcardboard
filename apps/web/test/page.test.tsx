import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import Home from "../app/page";

async function render(params: Record<string, string> = {}) {
  return renderToStaticMarkup(await Home({ searchParams: Promise.resolve(params) }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("shows sample prices without a configured API even for a live URL", async () => {
  vi.stubEnv("API_BASE_URL", undefined);
  const html = await render({ mode: "live" });
  expect(html).toContain("Lantern Games — $1.50");
  expect(html).toContain("Spire Cards — Price unknown");
  expect(html).not.toContain("Switch to live API");
});

it("keeps mock searches offline and preserves the query when switching", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const html = await render({ mode: "mock", q: "strike" });
  expect(request).not.toHaveBeenCalled();
  expect(html).toContain("Lightning Strike");
  expect(html).toContain("mode=live&amp;q=strike");
  expect(html).not.toContain("Lantern Games");
});

it("searches the configured API and shows its shops and warnings", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const request = vi.fn().mockResolvedValue(
    Response.json({
      ok: true,
      total: 1,
      leftOut: 1,
      cards: [
        {
          name: "Fire",
          cardKey: "fire",
          printing: { scryfallId: "print", setCode: "apc", collectorNumber: "128" },
          shops: [{ slug: "test", name: "Test Shop", lowestShopPrice: "2.50" }],
        },
      ],
      warnings: [{ text: "extra", reason: "Skipped term", span: { start: 5 } }],
    }),
  );
  vi.stubGlobal("fetch", request);
  const html = await render({ q: "Fire & Ice" });
  expect(request.mock.calls[0]?.[0].href).toBe("https://example.test/api/search?q=Fire+%26+Ice");
  expect(html).toContain("APC #128");
  expect(html).toContain("Fire+%26+Ice+include%3Aunstocked");
  expect(html).toContain("Test Shop — $2.50");
  expect(html).toContain("Skipped term");
});

it("keeps failed searches editable without substituting mock prices", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const html = await render({ q: "Fire" });
  expect(html).toContain("Live search is unavailable");
  expect(html).toContain('value="Fire"');
  expect(html).not.toContain("Lantern Games");
});
