import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

/** Opens a page that asks for data. `restore` brings it back after the player left it. */
async function open() {
  const page = new EventTarget();
  const reload = vi.fn();
  vi.stubGlobal("window", page);
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("location", { reload });
  const { request, requestAgain } = await import("../app/request");
  const restore = () =>
    page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  const fetches = vi.fn();
  vi.stubGlobal("fetch", fetches);
  return { request, requestAgain, reload, restore, fetches };
}

// Safari drops the card window's requests when the player leaves, and can still bring the page back.
it("loads a restored page again only if a request was cut off", async () => {
  const { request, reload, restore, fetches } = await open();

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

it("keeps bfcache restores fast once a dropped request recovers or its caller aborts", async () => {
  const { request, requestAgain, reload, restore, fetches } = await open();

  // Transient drop followed by a clean retry clears the failure.
  fetches.mockRejectedValueOnce(new TypeError("Load failed"));
  await expect(request("/shop-contacts?mode=live")).rejects.toThrow("Load failed");
  fetches.mockResolvedValueOnce(
    Response.json({ lantern: { phone: "555-0100", address: "1 Main" } }),
  );
  expect(await requestAgain("/shop-contacts?mode=live", new AbortController().signal)).toEqual({
    lantern: { phone: "555-0100", address: "1 Main" },
  });
  restore();
  expect(reload).not.toHaveBeenCalled();

  // Transient drop followed by caller cleanup (e.g. closing the card modal) clears the failure.
  const stop = new AbortController();
  fetches.mockRejectedValueOnce(new TypeError("Load failed"));
  await expect(request("/card-details?card=bolt", stop.signal)).rejects.toThrow("Load failed");
  stop.abort();
  restore();
  expect(reload).not.toHaveBeenCalled();
});

it("clears a dropped prefetched card request from bfcache tracking when the failed modal closes", async () => {
  const { reload, restore, fetches } = await open();
  vi.stubGlobal("document", {});
  vi.stubGlobal("location", { href: "https://web.test/?q=bolt", reload });
  const { cardDetailsParamsFromHref, fetchCardDetails, prefetchCardDetails } =
    await import("../app/card-details/cache");

  fetches.mockRejectedValueOnce(new TypeError("Load failed"));
  const params = cardDetailsParamsFromHref("/?q=bolt&mode=live&card=bolt&printing=a")!;
  prefetchCardDetails(params);

  const consumerStop = new AbortController();
  const reply = await fetchCardDetails(params, { signal: consumerStop.signal });
  expect(reply).toEqual({ status: "failed" });

  // While the failed modal stays open, bfcache restore still reloads to recover the lost card.
  restore();
  expect(reload).toHaveBeenCalledTimes(1);

  // Closing the failed modal aborts the consumer signal and clears the lost entry.
  consumerStop.abort();
  restore();
  expect(reload).toHaveBeenCalledTimes(1);
});
