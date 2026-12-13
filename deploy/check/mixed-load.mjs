import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [shop, printing, website, offers] = process.argv.slice(2);
const stock = JSON.parse(offers);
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
const nearby = { place: `${area.place.lat},${area.place.lng}`, miles: String(area.miles) };
const search = (q) => ({ q, path: "/api/search?" + new URLSearchParams({ q, ...nearby }) });
const searches = queries.map(search);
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
  return {
    status: response.status,
    location: response.headers.get("location"),
    retryAfter: response.headers.get("retry-after"),
    caching: response.headers.get("cache-control"),
    text,
  };
}

log({ list, area, queries, shop, printing, stock });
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

async function priceLink(name) {
  const q = `name:/^${name}$/`;
  const { status, text } = await send(search(q));
  assert.equal(status, 200);
  const results = JSON.parse(text);
  assert.ok(results.ok && !results.warnings.length && results.cards.length === 1);
  const card = results.cards[0];
  assert.equal(card.name, name);
  const price = card.shops.find((s) => s.slug === shop).lowestShopPrice;
  const shown = card.printing.scryfallId;
  const params = new URLSearchParams({ ...nearby, printing: shown, q, shop, price });
  const path = `/api/cards/${card.cardKey}?${params}`;
  const lines = stock.filter(([title]) => title === name);
  assert.ok(lines.length && price === lines[0].at(-1));
  const selection = { name, key: card.cardKey, shown, price, lines };
  log({ path, selection });
  return { path, selection };
}

function checkOffer({ name, key, shown, price, lines }, body) {
  const { card, offer } = body;
  assert.ok(body.ok && card.name === name && card.cardKey === key);
  assert.equal(body.printing.scryfallId, shown);
  assert.ok(offer.status === "unchanged" && offer.shop === shop && !offer.warnings.length);
  assert.ok(offer.currentPrice === price && offer.previousPrice === price);
  assert.equal(offer.goPath, `/api/go?shop=${shop}`);
  const actual = offer.matches.map((m) => {
    assert.equal(m.inStock, true);
    return [name, key, m.scryfallId, m.finish, m.condition, m.language, m.quantity, m.shopPrice];
  });
  assert.deepEqual(actual.sort(), lines.toSorted());
}

const forest = await priceLink("Forest");
const bolt = await priceLink("Lightning Bolt");
const first = await send(bolt);
assert.equal(first.status, 200);
const page = JSON.parse(first.text);
checkOffer(bolt.selection, page);
const match = page.offer.matches.find((m) => m.scryfallId === printing);
const go = {
  path: page.offer.goPath + "&from=card&printing=" + match.scryfallId,
  options: { headers: { "User-Agent": browser } },
};

function outcome(request, answer, row) {
  const { status, text } = answer;
  if (request === go) return status === 302 && answer.location === location ? "ok" : "wrong-link";
  if (status === 200) {
    if (request.selection) {
      const body = JSON.parse(text);
      checkOffer(request.selection, body);
      row.matches = body.offer.matches.map((m) => m.scryfallId);
      return "ok";
    }
    const digest = hash(text);
    if (digest === request.expected) return "ok";
    if (digest === request.expectedWithoutOptionalSuggestion) {
      row.suggestionOmitted = true;
      return "ok";
    }
  }
  const { ok, refusal, warnings, message } = JSON.parse(text);
  if (request.selection) {
    return status === 503 && ok === false && ["busy", "timed-out"].includes(refusal)
      ? refusal
      : "unexpected";
  }
  if (request === deck && status === 503 && refusal === "busy") return "busy";
  if (request.q && status === 503 && refusal === "busy") {
    return ok === false &&
      typeof message === "string" &&
      message.trim() &&
      Array.isArray(warnings) &&
      warnings.length === 0 &&
      answer.retryAfter === "1" &&
      answer.caching === "no-store"
      ? "busy"
      : "unexpected";
  }
  if (status === (request === deck ? 503 : 200) && refusal === "timed-out") return "timed-out";
  return "unexpected";
}

const seconds = 20;
const start = performance.now();
log({ start: Date.now(), seconds });

async function measure(route, request, i, due) {
  const sent = performance.now();
  const row = { route, i, at: sent - start, lag: sent - due };
  if (request.selection) row.name = request.selection.name;
  try {
    const answer = await send(request);
    row.ms = performance.now() - sent;
    row.status = answer.status;
    row.result = outcome(request, answer, row);
  } catch (error) {
    row.ms = performance.now() - sent;
    row.result = request.selection && row.status === 200 ? "wrong-offer" : "error";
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
  report(route, rows);
  if (route === "card") {
    for (const { selection } of requests) {
      report(
        route,
        rows.filter((r) => r.name === selection.name),
        selection.name,
      );
    }
  }
}

function report(route, rows, name) {
  const times = rows
    .filter((r) => r.result === "ok")
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  const counts = {};
  for (const { result } of rows) counts[result] = (counts[result] ?? 0) + 1;
  const p95 = times[Math.ceil(0.95 * times.length) - 1];
  log({
    summary: route,
    name,
    sent: rows.length,
    counts,
    okPerSecond: times.length / seconds,
    p95,
    max: times.at(-1),
  });
  if (
    !times.length ||
    counts.error ||
    counts.unexpected ||
    counts["wrong-link"] ||
    counts["wrong-offer"] ||
    (route === "deck" && counts["timed-out"]) ||
    (route === "card" && p95 > 500) ||
    (route === "go" && times.at(-1) >= 1_000)
  ) {
    process.exitCode = 1;
  }
}

await Promise.all([
  stream("deck", 80, [deck]),
  stream("search", 60, searches),
  stream("card", 5, [forest, bolt]),
  stream("go", 2, [go]),
]);
