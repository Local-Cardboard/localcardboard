import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [, , site, mode] = process.argv;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(site) || !["both", "standby", "postgres"].includes(mode)) {
  throw new Error("Pass http://127.0.0.1:<port> and both, standby or postgres");
}

const lines = (file) =>
  readFileSync(`apps/api/src/tools/bench/${file}.txt`, "utf8").trim().split(/\r?\n/);
const names = lines("card-names").slice(0, 24);
const syntax = lines("rush-syntax");
assert.equal(syntax.length, 8);
const queries = names.flatMap((name, i) => (i % 3 === 0 ? [name, syntax[i / 3]] : [name]));
assert.equal(new Set(queries).size, 32);

const get = (path) => fetch(site + path, { redirect: "error", signal: AbortSignal.timeout(5_000) });

async function checkReaders() {
  const response = await get("/api/health");
  assert.equal(response.status, 200);
  const report = await response.json();
  const status = (name) => report.checks.find((check) => check.name === name)?.status;
  assert.equal(status("postgres"), "ok");
  const primary = mode === "both" ? "ok" : "failed";
  const spare = mode === "postgres" ? "failed" : "ok";
  assert.equal(status("daemon"), primary, `Expected primary ${primary}, got ${status("daemon")}`);
  assert.equal(status("standby"), spare, `Expected standby ${spare}, got ${status("standby")}`);
  assert.equal(report.searches, mode === "postgres" ? "postgres" : "daemon");
  assert.equal(report.ok, mode === "both");
}

async function read(q) {
  const response = await get("/api/search?" + new URLSearchParams({ q }));
  const text = await response.text();
  assert.equal(response.status, 200, `${q} returned ${response.status}`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const page = JSON.parse(text);
  assert(page.ok && page.page === 1 && page.pageSize === 175, `${q} returned no first page`);
  assert(Array.isArray(page.cards) && Number.isSafeInteger(page.total));
  assert.equal(page.cards.length, Math.min(page.total, 175));
  if (q === "bolt") {
    assert(
      page.cards.some((card) => card.name === "Lightning Bolt" && card.shops.length > 0),
      "Use a rehearsal catalog with Lightning Bolt in stock",
    );
  }
  return createHash("sha256").update(text).digest("hex");
}

async function rush(expected) {
  const sent = [];
  const start = performance.now();
  let lag = 0;
  for (let i = 0; i < 2_400; i++) {
    const due = start + (1_000 * i) / 120;
    const remaining = due - performance.now();
    if (remaining > 0) await delay(remaining);
    const q = queries[i % queries.length];
    const began = performance.now();
    lag = Math.max(lag, began - due);
    sent.push(
      read(q)
        .then((hash) => {
          assert(hash === expected[q], `${q} answer changed`);
          return performance.now() - began;
        })
        .catch((error) => error),
    );
  }
  const replies = await Promise.all(sent);
  const times = replies.filter(Number.isFinite).sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      sent: sent.length,
      matched: times.length,
      maxLagMs: lag,
      p99Ms: times[Math.ceil(times.length * 0.99) - 1],
      maxMs: times.at(-1),
    }),
  );
  if (times.length !== sent.length) throw replies.find((result) => !Number.isFinite(result));
  assert(lag < 1_000, "Load generator fell a second behind");
  assert(times.at(-1) <= 5_000, "A search took over five seconds");
}

await checkReaders();
const reference = mode === "both" ? {} : JSON.parse(readFileSync(0, "utf8"));
for (const q of queries) {
  const hash = await read(q);
  if (mode === "both") reference[q] = hash;
  else assert(hash === reference[q], `${q} answer changed before the rush`);
}
if (mode !== "both") await rush(reference);
await checkReaders();
if (mode === "both") console.log(JSON.stringify(reference));
