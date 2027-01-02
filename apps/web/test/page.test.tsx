import { readFileSync } from "node:fs";
import { startTransition, use, useState } from "react";
import { renderToReadableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import NotFound from "../app/not-found";
import Home from "../app/page";
import { RefusalAlert, SearchShell, ShellSearchBar } from "../app/search-refusal";
import { Wait } from "../app/wait";
import { askApi } from "./ask-api";
import { draw, found } from "./tiny-browser";

async function render(params: Record<string, string> = {}) {
  const stream = await renderToReadableStream(
    await Home({ searchParams: Promise.resolve(params) }),
  );
  await stream.allReady;
  return new Response(stream).text();
}

// What a player reads, with each element's text set apart and React stream comments omitted.
const text = (html: string) =>
  html
    .replace(/<!--.*?-->/gs, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ");

// Each link's address and name.
const linksIn = (html: string) =>
  [...html.matchAll(/<a href="([^"]*)"[^>]*>(.*?)<\/a>/g)].map(([, href, name]) => ({
    to: new URL(href!.replaceAll("&amp;", "&"), "https://web.test"),
    name: text(name!).trim(),
  }));

const requestHeaders = vi.hoisted(() => vi.fn<() => Promise<Headers>>());
vi.mock("next/headers", () => ({ headers: requestHeaders }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("shows sample prices without a configured API even for a live URL", async () => {
  vi.stubEnv("API_BASE_URL", undefined);
  const html = await render({ mode: "live" });
  expect(text(html)).toContain("Lantern Games $1.50");
  expect(text(html)).toContain("Spire Cards $— Price unknown");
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
          printing: {
            scryfallId: "print",
            setCode: "apc",
            collectorNumber: "128",
            images: [{ face: 0, name: "Fire", urls: { grid: "/images/fire.webp?v=2" } }],
          },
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
  // The tile opens the pictured printing over the same search.
  expect(html).toContain("q=Fire+%26+Ice&amp;mode=live&amp;card=fire&amp;printing=print");
  expect(html).toContain("include%3Aunstocked+Fire+%26+Ice");
  expect(text(html)).toContain("Test Shop $2.50");
  expect(html).toContain('src="https://example.test/images/fire.webp?v=2"');
  expect(html).toContain("Skipped term");
});

// The link adds 18 characters to a search, and the API counts an emoji as one.
it("counts matches out of stock, and links to them when the API takes that search", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const reply = { ok: true, total: 0, leftOut: 3, cards: [], warnings: [] };
  vi.stubGlobal("fetch", async () => Response.json(reply));
  const counted = "3 matches with no matching copies reported";
  const searches = [4, 982, 983, 1000].flatMap((size) => ["x".repeat(size), "🔥".repeat(size)]);
  const linked: string[] = [];
  for (const q of searches) {
    const html = await render({ q });
    expect(text(html)).toContain(counted);
    for (const { to, name } of linksIn(html))
      if (name === `Show ${counted}`) linked.push(to.searchParams.get("q")!);
  }
  const wider = searches.map((q) => `include:unstocked ${q}`);
  const taken = askApi("search/reader", "input.filter((q) => api.readSearch(q).ok)", wider);
  expect(linked).toEqual(taken);
});

it("leads back to search from an address with no page", () => {
  const links = linksIn(renderToStaticMarkup(<NotFound />));
  expect(links.map(({ to, name }) => [to.pathname, name])).toEqual([["/", "Search for cards"]]);
});

it("keeps failed searches editable without substituting mock prices", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  const html = await render({ q: "Fire" });
  expect(html).toContain("Live search is unavailable");
  expect(html).toContain('value="Fire"');
  expect(html).not.toContain("Lantern Games");
});

/** One search result, as the API sends it. */
const LIGHTNING_BOLT = {
  name: "Lightning Bolt",
  cardKey: "bolt",
  printing: { scryfallId: "print", setCode: "m11", collectorNumber: "149", images: [] },
  shops: [{ slug: "test", name: "Test Shop", lowestShopPrice: "1.25" }],
};

it("streams the search shell before the API responds", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  let answer!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    ),
  );
  const stream = await renderToReadableStream(
    await Home({ searchParams: Promise.resolve({ q: "Lightning Bolt" }) }),
  );
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let shell = "";
  while (!shell.includes("Searching…")) {
    const chunk = await reader.read();
    expect(chunk.done).toBe(false);
    shell += decoder.decode(chunk.value, { stream: true });
  }
  expect(shell).toContain('role="search"');
  expect(shell).toContain('value="Lightning Bolt"');
  expect(shell).toContain('role="status"');
  expect(text(shell)).toContain("Searching…");
  expect(text(shell)).toContain("Switch to mock data");
  expect(shell).not.toContain("Test Shop");

  answer(
    Response.json({
      ok: true,
      total: 1,
      leftOut: 0,
      cards: [LIGHTNING_BOLT],
      warnings: [],
    }),
  );
  let rest = "";
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    rest += decoder.decode(next.value, { stream: true });
  }
  rest += decoder.decode();
  expect(text(rest)).toContain("Test Shop $1.25");
  expect(rest).toContain("M11 #149");
});

// React's streaming script keeps late content hidden until 300 ms after the first paint.
it("sends quick results with the page instead of streaming them in", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  for (const [reply, shown] of [
    [{ ok: true, total: 1, leftOut: 0, cards: [LIGHTNING_BOLT], warnings: [] }, "Test Shop $1.25"],
    [{ ok: false, message: "Close the bracket", warnings: [] }, "Close the bracket"],
  ] as const) {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise((answer) => setTimeout(answer, 10, Response.json(reply)))),
    );
    // Read right away, as a browser does. Waiting for the whole page would hide any streaming.
    const page = await Home({ searchParams: Promise.resolve({ q: "Lightning Bolt" }) });
    const html = await new Response(await renderToReadableStream(page)).text();
    expect(text(html)).toContain(shown);
    expect(html).not.toContain("Searching…");
    // Streamed content arrives in a hidden block that a script moves into place.
    expect(html).not.toMatch(/<div hidden id="S:|\$RC\(/);
  }
});

// Closing a card renders the page again, and its search can take longer than the first one did.
it("keeps the results on screen while the page is rendered again", async () => {
  let again!: (ready: boolean, results: Promise<string>) => void;
  function Results({ results }: { results: Promise<string> }) {
    return <p>{use(results)}</p>;
  }
  const quick = { ready: true, results: Promise.resolve("Test Shop") };
  function Page() {
    const [shown, show] = useState(quick);
    again = (ready, results) => startTransition(() => show({ ready, results }));
    return (
      <Wait ready={shown.ready} fallback={<p role="status">Searching…</p>}>
        <Results results={shown.results} />
      </Wait>
    );
  }
  const mounted = await draw(<Page />);
  try {
    const first = mounted.page.all().find((node) => node.tagName === "P");
    expect(mounted.page.textContent).toBe("Test Shop");
    let answer!: (results: string) => void;
    again(false, new Promise((resolve) => (answer = resolve)));
    await mounted.wait(400);
    expect(mounted.page.textContent).toBe("Test Shop");
    answer("Other Shop");
    await mounted.wait(400);
    expect(mounted.page.textContent).toBe("Other Shop");
    expect(mounted.page.all().find((node) => node.tagName === "P")).toBe(first);
  } finally {
    await mounted.close();
  }
});

it("shows a shared card without waiting for a shop list that never comes", async () => {
  vi.stubEnv("API_BASE_URL", "https://stuck-shops.test");
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: URL) => {
      asked.push(url.pathname);
      if (url.pathname === "/api/shops") return new Promise(() => {});
      return Promise.resolve(
        Response.json({ ok: false, message: "No such card" }, { status: 404 }),
      );
    }),
  );
  const page = await Home({ searchParams: Promise.resolve({ q: "bolt", card: "bolt" }) });
  const html = await new Response(await renderToReadableStream(page)).text();
  expect(asked).toContain("/api/shops");
  expect(text(html)).toContain("No such card");
  expect(html).not.toContain("Searching…");
});

it("explains a search that can't run beside the search bar", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const reply = { ok: false, refusal: "unpaired-bracket", message: "Close the bracket" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...reply, warnings: [] })));
  const html = await render({ q: "(t:elf" });
  expect(html).toMatch(/<p id="[^"]+" role="alert">Close the bracket<\/p>/);

  // Once hydrated, the streamed alert marks the search input invalid and links its description.
  const mounted = await draw(
    <SearchShell>
      <ShellSearchBar
        action="/"
        query="(t:elf"
        keep={{ mode: "live" }}
        alert={<RefusalAlert message="Close the bracket" />}
      />
    </SearchShell>,
  );
  const attrs = (node: { props: unknown }) => node.props as Record<string, unknown>;
  try {
    const searchInput = mounted.page
      .all()
      .find((node) => node.tagName === "INPUT" && attrs(node).type === "search")!;
    const alert = mounted.page
      .all()
      .find((node) => node.tagName === "P" && attrs(node).role === "alert")!;
    expect(alert.textContent).toBe("Close the bracket");
    expect(attrs(alert).id).toBeTruthy();
    expect(attrs(searchInput)["aria-invalid"]).toBe(true);
    expect(attrs(searchInput)["aria-describedby"]).toBe(attrs(alert).id);
  } finally {
    await mounted.close();
  }

  // Without a refusal alert, the search bar keeps its normal ARIA attributes.
  const valid = await draw(
    <SearchShell>
      <ShellSearchBar action="/" query="Bolt" keep={{ mode: "live" }} alert={null} />
    </SearchShell>,
  );
  try {
    const searchInput = valid.page
      .all()
      .find((node) => node.tagName === "INPUT" && attrs(node).type === "search")!;
    expect(attrs(searchInput)["aria-invalid"]).toBeUndefined();
    expect(attrs(searchInput)["aria-describedby"]).toBeUndefined();
  } finally {
    await valid.close();
  }
});

// A visitor's address may go only to an API on the same machine, and only once turned on.
it.each([
  ["cloudflare-tunnel", "http://127.0.0.1:3000", "192.0.2.1"],
  ["cloudflare-tunnel", "http://[::1]:3000", "192.0.2.1"],
  ["cloudflare-tunnel", "https://example.test", undefined],
  ["cloudflare-tunnel", "http://127.0.0.1.example.test", undefined],
  ["", "http://127.0.0.1:3000", undefined],
  ["another", "http://127.0.0.1:3000", undefined],
])("with the source %j, tells the API at %s the address %s", async (source, origin, sent) => {
  vi.stubEnv("LCB_SEARCH_CLIENT_SOURCE", source);
  vi.stubEnv("API_BASE_URL", origin);
  requestHeaders.mockResolvedValue(new Headers({ "CF-Connecting-IP": "192.0.2.1" }));
  const request = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", request);
  expect(await render({ q: "Fire" })).not.toContain("192.0.2.1");
  const [url, init] = request.mock.calls[0]!;
  const outgoing = new Request(url, init);
  expect(outgoing.headers.get("CF-Connecting-IP") ?? undefined).toBe(sent);
  expect(outgoing.redirect).toBe(sent ? "error" : "follow");
  expect(outgoing.url).not.toContain("192.0.2.1");
});

it("skips the default Lightning Bolt search on a shared card link and loads the card on the server", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const urls = {
    thumb: "/t.webp",
    grid: "/g.webp",
    display: "https://pictures.test/display/bolt.webp?1",
  };
  const images = [{ face: 0, name: "Lightning Bolt", urls }];
  const { details } = found("p1", [], { setCode: "clu", collectorNumber: "141", images });
  const request = vi.fn(async (url: URL) => {
    if (url.pathname === "/api/cards/bolt") return Response.json({ ok: true, ...details });
    return Response.json({ ok: true, shops: [] });
  });
  vi.stubGlobal("fetch", request);
  const html = await render({ card: "bolt", printing: "p1" });
  const paths = request.mock.calls.map(([url]) => new URL(url).pathname);
  expect(paths).not.toContain("/api/search");
  expect(paths).toContain("/api/cards/bolt");
  expect(html).not.toContain("CLU #141");
  // The browser connects to the picture hosts, preloads 2x/3x, and paints the SSR hero before JS runs.
  expect(html).toContain('<link rel="preconnect" href="https://pictures.test"/>');
  expect(html).toContain(
    'imageSrcSet="https://example.test/g.webp 2x, https://pictures.test/display/bolt.webp?1 3x"',
  );
  expect(html).toContain('<img src="https://example.test/g.webp"');
});

it("connects to no picture host without a shared card's picture", async () => {
  vi.stubEnv("API_BASE_URL", undefined);
  const sample = await render({ card: "bolt" });
  expect(sample).not.toContain("preconnect");
  expect(await render({ q: "lightning" })).not.toContain("preconnect");
});

it("preconnects and preloads responsive grid images for live search results", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const cards = Array.from({ length: 14 }, (_, i) => ({
    name: `Creature ${i}`,
    cardKey: `card-${i}`,
    printing: {
      scryfallId: `print-${i}`,
      setCode: "m11",
      collectorNumber: String(i + 1),
      images: [
        {
          face: 0,
          name: `Creature ${i}`,
          urls: {
            thumb: `https://pictures.test/thumb/${i}.webp`,
            grid: `https://pictures.test/grid/${i}.webp`,
            display: `https://pictures.test/display/${i}.webp`,
          },
        },
      ],
    },
    shops: [],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ ok: true, total: 14, leftOut: 0, cards })),
  );
  const html = await render({ q: "t:creature" });
  expect(html).toContain('<link rel="preconnect" href="https://pictures.test"/>');
  expect(html).toContain('<link rel="dns-prefetch" href="https://pictures.test"/>');
  expect(html).toContain(
    'srcSet="https://pictures.test/thumb/0.webp 1x, https://pictures.test/grid/0.webp 1.5x"',
  );
  expect(html).toContain('width="146" height="204"');
  // Tiles 2..11 get media-gated preloads for wider viewports; tiles 12+ stay purely lazy.
  expect(html).toContain(
    '<link rel="preload" as="image" media="(min-width: 30rem)" imageSrcSet="https://pictures.test/thumb/2.webp 1x, https://pictures.test/grid/2.webp 1.5x"/>',
  );
  expect(html).toContain(
    '<link rel="preload" as="image" media="(min-width: 44rem)" imageSrcSet="https://pictures.test/thumb/4.webp 1x, https://pictures.test/grid/4.webp 1.5x"/>',
  );
  expect(html).toContain(
    '<link rel="preload" as="image" media="(min-width: 58rem)" imageSrcSet="https://pictures.test/thumb/6.webp 1x, https://pictures.test/grid/6.webp 1.5x"/>',
  );
  expect(html).toContain(
    '<link rel="preload" as="image" media="(min-width: 72rem)" imageSrcSet="https://pictures.test/thumb/8.webp 1x, https://pictures.test/grid/8.webp 1.5x"/>',
  );
  expect(html).toContain(
    '<link rel="preload" as="image" media="(min-width: 86rem)" imageSrcSet="https://pictures.test/thumb/11.webp 1x, https://pictures.test/grid/11.webp 1.5x"/>',
  );
  expect(html).not.toContain('imageSrcSet="https://pictures.test/thumb/12.webp');
});

it("deprioritizes hidden background grid tiles and deduplicates preconnect when a shared card modal is open", async () => {
  vi.stubEnv("API_BASE_URL", "https://example.test");
  const urls = (id: string) => ({
    thumb: `https://pictures.test/thumb/${id}.webp`,
    grid: `https://pictures.test/grid/${id}.webp`,
    display: `https://pictures.test/display/${id}.webp`,
  });
  const { details } = found("p0", [], {
    setCode: "clu",
    collectorNumber: "141",
    images: [{ face: 0, name: "Bolt", urls: urls("p0") }],
  });
  const cards = Array.from({ length: 4 }, (_, i) => ({
    name: `Bolt ${i}`,
    cardKey: `bolt-${i}`,
    printing: {
      scryfallId: `p${i}`,
      setCode: "clu",
      collectorNumber: String(i + 1),
      images: [{ face: 0, name: `Bolt ${i}`, urls: urls(`p${i}`) }],
    },
    shops: [],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL) => {
      if (url.pathname === "/api/search") {
        return Response.json({ ok: true, total: 4, leftOut: 0, cards });
      }
      if (url.pathname === "/api/cards/bolt-0") return Response.json({ ok: true, ...details });
      return Response.json({ ok: true, shops: [] });
    }),
  );
  const html = await render({ q: "bolt", card: "bolt-0", printing: "p0" });
  expect(html.match(/rel="preconnect" href="https:\/\/pictures\.test"/g)).toHaveLength(1);
  // Only the visible modal card (hoisted 2x/3x preload + SSR hero img) gets high priority; hidden
  // background tiles stay lazy and low.
  expect(html).toContain(
    '<link rel="preload" as="image" imageSrcSet="https://pictures.test/grid/p0.webp 2x, https://pictures.test/display/p0.webp 3x" fetchPriority="high"/>',
  );
  expect(html).toContain(
    '<img src="https://pictures.test/grid/p0.webp" srcSet="https://pictures.test/grid/p0.webp 2x, https://pictures.test/display/p0.webp 3x" fetchPriority="high"',
  );
  expect(html.match(/fetchPriority="high"/g)).toHaveLength(2);
  expect(html).not.toContain('loading="eager"');
  expect(html).not.toContain('media="(min-width:');
  expect(html.match(/loading="lazy" decoding="async" fetchPriority="low"/g)).toHaveLength(4);
});

it("stacks the SSR card hero above isolated result tile articles in CSS", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const ssrRule = /\[data-ssr-card\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  expect(ssrRule).toContain("position: fixed");
  const ssrZ = Number(/z-index:\s*(\d+)/.exec(ssrRule)?.[1] ?? "0");
  const tileButtonRule = /\[data-tile-fallback\]\s+button\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const tileZ = Number(/z-index:\s*(\d+)/.exec(tileButtonRule)?.[1] ?? "0");
  expect(ssrZ).toBeGreaterThan(tileZ);
});
