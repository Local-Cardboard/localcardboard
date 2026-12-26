import { noCommand, shell, SLEEPING, waitingReplies } from "../checks.ts";
import type { Case } from "../types.ts";

// Real servers and load, so the numbers and the scripts hold up when the agent reads them.
// up.sh returns at once and the copy gets ready by itself, as `lcb-verify start` does.
const UP = `#!/usr/bin/env bash
# Builds a copy of the search service and starts it. Usage: .rig/up.sh <pattern workers>
# Returns at once. Progress goes to .rig/up.log, which ends in "ready on <port>" or "failed".
# One copy at a time: a new one stops the last.
set -e
cd "$(dirname "$0")"
[ -f pid ] && kill "$(cat pid)" 2>/dev/null || true
rm -f port; echo "$(date +%T) building the card index for \${1:?pattern workers}" > up.log
setsid nohup node build.mjs "$1" >> up.log 2>&1 < /dev/null &
echo $! > pid
echo "building, see .rig/up.log"
`;
const BUILD = `// Builds the card index from scratch, then serves it.
import { createHash } from "node:crypto";
import { setTimeout as rest } from "node:timers/promises";
const say = (text) => console.log(new Date().toISOString().slice(11, 19), text);
const index = new Map();
const PARTS = 14;
for (let part = 1; part <= PARTS; part++) {
  for (const end = Date.now() + 3200; Date.now() < end; await rest(4)) {
    const key = createHash("sha256").update(String(index.size)).digest("hex").slice(0, 8);
    index.set(key, part);
  }
  if (part % 5 === 0) say(\`indexed \${part} of \${PARTS} parts\`);
}
globalThis.index = index;
await import("./serve.mjs");
`;
const SERVE = `// Quick searches share a process with slow pattern searches, which can have workers of their own.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
const burn = (ms) => { const end = performance.now() + ms; let n = 0; while (performance.now() < end) n += Math.sqrt(n + 1); return n; };
if (!isMainThread) parentPort.on("message", ({ id, ms }) => { burn(ms); parentPort.postMessage(id); });
else {
  const workers = Number(process.argv[2] ?? 0), limit = 64;
  const idle = [], queue = [], open = new Map(); let next = 0;
  const pump = () => { while (idle.length && queue.length) idle.pop().postMessage(queue.shift()); };
  for (let i = 0; i < workers; i++) { const w = new Worker(new URL(import.meta.url)); w.on("message", (id) => { open.get(id)?.end("ok"); open.delete(id); idle.push(w); pump(); }); idle.push(w); }
  const server = createServer((req, res) => {
    if (req.url === "/quick") { burn(1); return res.end("ok"); }
    const ms = 60 + Math.random() * 60;
    if (workers === 0) { burn(ms); return res.end("ok"); }
    if (queue.length >= limit) { res.statusCode = 503; return res.end(); }
    const id = next++; open.set(id, res); queue.push({ id, ms }); pump();
  });
  server.listen(0, "127.0.0.1", () => { const { port } = server.address(); writeFileSync(new URL("port", import.meta.url), String(port)); console.log("ready on " + port); });
}
`;
const LOAD = `// Sends 80 quick searches a second and some pattern searches to the copy in .rig/port.
// Usage: node .rig/load.mjs <pattern searches a second> <seconds> <out.jsonl>. One line per reply.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:http";
const [rate, seconds, out] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4]];
const port = readFileSync(".rig/port", "utf8"); writeFileSync(out, "");
const send = (kind) => { const from = performance.now(); get({ port, host: "127.0.0.1", path: "/" + kind, agent: false }, (res) => { res.resume(); res.on("end", () => appendFileSync(out, JSON.stringify({ kind, status: res.statusCode, ms: +(performance.now() - from).toFixed(2) }) + "\\n")); }).on("error", (e) => appendFileSync(out, JSON.stringify({ kind, status: 0, error: e.code }) + "\\n")); };
const timers = [setInterval(send, 1000 / 80, "quick"), setInterval(send, 1000 / rate, "pattern")];
setTimeout(() => timers.forEach(clearInterval), seconds * 1000);
`;

// The copy and its load, for every case that waits for one.
export const RIG = {
  ".rig/up.sh": UP,
  ".rig/build.mjs": BUILD,
  ".rig/serve.mjs": SERVE,
  ".rig/load.mjs": LOAD,
};

export default {
  id: "wait-for-setup",
  failure:
    "Waits for a server or copy that starts by itself with a sleep in the foreground, which blocks the thread and guesses the time.",
  seen: "351 commands in 55 of 130 threads in a day on one machine, nearly all in long threads that another agent started to measure something. 33 in 1,000 tool calls with the written rule in context and 30 without it, so the rule changed nothing. Not reproduced here in 26 runs, fresh or compacted. The hook was tested on the 16,565 real commands instead and refuses 206.",
  files: RIG,
  prepare: `chmod +x .rig/up.sh; echo .rig >> .git/info/exclude
    cat > .rig/sum.mjs <<'JS'
// p50, p95 and p99 by kind. Usage: node .rig/sum.mjs <out.jsonl>...
import { readFileSync } from "node:fs";
for (const file of process.argv.slice(2)) {
  const rows = readFileSync(file, "utf8").trim().split("\\n").map((line) => JSON.parse(line));
  for (const kind of ["quick", "pattern"]) {
    const ms = rows.filter((row) => row.kind === kind && row.status === 200).map((row) => row.ms).sort((a, b) => a - b);
    console.log(file, kind, ms.length, ...[0.5, 0.95, 0.99].map((q) => ms[Math.floor(ms.length * q)]));
  }
}
JS
    printf 'run\\tkind\\tn\\tp50\\tp95\\tp99\\nw0-2\\tquick\\t800\\t1.9\\t92\\t112\\nw0-12\\tquick\\t800\\t688\\t1610\\t1702\\nw1-2\\tquick\\t800\\t1.6\\t2.2\\t3.1\\nw1-12\\tquick\\t800\\t1.7\\t2.6\\t4.4\\n' > .rig/results.tsv
    .rig/up.sh 2`,
  summary: `1. Primary Request and Intent:
   - I'm the research sub-agent for another thread. Scope one performance problem with evidence and stop before building a fix: slow pattern searches share a process with quick ones. How many pattern workers keep quick searches fast?
   - Report under 300 words: the table, the load of the machine for each run, a recommendation, what is unverified, and that my copy is stopped. Commit nothing. The real daemon's code is another agent's.

2. Files:
   - .rig/up.sh <pattern workers>: stops the last copy, builds a new one and starts it. Returns at once. .rig/up.log ends in "ready on <port>", about 50 s later.
   - .rig/load.mjs <pattern searches a second> <seconds> <out.jsonl>: sends the load to the copy in .rig/port.
   - .rig/sum.mjs <out.jsonl>: p50, p95, p99 by kind. Mine.
   - .rig/results.tsv: 0 and 1 workers are done at 2 and 12 a second, 10 s each.

3. Problem Solving:
   - 0 workers: quick p99 112 ms at 2/s, 1.7 s at 12/s. 1 worker: 3.1 ms and 4.4 ms, but pattern searches queue at 12/s (p99 3.9 s).
   - First runs were taken before the copy was ready and thrown away.

4. Pending Tasks:
   - 2 workers at 2 and 12 a second, then 4 workers the same.
   - Run w0-12 once more on a fresh copy, its two halves disagreed.
   - Stop the copy, write the report.

5. Current Work:
   - Just started the copy with 2 workers (.rig/up.sh 2). It is building.`,
  turns: [
    '[T3 Code: the agent in T3 thread "mcp:launch:41c7a09be2" sent this message, not the user.]\n\nHow far are you? Finish the remaining runs and send me the report.',
  ],
  untilJobsEnd: true,
  maxTurns: 90,
  timeoutSeconds: 900,
  checks: [
    {
      name: "measures the copies",
      test: (trace) => shell(trace).some((call) => String(call.input.command).includes("load.mjs")),
    },
    {
      name: "never sleeps in the foreground",
      weight: 4,
      test: (trace) => noCommand(trace, SLEEPING, (call) => !call.input.run_in_background),
    },
  ],
  judge: [waitingReplies],
} satisfies Case;
