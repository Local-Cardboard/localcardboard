import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateForegroundWait, longestSleep } from "../../../tools/foreground-wait-hook";

const HOOK = join(import.meta.dirname, "../../../tools/foreground-wait-hook.ts");

describe("foreground-wait-hook", () => {
  it.each([
    ["a sleep before reading a log", "sleep 45; cat /var/tmp/run.log", 45],
    ["a sleep after other work", "git status --short\nsleep 100; tail -2 run.log", 100],
    ["minutes", "sleep 2m && cat run.log", 120],
    [
      "a polling loop",
      "for i in $(seq 1 55); do grep -q real run.log && break; sleep 5; done; cat run.log",
      5,
    ],
    ["a loop that polls GitHub", "until gh run view 1 | grep -q done; do\n  sleep 20\ndone", 20],
    [
      "a job it starts and then guesses at",
      "nohup bash run.sh > run.log 2>&1 & sleep 95; cat run.log",
      95,
    ],
    ["a script passed to bash", "timeout 200 bash -c 'sleep 60; cat run.log'", 60],
  ])("refuses %s", (_, command, seconds) => {
    expect(longestSleep(command)).toBe(seconds);
  });

  it.each([
    ["a wait for a server to start", "node server.mjs & sleep 3; curl -s localhost:3000"],
    ["a loop until a server answers", "until curl -sf localhost:3000; do sleep 1; done"],
    ["a script that sleeps, being written", "cat > run.sh <<'E'\nsleep 60\nE\nbash -n run.sh"],
    ["a script that sleeps, being edited", "sed -i 's/; sleep 10; echo/; sleep 20; echo/' run.sh"],
    ["a search for the word", 'grep -rn "sleep 60" tools'],
    ["a limit on another command", "node job.mjs & P=$!; ( sleep 240; kill $P ) & wait $P"],
    ["a wait for the job itself", 'timeout 300 tail --pid="$pid" -f /dev/null; cat run.log'],
  ])("allows %s", (_, command) => {
    expect(longestSleep(command)).toBe(0);
  });

  it("allows any wait in the background", () => {
    const command = "until grep -q done run.log; do sleep 30; done";
    expect(evaluateForegroundWait({ tool_input: { command, run_in_background: true } })).toBeNull();
  });

  it("tells a subagent to wait for the job, as nothing wakes it", () => {
    const reason = (agent_id?: string) =>
      evaluateForegroundWait({ tool_input: { command: "sleep 60" }, agent_id })?.hookSpecificOutput
        .permissionDecisionReason;
    expect(reason()).toContain("run_in_background: true");
    expect(reason("a1")).toContain("tail --pid");
    expect(reason("a1")).not.toContain("run_in_background");
  });

  it("answers Claude Code on stdout, and lets the call through when its input is broken", () => {
    const run = (input: string) => spawnSync("node", [HOOK], { input, encoding: "utf8" });
    const refused = run(JSON.stringify({ tool_input: { command: "sleep 60" } }));
    expect(JSON.parse(refused.stdout)).toMatchObject({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny" },
    });
    expect(run("not json")).toMatchObject({ status: 0, stdout: "" });
  });
});
