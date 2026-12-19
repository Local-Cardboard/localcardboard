// Load probe for /api/suggest. Plain Node, with no imports from the app.
// It types each card name the way a player does: one request per letter, from 2 to 8 letters.
// Run it beside the box, so it takes none of the site's CPU:
//   deploy/check/box.sh probe deploy/check/suggest-load.mjs <site> apps/api/src/tools/bench/card-names.txt <clients> <label>
import { readFileSync } from "node:fs";

const [site, namesFile, clientsArg, label] = process.argv.slice(2);
if (!site || !namesFile || !clientsArg) {
  console.error("Usage: suggest-load.mjs <site> <names file> <clients> [label]");
  process.exit(1);
}
const clients = Number(clientsArg);
const names = readFileSync(namesFile, "utf8").split("\n").filter(Boolean);
const typed = [];
for (const name of names) {
  const text = name.toLowerCase();
  for (let n = 2; n <= Math.min(8, text.length); n++)
    typed.push({ text: text.slice(0, n), name, n });
}

const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];

async function ask({ text, name, n }) {
  const started = performance.now();
  try {
    const response = await fetch(`${site}/api/suggest?q=${encodeURIComponent(text)}`);
    const body = await response.json();
    const ms = performance.now() - started;
    const cache = response.headers.get("cache-control") ?? "";
    const found = Array.isArray(body.names) && body.names.some((s) => s.name === name);
    return {
      ms,
      status: response.status,
      empty: !body.names?.length,
      late: cache.includes("no-store"),
      found,
      n,
    };
  } catch (error) {
    return { ms: performance.now() - started, status: 0, error: String(error), n };
  }
}

// Warm-up, thrown away.
for (const t of typed.slice(0, 50)) await ask(t);

const results = [];
let next = 0;
const wallStart = performance.now();
await Promise.all(
  Array.from({ length: clients }, async () => {
    while (next < typed.length) results.push(await ask(typed[next++]));
  }),
);
const wall = (performance.now() - wallStart) / 1000;
const ok = results.filter((r) => r.status === 200);
const times = ok.map((r) => r.ms).sort((a, b) => a - b);
const full = ok.filter((r) => r.n >= 6);
console.log(
  JSON.stringify({
    label,
    clients,
    requests: results.length,
    non200: results.length - ok.length,
    late: ok.filter((r) => r.late).length,
    empty: ok.filter((r) => r.empty).length,
    foundAt6to8Letters: `${full.filter((r) => r.found).length}/${full.length}`,
    p50: +quantile(times, 0.5)?.toFixed(2),
    p95: +quantile(times, 0.95)?.toFixed(2),
    p99: +quantile(times, 0.99)?.toFixed(2),
    max: +times.at(-1)?.toFixed(2),
    rps: Math.round(results.length / wall),
    wallSeconds: +wall.toFixed(2),
  }),
);
