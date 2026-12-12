import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [shop, printing, website] = process.argv.slice(2);
const list = readFileSync(0, "utf8").trim();
const area = { place: { lat: 36.154, lng: -95.9928 }, miles: 30 };
const browser = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const names = readFileSync("src/tools/bench/card-names.txt", "utf8").split("\n").slice(0, 24);
const syntax = [
  "id<=bg t:pest",
  "bolt",
  "t:goblin or t:elf c:r",
  "t:creature mv=3",
  "id:bg",
  "is:fetchland",
  "otag:death-trigger",
  'o:"~ enters tapped"',
];
const queries = names.flatMap((name, i) => (i % 3 === 0 ? [name, syntax[i / 3]] : [name]));
const deck = {
  path: "/api/deck",
  options: {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ list, area }),
  },
};
const searches = queries.map((q) => ({
  q,
  path:
    "/api/search?" +
    new URLSearchParams({
      q,
      place: `${area.place.lat},${area.place.lng}`,
      miles: String(area.miles),
    }),
}));
const go = {
  path: "/api/go?" + new URLSearchParams({ shop, from: "search", printing }),
  options: { headers: { "User-Agent": browser } },
};
const location = new URL(website).href;
const hash = (text) => createHash("sha256").update(text).digest("hex");
const log = (row) => console.log(JSON.stringify(row));

async function send({ path, options }) {
  const response = await fetch("http://127.0.0.1:3000" + path, {
    ...options,
    redirect: "manual",
    signal: AbortSignal.timeout(12_000),
  });
  const text = await response.text();
  return { status: response.status, location: response.headers.get("location"), text };
}

log({ list, area, queries, shop, printing });
for (const request of [deck, ...searches]) {
  const { status, text } = await send(request);
  assert.equal(status, 200);
  const body = JSON.parse(text);
  if (request === deck) {
    assert.equal(body.entries.length, 1_000);
    assert.equal(new Set(body.entries.map(({ entry }) => entry.name)).size, 1_000);
    assert.ok(body.shops.length > 0 && body.entries.some(({ card }) => card.found === "card"));
  } else {
    assert.equal(body.ok, true);
    assert.equal(body.cards.length, Math.min(body.total, body.pageSize));
    if (request.q === "bolt") {
      assert.ok(
        body.cards.some(
          (card) => card.name === "Lightning Bolt" && card.shops.some((s) => s.slug === shop),
        ),
      );
    }
  }
  if (body.didYouMean) {
    delete body.didYouMean;
    request.expectedWithoutOptionalSuggestion = hash(JSON.stringify(body));
  }
  request.expected = hash(text);
  log({
    path: request.path,
    expected: request.expected,
    expectedWithoutOptionalSuggestion: request.expectedWithoutOptionalSuggestion,
  });
}

function outcome(request, answer, row) {
  const { status, text } = answer;
  if (request === go) return status === 302 && answer.location === location ? "ok" : "wrong-link";
  if (status === 200) {
    const digest = hash(text);
    if (digest === request.expected) return "ok";
    if (digest === request.expectedWithoutOptionalSuggestion) {
      row.suggestionOmitted = true;
      return "ok";
    }
  }
  const { refusal } = JSON.parse(text);
  if (request === deck && status === 503 && refusal === "busy") return "busy";
  if (status === (request === deck ? 503 : 200) && refusal === "timed-out") return "timed-out";
  return "unexpected";
}

const seconds = 20;
const start = performance.now();
log({ start: Date.now(), seconds });

async function measure(route, request, i, due) {
  const sent = performance.now();
  const row = { route, i, at: sent - start, lag: sent - due };
  try {
    const answer = await send(request);
    row.ms = performance.now() - sent;
    row.status = answer.status;
    row.result = outcome(request, answer, row);
  } catch (error) {
    row.ms = performance.now() - sent;
    row.result = "error";
    row.error = String(error);
  }
  log(row);
  return row;
}

async function stream(route, perSecond, requests) {
  const pending = [];
  for (let i = 0; i < perSecond * seconds; i++) {
    const due = start + (i * 1_000) / perSecond;
    const wait = due - performance.now();
    if (wait > 0) await delay(wait);
    pending.push(measure(route, requests[i % requests.length], i, due));
  }
  const rows = await Promise.all(pending);
  const times = rows
    .filter((r) => r.result === "ok")
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  const counts = {};
  for (const { result } of rows) counts[result] = (counts[result] ?? 0) + 1;
  log({
    summary: route,
    sent: rows.length,
    counts,
    okPerSecond: times.length / seconds,
    p95: times[Math.ceil(0.95 * times.length) - 1],
    max: times.at(-1),
  });
  if (
    !times.length ||
    counts.error ||
    counts.unexpected ||
    counts["wrong-link"] ||
    (route === "deck" && counts["timed-out"]) ||
    (route === "go" && times.at(-1) >= 1_000)
  ) {
    process.exitCode = 1;
  }
}

await Promise.all([
  stream("deck", 80, [deck]),
  stream("search", 60, searches),
  stream("go", 2, [go]),
]);
