import { readFileSync } from "node:fs";

const REFUSAL = "REFUSE_SCRYFALL";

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

const underRefusal = startedUnderRefusal();

export function refusesScryfall(): boolean {
  return Boolean(process.env[REFUSAL]) || underRefusal;
}
