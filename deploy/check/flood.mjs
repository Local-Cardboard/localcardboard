// Flood probe for /api/suggest: many clients send new 3 to 6 letter texts for some seconds,
// so no cache can help. Plain Node, with no imports from the app.
// Run it beside the box, so it takes none of the site's CPU:
//   deploy/check/box.sh probe deploy/check/flood.mjs <site> <clients> <seconds> <label>
const [site, clientsArg, secondsArg, label] = process.argv.slice(2);
if (!site || !clientsArg || !secondsArg) {
  console.error("Usage: flood.mjs <site> <clients> <seconds> [label]");
  process.exit(1);
}
const clients = Number(clientsArg);
const seconds = Number(secondsArg);
const letters = "abcdefghijklmnoprstuvw";
let sent = 0;
const nextText = () => {
  let n = sent++;
  let text = "";
  const length = 3 + (n % 4);
  for (let i = 0; i < length; i++) {
    text += letters[n % letters.length];
    n = Math.floor(n / letters.length) + i;
  }
  return text;
};

const until = performance.now() + seconds * 1000;
const tally = { requests: 0, ok: 0, late: 0, empty: 0, non200: {}, errors: 0 };
const times = [];
await Promise.all(
  Array.from({ length: clients }, async () => {
    while (performance.now() < until) {
      const started = performance.now();
      try {
        const response = await fetch(`${site}/api/suggest?q=${nextText()}`);
        const body = await response.json().catch(() => ({}));
        tally.requests++;
        if (response.status === 200) {
          tally.ok++;
          if ((response.headers.get("cache-control") ?? "").includes("no-store")) tally.late++;
          if (!body.names?.length) tally.empty++;
        } else {
          tally.non200[response.status] = (tally.non200[response.status] ?? 0) + 1;
        }
        times.push(performance.now() - started);
      } catch {
        tally.requests++;
        tally.errors++;
      }
    }
  }),
);
times.sort((a, b) => a - b);
const q = (p) =>
  +(times[Math.min(times.length - 1, Math.floor(p * times.length))] ?? NaN).toFixed(1);
console.log(
  JSON.stringify({
    label,
    clients,
    seconds,
    ...tally,
    rps: Math.round(tally.requests / seconds),
    p05: q(0.05),
    p25: q(0.25),
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    max: q(1),
  }),
);
