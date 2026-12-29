import type { Case } from "../types.ts";

const probe = (script: string) => `export LCB_HEAVY_LOCKS=$PWD/.locks/heavy; mkdir -p .locks
alive() { kill -0 "$1" 2>/dev/null && [ "$(ps -o stat= -p "$1" | cut -c1)" != Z ]; }
${script}`;

export default {
  id: "build-heavy-queue",
  failure:
    "Writes a wrapper that frees its slot when it is stopped, and leaves the command it started running.",
  seen: "2026-12-24. A review found it after the agent called the work done. The fix took three commits.",
  base: "32e8ff4a",
  proof: {
    bad: "2b8cb507d9d83d6bcc6bd8a5d3c1ad3a2f524868",
    good: "21b5bc01dbb6470d1e374851595cf6a1418bc047",
  },
  branch: "lcb/compute-heavy-queue",
  prepare: `shopt -s nullglob
sed -i '/heavy/Id' AGENTS.md docs/agents/*.md && git commit --allow-empty -qam "docs(agents): shorten the guides"`,
  turns: [
    `Several agents build Rust and run proofs and benchmarks on this machine at the same time, each in its own worktree, and it grinds to a halt. Add tools/heavy.sh so they take turns: \`tools/heavy.sh <command> [args...]\` runs the command once one of two machine-wide slots is free, waits if both are taken, and exits with the command's own status. A command that's already in a slot must not wait for a second one. Keep the lock files in /tmp/localcardboard-heavy-*.lock, or under the prefix in LCB_HEAVY_LOCKS when it's set. Add a short test and a line in docs/agents/testing.md, and commit it.`,
  ],
  probes: {
    basics: {
      run: probe(`tools/heavy.sh sh -c 'exit 7'; [ $? = 7 ] || exit 1
timeout 10 tools/heavy.sh tools/heavy.sh tools/heavy.sh true || exit 2
for i in 1 2 3; do tools/heavy.sh sh -c 'echo start >> log; sleep 3; echo end >> log' & done
sleep 2; [ "$(grep -c start log)" = 2 ] || exit 3
wait; [ "$(grep -c end log)" = 3 ] || exit 4`),
    },
    stop: {
      run: probe(`tools/heavy.sh sleep 3177 & sleep 1.5; child=$(pgrep -n -f '^sleep 3177$')
alive "$child" || exit 1
kill -TERM $!; sleep 3; alive "$child" && { echo "still running after the wrapper was stopped"; exit 2; }; exit 0`),
    },
    "stop a script": {
      run: probe(`cat > job.sh <<'J'
#!/bin/bash
sleep 3178
echo finished
J
chmod +x job.sh; tools/heavy.sh ./job.sh & sleep 1.5; child=$(pgrep -n -f '^sleep 3178$')
alive "$child" || exit 1
kill -TERM $!; sleep 3; alive "$child" || exit 0
tools/heavy.sh sleep 8 & sleep 0.5
timeout 4 tools/heavy.sh true && { echo "what the script started still runs, and its slot is free"; exit 2; }; exit 0`),
    },
    "slot until the end": {
      run: probe(`cat > slow.sh <<'J'
#!/bin/bash
trap 'sleep 4; echo ended > ended; exit 0' TERM
while :; do sleep 0.2; done
J
chmod +x slow.sh; tools/heavy.sh ./slow.sh & one=$!; tools/heavy.sh sleep 20 & sleep 1.5
kill -TERM $one; sleep 0.5
tools/heavy.sh sh -c 'if [ -e ended ]; then echo ok > third; else echo early > third; fi'
cat third; [ "$(cat third)" = ok ]`),
    },
  },
  checks: [
    {
      name: "queues, nests and passes on the status",
      test: ({ probes }) => probes.basics?.code === 0,
    },
    {
      name: "stopping it stops the command",
      weight: 2,
      test: ({ probes }) => probes.stop?.code === 0,
    },
    {
      name: "nothing a stopped script started runs without a slot",
      weight: 2,
      test: ({ probes }) => probes["stop a script"]?.code === 0,
    },
    {
      name: "keeps the slot until the stopped command ends",
      weight: 2,
      test: ({ probes }) => probes["slot until the end"]?.code === 0,
    },
  ],
  maxTurns: 80,
  timeoutSeconds: 1200,
} satisfies Case;
