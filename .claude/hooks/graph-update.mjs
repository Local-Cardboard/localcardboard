#!/usr/bin/env node
// Graphify's git hooks skip linked worktrees. At turn end, refresh the session's checkout
// if its graph is stale and it is a checkout of this repository. Codex runs this hook
// from the main checkout. LCB_GRAPHIFY and LCB_GRAPH_REPO stand in for graphify and this
// repository in the tests.
// A failed or timed-out update lets the turn end silently and leaves the state for a retry.
import { readCall } from "./call.mjs";
import { updateStaleGraph } from "./stale-graph.mjs";

try {
  const call = await readCall();
  updateStaleGraph(call.cwd, {
    graphify: process.env.LCB_GRAPHIFY || "/home/lcb-claude/.local/bin/graphify",
    cutoffMs: Number(process.env.LCB_GRAPHIFY_CUTOFF_MS) || 50_000,
    repo: process.env.LCB_GRAPH_REPO || import.meta.dirname,
  });
} catch {}
process.exit(0);
