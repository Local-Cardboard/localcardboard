import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// This script is installed beside the updater. Use the schemas of the release under test.
const { RESPONSES } = await import(pathToFileURL(resolve("src/lib/contract.ts")).href);
const base = process.argv[2];

async function read(path, options) {
  const response = await fetch(base + path, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(response.headers.get("content-type") ?? "", /^application\/json(?:;|$)/i);
  return response.json();
}

async function lookup(q) {
  const reply = await read("/api/places", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ q }),
  });
  return RESPONSES["POST /api/places"][200].parse(reply);
}

// The updater also checks older releases, whose lookup gave slightly different points and no
// state for a ZIP code. Check the first place only.
async function point(q, name, kind, lat, lng) {
  const reply = await lookup(q);
  assert(reply.ok && reply.places.length > 0, `Expected a place for ${q}`);
  const place = reply.places[0];
  assert.equal(place.name, name);
  assert.equal(place.kind, kind);
  assert(Math.hypot(place.lat - lat, place.lng - lng) < 0.1, `Expected ${q} near its real point`);
  return `${place.lat},${place.lng}`;
}

const city = await point("Owasso, OK", "Owasso", "city", 36.29, -95.84);
await point("00601", "00601", "zip", 18.18, -66.75);
assert.deepEqual(await lookup("Unlistedville"), { ok: true, places: [] });
const refusal = await lookup("???");
assert(!refusal.ok && refusal.refusal === "unreadable-place" && refusal.message.trim());

const nearby = await read(`/api/shops?place=${city}&miles=25`);
const { shops } = RESPONSES["GET /api/shops"][200].parse(nearby);
assert(shops.length > 0, "Expected nearby shops");
let last = 0;
for (const { distanceMiles } of shops) {
  assert(distanceMiles >= last && distanceMiles <= 25, "Expected shops in distance order");
  last = distanceMiles;
}
console.log("Health, city, ZIP, missing place, refusal and nearby shops passed.");
