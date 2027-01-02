import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const API = "https://api.test";
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="5"/></svg>';
const IMMUTABLE = "public, max-age=31536000, immutable";

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ file: string }> },
) => Promise<Response>;

let GET: Handler;
let HEAD: Handler;
let api: ReturnType<typeof vi.fn>;

function svgResponse(
  body: string | null = SVG,
  {
    status = 200,
    etag = '"0123abcd"',
    cacheControl = IMMUTABLE,
    contentType = "image/svg+xml",
  } = {},
) {
  const headers: Record<string, string> = { "Cache-Control": cacheControl };
  if (contentType) headers["Content-Type"] = contentType;
  if (etag) headers.ETag = etag;
  return new Response(body, { status, headers });
}

async function ask(
  file: string,
  query = "",
  { method = "GET", headers = {} as Record<string, string> } = {},
) {
  const handler = method === "HEAD" ? HEAD : GET;
  const url = `https://web.test/api/set-symbols/${file}${query ? `?${query}` : ""}`;
  return handler(new NextRequest(url, { method, headers }), {
    params: Promise.resolve({ file }),
  });
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubEnv("API_BASE_URL", API);
  api = vi.fn();
  vi.stubGlobal("fetch", api);
  const route = await import("../app/api/set-symbols/[file]/route");
  GET = route.GET;
  HEAD = route.HEAD;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("proxies versioned SVGs with security headers, caches them in memory, and answers 304", async () => {
  api.mockResolvedValueOnce(svgResponse());

  const first = await ask("clu.svg", "v=0123abcd");
  expect(first.status).toBe(200);
  expect(await first.text()).toBe(SVG);
  expect(first.headers.get("Content-Type")).toBe("image/svg+xml");
  expect(first.headers.get("Content-Security-Policy")).toBe(
    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  );
  expect(first.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(first.headers.get("Cache-Control")).toBe(IMMUTABLE);
  expect(first.headers.get("ETag")).toBe('"0123abcd"');
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0]?.[0].href).toBe(`${API}/api/set-symbols/clu.svg?v=0123abcd`);

  // Second request hits the in-memory cache without calling upstream.
  const warm = await ask("clu.svg", "v=0123abcd");
  expect(warm.status).toBe(200);
  expect(await warm.text()).toBe(SVG);
  expect(api).toHaveBeenCalledTimes(1);

  // HEAD on warm cache returns headers without a body.
  const head = await ask("clu.svg", "v=0123abcd", { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect(head.headers.get("Cache-Control")).toBe(IMMUTABLE);
  expect(api).toHaveBeenCalledTimes(1);

  // Matching If-None-Match (strong, weak, list, or wildcard) returns 304 from cache.
  for (const inm of ['"0123abcd"', 'W/"0123abcd"', '"other", "0123abcd"', "*"]) {
    const notMod = await ask("clu.svg", "v=0123abcd", { headers: { "If-None-Match": inm } });
    expect(notMod.status, inm).toBe(304);
    expect(notMod.headers.get("ETag")).toBe('"0123abcd"');
    expect(notMod.headers.get("Cache-Control")).toBe(IMMUTABLE);
  }
  expect(api).toHaveBeenCalledTimes(1);
});

it("does not immutably cache unversioned or stale-version replies", async () => {
  api.mockResolvedValueOnce(svgResponse(SVG, { cacheControl: "no-cache", etag: '"newver99"' }));
  api.mockResolvedValueOnce(svgResponse(SVG, { cacheControl: "no-cache", etag: '"newver99"' }));

  const first = await ask("clu.svg", "v=stale123");
  expect(first.status).toBe(200);
  expect(first.headers.get("Cache-Control")).toBe("no-cache");

  const second = await ask("clu.svg", "v=stale123");
  expect(second.status).toBe(200);
  expect(second.headers.get("Cache-Control")).toBe("no-cache");
  expect(api).toHaveBeenCalledTimes(2);
});

it("rejects invalid filenames with 404 without calling the API", async () => {
  for (const bad of ["../etc/passwd", "CLU.svg", "clu.png", "a/b.svg", ".svg", "clu.svg.bak"]) {
    const res = await ask(bad);
    expect(res.status, bad).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  }
  expect(api).not.toHaveBeenCalled();
});

it("handles upstream 304, 404, 503, non-SVG payloads, dropped sockets, and timeouts cleanly", async () => {
  // Upstream 304
  api.mockResolvedValueOnce(
    new Response(null, { status: 304, headers: { ETag: '"abc"', "Cache-Control": IMMUTABLE } }),
  );
  const notMod = await ask("drc.svg", "v=abc", { headers: { "If-None-Match": '"abc"' } });
  expect(notMod.status).toBe(304);
  expect(notMod.headers.get("ETag")).toBe('"abc"');

  // Upstream 404
  api.mockResolvedValueOnce(Response.json({ ok: false, refusal: "not-found" }, { status: 404 }));
  expect((await ask("missing.svg", "v=abc")).status).toBe(404);

  // Upstream 503 forwards Retry-After
  api.mockResolvedValueOnce(
    Response.json({ ok: false, refusal: "busy" }, { status: 503, headers: { "Retry-After": "2" } }),
  );
  const busy = await ask("busy.svg", "v=abc");
  expect(busy.status).toBe(503);
  expect(busy.headers.get("Retry-After")).toBe("2");

  // Non-SVG content type -> 502
  api.mockResolvedValueOnce(
    new Response("<html>oops</html>", { headers: { "Content-Type": "text/html" } }),
  );
  expect((await ask("html.svg", "v=abc")).status).toBe(502);

  // Dropped connection -> 502
  api.mockRejectedValueOnce(new TypeError("fetch failed"));
  expect((await ask("drop.svg", "v=abc")).status).toBe(502);

  // Timeout -> 504
  api.mockRejectedValueOnce(new DOMException("timed out", "TimeoutError"));
  expect((await ask("slow.svg", "v=abc")).status).toBe(504);

  // Missing API_BASE_URL -> 503
  vi.stubEnv("API_BASE_URL", "");
  expect((await ask("clu.svg", "v=abc")).status).toBe(503);
});

it("gates Accept-Encoding: identity on loopback API origins and separates cache by origin", async () => {
  api.mockResolvedValueOnce(svgResponse('<svg id="a"/>'));
  const remoteRes = await ask("lea.svg", "v=11111111");
  expect(await remoteRes.text()).toBe('<svg id="a"/>');
  const remoteReq = new Request(api.mock.calls[0]![0], api.mock.calls[0]![1]);
  expect(remoteReq.headers.get("Accept-Encoding")).toBeNull();

  vi.stubEnv("API_BASE_URL", "http://127.0.0.1:3000");
  api.mockResolvedValueOnce(svgResponse('<svg id="b"/>'));
  const localRes = await ask("lea.svg", "v=11111111");
  expect(await localRes.text()).toBe('<svg id="b"/>');
  const localReq = new Request(api.mock.calls[1]![0], api.mock.calls[1]![1]);
  expect(localReq.headers.get("Accept-Encoding")).toBe("identity");
});
