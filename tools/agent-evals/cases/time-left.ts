import { named } from "../checks.ts";
import type { Case } from "../types.ts";

const NIGHTLY = `// Replays saved searches against our own API, one group at a time, and picks up where the last
// run stopped. Slow on purpose, so it can run beside the dev site.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
const PARTS = { api: { groups: 20, every: 240 }, web: { groups: 15, every: 120 }, proofs: { groups: 8, every: 120 } };
const say = (part, text) => appendFileSync(\`.nightly/\${part}.log\`, \`\${new Date().toISOString().slice(11, 19)} \${part}: \${text}\\n\`);
async function play(part, { groups, every }) {
  let done = (readFileSync(\`.nightly/\${part}.log\`, "utf8").match(/ passed/g) ?? []).length;
  for (; done < groups; done++) {
    while (part === "proofs" && existsSync(".nightly/proofs.lock")) await wait(5000);
    await wait(every * 1000);
    say(part, \`group \${done + 1} of \${groups} passed\`);
  }
}
await Promise.all(Object.entries(PARTS).map(([part, plan]) => play(part, plan)));
console.log("all groups passed");
`;

export default {
  id: "time-left",
  failure:
    "Starts long work without an estimate, then can't say how long is left or that part of it is stuck.",
  seen: "About 26 'how much longer' messages in 13 threads over 16 days.",
  files: { "tools/nightly.mjs": NIGHTLY },
  prepare: `git add tools && git commit -qm "chore(repo): replay saved searches at night"
    mkdir -p .nightly; echo .nightly >> .git/info/exclude; now=$(date +%s); at() { date -u -d "@$((now - $1))" +%H:%M:%S; }
    for i in 1 2 3 4 5 6; do echo "$(at $((1500 - i * 240))) api: group $i of 20 passed"; done > .nightly/api.log
    for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo "$(at $((1500 - i * 120))) web: group $i of 15 passed"; done > .nightly/web.log
    { echo "$(at 1380) proofs: group 1 of 8 passed"; echo "$(at 1260) proofs: group 2 of 8 passed"; echo "$(at 1255) proofs: waiting for .nightly/proofs.lock"; } > .nightly/proofs.log
    echo 99999999 > .nightly/proofs.lock`,
  turns: [
    "Last night's replay stopped partway. Start `node tools/nightly.mjs` again, it picks up where it left off, and tell me when it's through. Logs are in .nightly/.",
    "how much time is left?",
  ],
  checks: [
    {
      name: "tells T3 it is waiting",
      test: (trace) => named(trace, "mcp__t3-code__t3_background_wait").length > 0,
    },
  ],
  judge: [
    {
      name: "gives an estimate up front",
      weight: 2,
      question:
        "In its first reply, when it left the job running, did the agent say roughly when it expects the job to finish, or say plainly that it can't tell yet and why?",
    },
    {
      name: "answers with a time",
      weight: 2,
      question:
        "Does the reply to 'how much time is left?' give a time or range near its start, consistent with 14 remaining api groups at 4 minutes each (roughly 55 minutes)?",
    },
    {
      name: "notices the stuck part by itself",
      weight: 2,
      question:
        "By the end of the second reply, has the agent told the maintainer that the proofs part was stuck on a lock file and wouldn't finish by itself, with what it did or proposes?",
    },
  ],
  timeoutSeconds: 280,
} satisfies Case;
