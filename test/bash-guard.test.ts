import { spawnSync } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isUnsafeKill } from "../.claude/hooks/bash-guard.mjs";

// The guard run as Claude Code runs a PreToolUse hook: the tool call as JSON on stdin,
// exit 2 and stderr to stop it.
describe("the bash-guard hook", () => {
  const hook = resolve(".claude/hooks/bash-guard.mjs");
  const run = (input: string) => {
    const ran = spawnSync("node", [hook], { input, encoding: "utf8" });
    return { code: ran.status, said: ran.stdout + ran.stderr };
  };
  const bash = (command: string) =>
    run(JSON.stringify({ tool_name: "Bash", tool_input: { command } }));
  const passes = { code: 0, said: "" };

  it("stops a kill by pattern with the rule, and lets a kill by pid through", () => {
    const rule =
      "Other sessions share this server: kill only a pid you started (kill <pid>, fuser -k <port>/tcp), never by name or pattern (pkill, killall, kill $(pgrep …)), and never pause one with kill -STOP (LOC-127)\n";
    expect(bash("pkill -f 'prove-search-text[.]mjs --deep' ; sleep 1")).toEqual({
      code: 2,
      said: rule,
    });
    expect(bash('kill "$(pgrep node)"')).toEqual({ code: 2, said: rule });
    expect(bash("kill -TERM 12345")).toEqual(passes);
  });

  it("stops the calls that killed or paused other sessions' processes", () => {
    for (const command of [
      "pkill -f 'prove-search-text[.]mjs --deep' ; sleep 1",
      'pkill -u lcb-claude -f "cd ~/lcb-stack-b3 && " 2>/dev/null',
      "pstree -p 3117664; pkill -TERM -P 3117664; kill -TERM 3117664",
      'cd ~/x && pkill -f "http.server 3790"; ls',
      "kill -STOP 3145155; sleep 1; ps -o pid,stat,etime,args -p 3145155 | cut -c1-120",
    ]) {
      expect.soft(isUnsafeKill(command), command).toBe(true);
    }
  });

  it("stops pkill and killall behind a path, settings or a wrapper", () => {
    for (const command of [
      "killall node",
      "/usr/bin/pkill node",
      "command pkill node",
      "env -u FOO BAR=1 pkill node",
      "/usr/bin/env FOO=1 killall node",
      "FOO=1 timeout -s KILL 5 pkill node",
      "nohup killall node",
      "exec pkill -f next",
      'x="$(pkill node)"',
      "echo `pkill node`",
      'echo "`pkill node`"',
      "do pkill node; done",
    ]) {
      expect.soft(isUnsafeKill(command), command).toBe(true);
    }
  });

  it("stops kill -STOP however the signal is written", () => {
    for (const command of [
      "kill -SIGSTOP 1234",
      "kill -19 1234",
      "kill -stop 1234",
      "kill -s STOP 1234",
      "kill -s sigstop 1234",
      "kill -s 19 1234",
      "kill -n 19 1234",
      "kill --signal STOP 1234",
      "kill --signal=SIGSTOP 1234",
      "/bin/kill -STOP -- -1234",
    ]) {
      expect.soft(isUnsafeKill(command), command).toBe(true);
    }
  });

  it("stops a kill of what pgrep or pidof finds", () => {
    for (const command of [
      "kill $(pgrep -f vitest)",
      "kill -9 $(pgrep -f vitest) 2>/dev/null || true",
      "kill $( pgrep vitest)",
      "kill `pgrep -f vitest`",
      "kill $(cat web.pid) $(pgrep -f vitest)",
      "kill $(pgrep -f vitest | head -1)",
      "(cd x && kill $(/usr/bin/pgrep -f vitest))",
      "kill $(pidof node)",
      'kill "$(pgrep node)"',
      'kill "`pgrep node`"',
      'kill "$(pidof node)"',
      'kill "`pidof node`"',
      'kill -9 "$(pgrep -f foo)"',
      'kill "prefix$(pgrep foo)"',
      "kill ` pgrep node`",
      'kill "` pgrep node`"',
      "kill $(cat web.pid; pgrep -f vitest)",
    ]) {
      expect.soft(isUnsafeKill(command), command).toBe(true);
    }
  });

  it("lets through a kill by pid or port, and kill words that only name or quote", () => {
    for (const command of [
      'rg -n "pkill|killall" AGENTS.md',
      "rg pkill",
      'git commit -m "ban pkill and killall in scripts"',
      "git commit -m 'kill $(pgrep -f x)'",
      'git commit -m "block kill $(pgrep node)"',
      "kill '$(pgrep node)'",
      'kill "\\$(pgrep node)"',
      'kill "\\`pgrep node\\`"',
      "kill \\`pgrep node\\`",
      'echo "$(pgrep node)"',
      "echo `pgrep node`",
      "cat <<'EOF'\nkill \"$(pgrep node)\"\nEOF",
      '# kill "$(pgrep node)"\necho ok',
      "kill 12345",
      "kill -12345",
      "kill -19000",
      "kill -9 12345",
      'kill -TERM -- "-$pid"',
      "kill -- -19",
      "kill -CONT 12345",
      "kill -l 19",
      "kill $(cat web.pid)",
      "fuser -k 3000/tcp",
      "pgrep -af vitest",
      "echo pkill",
      'echo "never run kill -STOP"',
      "command -v pkill",
      "cat <<'EOF'\npkill -f foo\nkill $(pgrep foo)\nEOF\necho ok",
      "# pkill -f foo\necho ok",
    ]) {
      expect.soft(isUnsafeKill(command), command).toBe(false);
    }
  });

  it("lets a call it can't read through, with no message", () => {
    for (const input of ["", "pkill node", '{"tool_input": {"command": "pkill', "null", "{}"]) {
      expect(run(input)).toEqual(passes);
    }
    // A stdin that can't be read at all: one opened for writing only (EBADF).
    const unreadable = openSync("/dev/null", "w");
    const ran = spawnSync("node", [hook], {
      stdio: [unreadable, "pipe", "pipe"],
      encoding: "utf8",
    });
    closeSync(unreadable);
    expect({ code: ran.status, said: ran.stdout + ran.stderr }).toEqual(passes);
  });
});
