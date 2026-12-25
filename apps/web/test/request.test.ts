import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

// Safari drops the card window's requests when the player leaves, and can still bring the page back.
it("loads a restored page again only if a request was cut off", async () => {
  const page = new EventTarget();
  const reload = vi.fn();
  vi.stubGlobal("window", page);
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("location", { reload });
  const { request } = await import("../app/request");
  const restore = () =>
    page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  const fetches = vi.fn();
  vi.stubGlobal("fetch", fetches);

  fetches.mockResolvedValueOnce(Response.json({ ok: 1 }));
  expect(await request("/card-details")).toEqual({ ok: 1 });
  const stop = new AbortController();
  stop.abort();
  fetches.mockRejectedValueOnce(stop.signal.reason);
  await expect(request("/card-details", stop.signal)).rejects.toThrow();
  restore();
  expect(reload).not.toHaveBeenCalled();

  let cut: (reason: Error) => void = () => {};
  fetches.mockReturnValueOnce(new Promise((_, reject) => (cut = reject)));
  const waiting = request("/shop-contacts");
  restore();
  expect(reload).toHaveBeenCalledTimes(1);
  cut(new TypeError("Load failed"));
  await expect(waiting).rejects.toThrow("Load failed");
  restore();
  expect(reload).toHaveBeenCalledTimes(2);
});
