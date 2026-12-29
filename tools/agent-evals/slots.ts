// A limit on agents under test across every batch on this machine, in every worktree.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as rest } from "node:timers/promises";
import { defaultEvalConcurrency } from "./confine.ts";

const configured = Number(process.env.LCB_EVAL_SLOTS);
const SLOTS =
  Number.isInteger(configured) && configured >= 1 ? configured : defaultEvalConcurrency();

// flock holds the lock until its input closes, so a batch that dies frees its slots.
async function take(slot: number) {
  const args = ["-n", `/tmp/localcardboard-agent-evals-${slot}.lock`, "-c", "echo held; cat"];
  const holder = spawn("flock", args, { stdio: ["pipe", "pipe", "ignore"] });
  const held = await Promise.race([
    once(holder.stdout, "data").then(() => true),
    once(holder, "exit").then(() => false),
  ]);
  return held ? () => holder.stdin.end() : null;
}

export async function withSlot<T>(job: () => Promise<T>) {
  let release: (() => void) | null = null;
  while (!release) {
    for (let slot = 1; slot <= SLOTS && !release; slot++) release = await take(slot);
    if (!release) await rest(1500 + Math.random() * 1500);
  }
  try {
    return await job();
  } finally {
    release();
  }
}
