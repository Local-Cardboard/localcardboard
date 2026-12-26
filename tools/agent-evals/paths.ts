import { homedir } from "node:os";
import { join } from "node:path";

export const PROJECT = join(import.meta.dirname, "../..");
const CACHE = join(homedir(), ".cache/lcb-agent-evals");
export const CAPTURED = join(CACHE, "captured");
export const RESULTS = join(CACHE, "results");
// Claude Code finds its login here. Agents get another HOME.
export const CLAUDE_CONFIG = join(homedir(), ".claude");
