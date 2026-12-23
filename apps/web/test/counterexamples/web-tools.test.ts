// A law the website should keep and doesn't yet. The test states the right behaviour, so it turns
// red when someone fixes it. Then drop its `.fails`.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, onTestFinished, vi } from "vitest";
import Home from "../../app/page";
import { askApi } from "../ask-api";

// A search can have 1,000 characters, and the link to matches nobody has in stock adds 18. A page
// without that link is right too.
it.fails("links only to searches the API takes", async () => {
  const query = "bolt ".repeat(198).trim();
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  vi.stubEnv("API_BASE_URL", "https://api.test");
  const reply = { ok: true, total: 0, leftOut: 3, cards: [], warnings: [] };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(reply)));
  const html = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({ q: query }) }));
  const linked = [...html.matchAll(/href="([^"]*)"/g)].flatMap(([, href]) => {
    const { searchParams } = new URL(href!.replaceAll("&amp;", "&"), "https://web.test");
    return searchParams.get("q") ?? [];
  });
  const refused = "input.filter((text) => !api.readSearch(text).ok)";
  expect(askApi("search/reader", refused, [query, ...linked])).toEqual([]);
});
