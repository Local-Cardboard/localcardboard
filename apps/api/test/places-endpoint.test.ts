import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/places/route";
import type { PlacesResponse } from "@/lib/contract";
import { placesCheck } from "@/lib/health/places";
import { inContract } from "./contract-check";
import { OWASSO, startPhoton, TULSA_ZIP } from "./photon-server";

const butler = { name: "Butler", state: "OK", lat: 35.6381, lng: -99.186 };
let photon: Awaited<ReturnType<typeof startPhoton>>;

beforeEach(async () => {
  photon = await startPhoton({
    Owas: [{ ...OWASSO, county: "Tulsa County" }],
    "74104": [TULSA_ZIP],
    Butler: [
      { ...butler, county: "Custer County" },
      { ...butler, county: "Delaware County", lat: 36.5, lng: -94.7 },
      { ...butler, state: "MO", county: "Bates County" },
    ],
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await photon.stop();
});

async function send(body: string, status = 200, query = "") {
  const response = await POST(
    new Request("http://localhost/api/places" + query, { method: "POST", body }),
  );
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return inContract("POST /api/places", status, await response.json()) as PlacesResponse;
}

async function find(q: string) {
  const reply = await send(JSON.stringify({ q }));
  if (!reply.ok) throw new Error(reply.message);
  return reply.places;
}

it("asks Photon for places near the pilot area and says which are cities", async () => {
  expect(await find("Owas")).toEqual([{ ...OWASSO, kind: "city", city: null, county: null }]);
  expect(photon.asked).toEqual([
    {
      q: "Owas",
      lat: "36.15",
      lon: "-95.99",
      zoom: "8",
      location_bias_scale: "0.4",
      limit: "8",
      countrycode: "US",
      lang: "en",
    },
  ]);
  expect(await find("Unlistedville")).toEqual([]);
});

it("names the city and state of a ZIP code", async () => {
  expect(await find("74104")).toEqual([{ ...TULSA_ZIP, kind: "zip", county: null }]);
});

it("names the county only of places that share a name and state", async () => {
  expect((await find("Butler")).map(({ state, county }) => [state, county])).toEqual([
    ["OK", "Custer County"],
    ["OK", "Delaware County"],
    ["MO", null],
  ]);
});

it("refuses unusable text without asking Photon, logging it or echoing it", async () => {
  const log = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await find("PrivateTown");
  for (const q of [" ", "???", "123456", "PrivateTown\0", "a".repeat(101)]) {
    const reply = await send(JSON.stringify({ q }));
    expect(reply).toMatchObject({ ok: false, refusal: "unreadable-place" });
    expect(JSON.stringify(reply)).not.toContain("PrivateTown");
  }
  expect(photon.asked).toHaveLength(1);
  expect(log.mock.calls).toHaveLength(6);
  expect(JSON.stringify(log.mock.calls)).not.toContain("PrivateTown");
});

it("answers 503 without logging the text when Photon can't answer", async () => {
  const log = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const errors = vi.spyOn(console, "error").mockReturnValue();
  const refused = async (reason: string) => {
    expect(await send('{"q":"PrivateTown"}', 503)).toMatchObject({ refusal: "unavailable" });
    expect(errors.mock.lastCall).toEqual([`Place lookup is unavailable: ${reason}`]);
  };
  photon.body = '{"features":[{"properties":{"name":"PrivateTown"}}]}';
  await refused("ZodError");
  photon.body = "PrivateTown";
  await refused("SyntaxError");
  photon.status = 500;
  await refused("HTTP 500");
  const timeout = AbortSignal.abort(new DOMException("PrivateTown", "TimeoutError"));
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout);
  await refused("TimeoutError");
  expect(log.mock.lastCall![0]).toContain('"late":true');
  const { port } = new URL(process.env.LCB_PHOTON_URL!);
  await photon.stop();
  vi.stubEnv("LCB_PHOTON_URL", `http://localhost:${port}`);
  await refused("ECONNREFUSED");
  vi.stubEnv("LCB_PHOTON_URL", "http://photon.example");
  await refused("LCB_PHOTON_URL must be an http:// address on this machine");
  vi.stubEnv("LCB_PHOTON_URL", "");
  await refused("LCB_PHOTON_URL is missing");
  expect(JSON.stringify([log.mock.calls, errors.mock.calls])).not.toContain("PrivateTown");
});

it("reports Photon in the health check, or that lookups are turned off", async () => {
  const status = async () => (await placesCheck().run(() => {}))[0]!.status;
  expect(await status()).toBe("ok");
  photon.body = '{"status":"Red"}';
  expect(await status()).toBe("failed");
  vi.stubEnv("LCB_PHOTON_URL", "");
  expect(await status()).toBe("unused");
});

it("rejects malformed requests and limits the body separately from the text", async () => {
  for (const body of ["{", "{}", '{"q":74104}', '{"q":"Owasso","extra":true}']) {
    expect(await send(body, 400)).toMatchObject({ ok: false, refusal: "bad-request" });
  }
  expect(await send('{"q":"Owasso"}', 400, "?other=x")).toMatchObject({ refusal: "bad-request" });
  expect(await send(" ".repeat(4097), 413)).toMatchObject({ refusal: "too-large" });
});

it("keeps the connection after an oversized body it read to the end", async () => {
  const post = (body: BodyInit) =>
    POST(
      new Request("http://localhost/api/places", {
        method: "POST",
        body,
        duplex: "half",
      } as RequestInit),
    );
  for (const body of [" ".repeat(150_000), "{", '{"q":"Owasso"}'])
    expect((await post(body)).headers.get("Connection")).toBeNull();
  const endless = new ReadableStream<Uint8Array>({
    pull: (controller) => controller.enqueue(new Uint8Array(65_536)),
  });
  const refused = await post(endless);
  expect(refused.status).toBe(413);
  expect(refused.headers.get("Connection")).toBe("close");
});

it("aborts the upstream Photon fetch and logs no unavailability error when the client leaves", async () => {
  const errors = vi.spyOn(console, "error").mockReturnValue();
  const originalFetch = globalThis.fetch;
  let upstreamAborted = false;
  vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => {
          upstreamAborted = true;
          reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });
  });
  try {
    const cancel = new AbortController();
    const pending = POST(
      new Request("http://localhost/api/places", {
        method: "POST",
        body: JSON.stringify({ q: "Owasso" }),
        signal: cancel.signal,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    cancel.abort();
    const response = await pending;
    expect(upstreamAborted).toBe(true);
    expect(response.status).toBe(499);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(errors).not.toHaveBeenCalled();
  } finally {
    globalThis.fetch = originalFetch;
  }
});
