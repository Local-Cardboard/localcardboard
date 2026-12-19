import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const ROUNDS = 20;
const PAGE_SIZE = 175;
const TARGET_MS = { daemon: 50, postgres: 750 };

async function checkEngine(get, engine) {
  const response = await get("/api/health");
  assert.equal(response.status, 200, "The site must be healthy");
  const health = await response.json();
  const daemon = health.checks.find((c) => c.name === "daemon");
  const status = engine === "daemon" ? "ok" : "unused";
  assert(
    health.ok && health.searches === engine && daemon?.status === status,
    `Expected ${engine} with daemon ${status}, got ${JSON.stringify(health)}`,
  );
}

async function timePage(get, { q, path }) {
  const start = performance.now();
  const response = await get(path);
  const text = await response.text();
  const ms = performance.now() - start;
  assert.equal(response.status, 200, `${q} returned ${response.status}`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = JSON.parse(text);
  assert(result.ok, `${q} refused: ${result.refusal}`);
  assert.equal(result.page, 1, `${q} returned page ${result.page} instead of page 1`);
  assert(
    result.pageSize === PAGE_SIZE && result.cards.length === PAGE_SIZE && result.total >= PAGE_SIZE,
    `${q} returned less than a full page`,
  );
  return { hash: createHash("sha256").update(text).digest("hex"), total: result.total, ms };
}

async function checkSite(site, engine) {
  const get = (path) =>
    fetch(site + path, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  await checkEngine(get, engine);
  const queries = readFileSync("apps/api/src/tools/bench/broad-searches.txt", "utf8")
    .split(/\r?\n/)
    .filter(Boolean);
  assert(queries.length > 0, "The broad search list is empty");
  const samples = queries.map((q) => ({
    q,
    path:
      "/api/search?" +
      new URLSearchParams({
        q,
        place: "36.154,-95.9928",
        miles: "30",
        pageSize: String(PAGE_SIZE),
      }),
    times: [],
    hash: "",
    total: 0,
  }));
  for (let round = 0; round <= ROUNDS; round++) {
    for (const sample of samples) {
      const { hash, total, ms } = await timePage(get, sample);
      if (round === 0) {
        sample.hash = hash;
        sample.total = total;
      } else {
        assert(hash === sample.hash, `${sample.q} answer changed`);
        sample.times.push(ms);
      }
    }
    samples.push(samples.shift());
  }
  await checkEngine(get, engine);
  const target = TARGET_MS[engine];
  const slow = [];
  for (const { q, times, total, hash } of samples) {
    times.sort((a, b) => a - b);
    const p95 = times[Math.ceil(times.length * 0.95) - 1];
    console.log(
      JSON.stringify({
        engine,
        q,
        total,
        hash,
        p95: Number(p95.toFixed(2)),
        max: Number(times.at(-1).toFixed(2)),
      }),
    );
    if (p95 >= target) slow.push(q);
  }
  console.log(
    `${engine}: ${samples.length} searches, ${ROUNDS} runs each, p95 target under ${target} ms`,
  );
  if (slow.length) throw new Error(`Over target: ${slow.join(", ")}`);
}

const [, , site, engine] = process.argv;
if (
  !site ||
  !/^http:\/\/127\.0\.0\.1:\d+$/.test(site) ||
  (engine !== "daemon" && engine !== "postgres")
) {
  throw new Error("Pass http://127.0.0.1:<port> and daemon or postgres");
}
await checkSite(site, engine);
