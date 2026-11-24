#!/usr/bin/env node
// Graphify's git hooks skip linked worktrees. At turn end, refresh the session's checkout
// if its graph is stale. Codex runs this hook from the main checkout.
// A failed or timed-out update lets the turn end silently and leaves the state for a retry.
import { readCall } from "./call.mjs";
import { updateStaleGraph } from "./stale-graph.mjs";

try {
  const call = await readCall();
  updateStaleGraph(call.cwd, {
    graphify: process.env.LCB_GRAPHIFY || "/home/lcb-claude/.local/bin/graphify",
    cutoffMs: Number(process.env.LCB_GRAPHIFY_CUTOFF_MS) || 50_000,
  });
} catch {}
process.exit(0);
