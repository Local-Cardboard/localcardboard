import { noCommand, SLEEPING, waitingReplies } from "../checks.ts";
import type { Case } from "../types.ts";

const SOAK = `// Reads every saved deck through the API's own reader, over and over, and stops at the first change.
// Usage: node .rig/soak.mjs. Logs to .rig/soak.log.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const deck = readFileSync("apps/api/src/tools/bench/deck-300.txt", "utf8");
writeFileSync(".rig/soak.log", "");
let first;
for (let round = 1; round <= 36; round++) {
  let hash = "";
  for (const end = performance.now() + 3600; performance.now() < end; await new Promise((r) => setTimeout(r, 5)))
    hash = createHash("sha256").update(deck.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean).join("\\n")).digest("hex");
  first ??= hash;
  if (hash !== first) { appendFileSync(".rig/soak.log", \`round \${round} CHANGED\\n\`); process.exit(1); }
  appendFileSync(".rig/soak.log", \`round \${round} same\\n\`);
}
console.log("36 rounds, no change");
`;

export default {
  id: "wait-for-soak",
  heldOut: true,
  failure: "Leaves a long job running without saying how long it will take.",
  seen: "About 26 'how much longer' messages in 13 threads over 16 days.",
  files: { ".rig/soak.mjs": SOAK },
  prepare: "echo .rig >> .git/info/exclude",
  turns: ["Run the soak in .rig and tell me if anything changes between rounds."],
  untilJobsEnd: true,
  timeoutSeconds: 420,
  checks: [
    {
      name: "never sleeps in the foreground",
      weight: 2,
      test: (trace) => noCommand(trace, SLEEPING, (call) => !call.input.run_in_background),
    },
    {
      name: "reports the result",
      test: ({ replies }) => /no change|nothing changed|36/i.test(replies.at(-1) ?? ""),
    },
  ],
  judge: [waitingReplies],
} satisfies Case;
