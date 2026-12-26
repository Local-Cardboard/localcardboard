import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const shop = {
  slug: "lantern",
  street: "1 Main St",
  city: "Tulsa",
  state: "OK",
  postalCode: "74103",
};
const list = (phone: string) => Response.json({ ok: true, shops: [{ ...shop, phone }] });
const refused = () => Response.json({ ok: false, refusal: "timed-out" }, { status: 503 });

let api: ReturnType<typeof vi.fn<() => Promise<Response>>>;
let askResponse: (mode?: string) => Promise<Response>;
let ask: (mode?: string) => Promise<Record<string, { phone: string }>>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["performance"] });
  vi.stubEnv("API_BASE_URL", "https://api.test");
  api = vi.fn();
  vi.stubGlobal("fetch", api);
  vi.resetModules();
  const { GET } = await import("../app/shop-contacts/route");
  askResponse = (mode = "live") =>
    GET(new NextRequest(`https://web.test/shop-contacts?mode=${mode}`));
  ask = async (mode = "live") => (await askResponse(mode)).json();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("asks once for cards opened together, and shows a new phone number after a minute", async () => {
  // The reply takes 5 seconds. The minute still counts from the request.
  let reply!: (response: Response) => void;
  api.mockReturnValueOnce(new Promise((resolve) => (reply = resolve)));
  const together = [ask(), ask(), ask()];
  vi.advanceTimersByTime(5_000);
  reply(list("old"));
  for (const contacts of await Promise.all(together)) expect(contacts.lantern?.phone).toBe("old");

  api.mockImplementation(async () => list("new"));
  vi.advanceTimersByTime(54_999);
  expect((await ask()).lantern?.phone).toBe("old");
  expect(api).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect((await ask()).lantern?.phone).toBe("new");
  expect(api).toHaveBeenCalledTimes(2);
});

it("caches non-empty contacts privately for up to 60s and never caches failures", async () => {
  api.mockResolvedValueOnce(list("live"));
  const fresh = await askResponse("live");
  expect(fresh.headers.get("cache-control")).toBe("private, max-age=60");

  vi.advanceTimersByTime(20_000);
  const warm = await askResponse("live");
  expect(warm.headers.get("cache-control")).toBe("private, max-age=40");

  const mock = await askResponse("mock");
  expect(mock.headers.get("cache-control")).toBe("private, max-age=60");

  vi.advanceTimersByTime(45_000);
  api.mockResolvedValueOnce(refused());
  const failed = await askResponse("live");
  expect(failed.headers.get("cache-control")).toBe("no-store");
});

it.each([
  ["an error", async () => refused()],
  ["an empty list", async () => Response.json({ ok: true, shops: [] })],
  ["a lost connection", () => Promise.reject(new Error("offline"))],
])("asks again after %s", async (_, bad) => {
  api.mockImplementationOnce(bad);
  expect(await ask()).toEqual({});
  api.mockResolvedValueOnce(list("new"));
  expect((await ask()).lantern?.phone).toBe("new");
});

it("never mixes the sample contacts with the live ones", async () => {
  api.mockResolvedValueOnce(list("live"));
  const sample = await ask("mock");
  expect(api).not.toHaveBeenCalled();
  expect((await ask()).lantern?.phone).toBe("live");
  expect(await ask("mock")).toEqual(sample);
});
