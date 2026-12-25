// PreToolUse hook: a Linear call runs only once the whole linear skill is in this agent's context.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

type HookInput = {
  cwd?: string;
  transcript_path?: string;
  agent_id?: string;
};

type HookDecision = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse";
    permissionDecision: "deny";
    permissionDecisionReason: string;
  };
};

function* strings(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object") {
    for (const child of Object.values(value)) yield* strings(child);
  }
}

function findFile(dir: string, filename: string): string | undefined {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isFile() && entry.name === filename) return full;
    if (entry.isDirectory()) {
      const nested = findFile(full, filename);
      if (nested) return nested;
    }
  }
  return undefined;
}

function stripFrontmatter(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim();
}

function hasFullSkill(transcript: string, skillBody: string): boolean {
  let seen: string[] = [];
  for (const line of transcript.split("\n")) {
    if (!line.trim()) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    if (record.subtype === "compact_boundary") {
      seen = [];
      continue;
    }
    seen.push(...strings(record.message), ...strings(record.attachment));
  }
  const context = seen.join("\n");
  return skillBody.split("\n").every((line) => line.trim() === "" || context.includes(line.trim()));
}

export function evaluateLinearSkillHook(
  input: HookInput,
  projectDir?: string,
): HookDecision | null {
  const root = projectDir ?? input.cwd;
  if (!root || !input.transcript_path) return null;

  const skillPath = join(root, ".agents/skills/linear/SKILL.md");
  const skill = stripFrontmatter(readFileSync(skillPath, "utf8"));
  if (!skill) return null;

  // transcript_path is the parent's, even inside a subagent.
  const transcriptPath = input.agent_id
    ? findFile(
        join(input.transcript_path.replace(/\.jsonl$/, ""), "subagents"),
        `agent-${input.agent_id}.jsonl`,
      )
    : input.transcript_path;
  if (!transcriptPath) return null;

  const transcript = readFileSync(transcriptPath, "utf8");
  if (hasFullSkill(transcript, skill)) return null;

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `This Linear call did not run because the full linear skill is not in your context. Here it is, so you don't need to open it. Follow it, then make the call again if it still applies.\n\n${skill}`,
    },
  };
}

if (import.meta.main) {
  try {
    const input = JSON.parse(readFileSync(0, "utf8")) as HookInput;
    const decision = evaluateLinearSkillHook(input, process.env.CLAUDE_PROJECT_DIR);
    if (decision) console.log(JSON.stringify(decision));
  } catch (error) {
    console.error(`linear skill hook skipped: ${String(error)}`); // Fail open.
  }
}
