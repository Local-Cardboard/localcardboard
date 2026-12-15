import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/places/route";
import type { PlacesResponse } from "@/lib/contract";
import { inContract } from "./contract-check";

afterEach(() => {
  vi.restoreAllMocks();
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

it("accepts a city with or without a state and offers prefixes", async () => {
  const tulsa = { name: "Tulsa", state: "OK", kind: "city", lat: 36.127949, lng: -95.902316 };
  for (const text of ["Tulsa", "  tulsa  ok ", "Tulsa, OK", "Tulsa,OK"])
    expect(await find(text)).toEqual([tulsa]);
  expect(await find("Tuls")).toContainEqual(tulsa);
  expect(await find("Oklahoma City, OK")).toMatchObject([{ name: "Oklahoma City" }]);
});

it("keeps ZIPs as text, including a leading zero", async () => {
  const zip = { name: "74104", state: null, kind: "zip", lat: 36.14624, lng: -95.954196 };
  expect(await find("74104")).toEqual([zip]);
  expect(await find("7410")).toContainEqual(zip);
  expect(await find("00601")).toMatchObject([{ name: "00601" }]);
});

it("caps exact matches in state order and lets the player narrow beyond the cap", async () => {
  expect((await find("Springfield")).map((place) => place.state)).toEqual([
    "AR",
    "CO",
    "FL",
    "GA",
    "IL",
    "KY",
    "LA",
    "MA",
  ]);
  expect(await find("springfield mo")).toMatchObject([{ name: "Springfield", state: "MO" }]);
});

it("returns no places for a missing ZIP, city or state match", async () => {
  for (const q of ["00000", "Unlistedville", "Tulsa, TX", "T"]) expect(await find(q)).toEqual([]);
});

it("refuses unusable text without logging or echoing it", async () => {
  const log = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await find("PrivateTown");
  for (const q of [" ", "???", "123456", "PrivateTown\0", "a".repeat(101)]) {
    const reply = await send(JSON.stringify({ q }));
    expect(reply).toMatchObject({ ok: false, refusal: "unreadable-place" });
    expect(JSON.stringify(reply)).not.toContain("PrivateTown");
  }
  expect(log.mock.calls).toHaveLength(6);
  expect(JSON.stringify(log.mock.calls)).not.toContain("PrivateTown");
});

it("rejects malformed requests and limits the body separately from the text", async () => {
  for (const body of ["{", "{}", '{"q":74104}', '{"q":"Tulsa","extra":true}']) {
    expect(await send(body, 400)).toMatchObject({ ok: false, refusal: "bad-request" });
  }
  expect(await send('{"q":"Tulsa"}', 400, "?other=x")).toMatchObject({ refusal: "bad-request" });
  expect(await send(" ".repeat(4097), 413)).toMatchObject({ refusal: "too-large" });
});
