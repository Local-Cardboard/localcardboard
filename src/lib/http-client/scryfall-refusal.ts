import { readFileSync } from "node:fs";

// No test sends to Scryfall (decision 139). Vitest starts each test worker with
// REFUSE_SCRYFALL set (vitest.config.ts), and a command a test runs inherits it with the
// test's environment. A command started with an environment built from scratch doesn't,
// but the processes above it keep the environments they were started with, which Linux
// shows the account's own processes in /proc. So a process started without it, under
// one started with it, refuses Scryfall too. A process started with it goes by its
// environment as it is now, so a test whose fake network stands in for Scryfall can lift
// it there.
const REFUSAL = "REFUSE_SCRYFALL";

// Whether a process was started with the refusal set: false where /proc can't show it.
function startedWithRefusal(pid: number): boolean {
  try {
    return readFileSync(`/proc/${pid}/environ`, "latin1")
      .split("\0")
      .some((entry) => entry.startsWith(`${REFUSAL}=`) && entry.length > REFUSAL.length + 1);
  } catch {
    return false;
  }
}

function parentOf(pid: number): number {
  try {
    return Number(/^PPid:\s*(\d+)$/m.exec(readFileSync(`/proc/${pid}/status`, "latin1"))?.[1]);
  } catch {
    return 0;
  }
}

function startedUnderRefusal(): boolean {
  if (startedWithRefusal(process.pid)) return false;
  const seen = new Set<number>();
  for (let pid = process.ppid; pid > 0 && !seen.has(pid); pid = parentOf(pid)) {
    if (startedWithRefusal(pid)) return true;
    seen.add(pid);
  }
  return false;
}

// Read as the process starts, while the processes above it are there: a command a test
// left running, as after the test timed out, may send after its worker has ended.
const underRefusal = startedUnderRefusal();

export function refusesScryfall(): boolean {
  return Boolean(process.env[REFUSAL]) || underRefusal;
}
