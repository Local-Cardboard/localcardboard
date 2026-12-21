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

async function point(q, name, state, kind) {
  const reply = await lookup(q);
  assert(reply.ok && reply.places.length === 1);
  const place = reply.places[0];
  assert.equal(place.name, name);
  assert.equal(place.state, state);
  assert.equal(place.kind, kind);
  return `${place.lat},${place.lng}`;
}

const city = await point("Owasso, OK", "Owasso", "OK", "city");
assert.equal(city, "36.287217,-95.835365");
assert.equal(await point("00601", "00601", null, "zip"), "18.180555,-66.749961");
assert.deepEqual(await lookup("Zzyzx"), { ok: true, places: [] });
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
