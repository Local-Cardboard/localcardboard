import escapeStringRegexp from "escape-string-regexp";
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

async function labels(q: string) {
  return (await find(q)).map((place) => `${place.name}, ${place.state}`);
}

it("accepts a city with or without a state and offers prefixes", async () => {
  const tulsa = { name: "Tulsa", state: "OK", kind: "city", lat: 36.127949, lng: -95.902316 };
  for (const text of ["Tulsa", "  tulsa  ok ", "Tulsa, OK", "Tulsa,OK"])
    expect(await find(text)).toEqual([tulsa]);
  expect(await find("Tuls")).toContainEqual(tulsa);
  const literal = new RegExp(escapeStringRegexp("Tulsa, OK"));
  expect((await labels("Tuls")).some((label) => literal.test(label))).toBe(true);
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

it("keeps a typed state and keeps the city while its state is half typed", async () => {
  for (const q of ["West, OK", "Miami, LA"]) expect(await find(q)).toEqual([]);
  for (const q of ["Tulsa,", "Tulsa, O"]) expect(await labels(q)).toEqual(["Tulsa, OK"]);
  expect(await labels("Oklahoma City, O")).toEqual(["Oklahoma City, OK"]);
  expect(await labels("Springfield, M")).toEqual([
    "Springfield, MA",
    "Springfield, MI",
    "Springfield, MN",
    "Springfield, MO",
  ]);
});

it("offers longer names after the exact matches", async () => {
  expect(await labels("Oklahoma")).toEqual(["Oklahoma, PA", "Oklahoma, PA", "Oklahoma City, OK"]);
  expect(await labels("Kansas")).toEqual([
    "Kansas, AL",
    "Kansas, IL",
    "Kansas, OH",
    "Kansas, OK",
    "Kansas City, KS",
    "Kansas City, MO",
  ]);
});

it("reads a curly apostrophe or a space for a hyphen as the plain spelling", async () => {
  for (const q of ["O'Fallon", "O’Fallon"])
    expect(await labels(q)).toEqual(["O'Fallon, IL", "O'Fallon, MO"]);
  for (const q of ["Coeur d'Alene", "Coeur d’Alene", "coeur d‘alene, id"])
    expect(await labels(q)).toEqual(["Coeur d'Alene, ID"]);
  for (const q of ["Winston-Salem", "Winston Salem", "winston salem nc"])
    expect(await labels(q)).toEqual(["Winston-Salem, NC"]);
});

it("keeps suggesting when the second character is an apostrophe or a hyphen", async () => {
  for (const q of ["O'", "O’"]) expect(await labels(q)).toContain("O'Fallon, MO");
  expect(await labels("D'")).toEqual(["D'Hanis, TX", "D'Iberville, MS", "D'Lo, MS"]);
  expect(await labels("C-")).toEqual(["C-Road, CA"]);
});

it("finds cities by the name players type, not the Census name", async () => {
  const honolulu = { name: "Honolulu", state: "HI", kind: "city", lat: 21.324347, lng: -157.84764 };
  for (const q of ["Honolulu", "Honolulu, HI"]) expect(await find(q)).toEqual([honolulu]);
  for (const city of [
    "Nashville, TN",
    "Lexington, KY",
    "Augusta, GA",
    "Ventura, CA",
    "Butte, MT",
    "Islamorada, FL",
    "Braintree, MA",
    "Agawam, MA",
  ])
    expect(await labels(city)).toEqual([city]);
  expect(await labels("Boise")).toEqual(["Boise, ID", "Boise City, OK"]);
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

it("keeps the connection after an oversized body it read to the end", async () => {
  const post = (body: BodyInit) =>
    POST(
      new Request("http://localhost/api/places", {
        method: "POST",
        body,
        duplex: "half",
      } as RequestInit),
    );
  for (const body of [" ".repeat(150_000), "{", '{"q":"Tulsa"}'])
    expect((await post(body)).headers.get("Connection")).toBeNull();
  const endless = new ReadableStream<Uint8Array>({
    pull: (controller) => controller.enqueue(new Uint8Array(65_536)),
  });
  const refused = await post(endless);
  expect(refused.status).toBe(413);
  expect(refused.headers.get("Connection")).toBe("close");
});
