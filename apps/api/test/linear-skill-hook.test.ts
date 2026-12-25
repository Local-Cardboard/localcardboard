import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateLinearSkillHook } from "../../../tools/linear-skill-hook";

const SKILL_BODY = [
  "# Linear",
  "",
  "## Projects and labels",
  "Every issue has one project and one Type label.",
  "",
  "## Maintainer approval",
  "Ask first to close, cancel or delete anything else.",
].join("\n");

const SKILL_FILE = `---\nname: linear\ndescription: Use before any Linear tool call.\n---\n\n${SKILL_BODY}\n`;

const tempDirs: string[] = [];

function setupTempProject() {
  const dir = mkdtempSync(join(tmpdir(), "lcb-linear-hook-"));
  tempDirs.push(dir);
  mkdirSync(join(dir, ".agents/skills/linear"), { recursive: true });
  writeFileSync(join(dir, ".agents/skills/linear/SKILL.md"), SKILL_FILE);
  return dir;
}

function jsonl(entries: unknown[]): string {
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("linear-skill-hook", () => {
  it("allows calls when the full skill body is in the transcript", () => {
    const root = setupTempProject();
    const transcript = join(root, "session.jsonl");
    writeFileSync(
      transcript,
      jsonl([
        { type: "user", message: { content: [{ type: "tool_result", content: SKILL_BODY }] } },
      ]),
    );

    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();
  });

  it("denies with the full skill body on a partial read, then allows once the denial is recorded", () => {
    const root = setupTempProject();
    const transcript = join(root, "session.jsonl");
    const partial = SKILL_BODY.split("\n").slice(0, 4).join("\n");
    writeFileSync(
      transcript,
      jsonl([{ type: "user", message: { content: [{ type: "tool_result", content: partial }] } }]),
    );

    const decision = evaluateLinearSkillHook({ cwd: root, transcript_path: transcript });
    expect(decision?.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(decision?.hookSpecificOutput.permissionDecisionReason).toContain(SKILL_BODY);

    writeFileSync(
      transcript,
      jsonl([
        { type: "user", message: { content: [{ type: "tool_result", content: partial }] } },
        {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                content: decision!.hookSpecificOutput.permissionDecisionReason,
              },
            ],
          },
        },
      ]),
    );

    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();
  });

  it("resets on compact_boundary and accepts re-attached skills in attachment", () => {
    const root = setupTempProject();
    const transcript = join(root, "session.jsonl");
    writeFileSync(
      transcript,
      jsonl([
        { type: "user", message: { content: SKILL_BODY } },
        { type: "system", subtype: "compact_boundary" },
        { type: "assistant", message: { content: "Resuming after compaction." } },
      ]),
    );

    const afterCompact = evaluateLinearSkillHook({ cwd: root, transcript_path: transcript });
    expect(afterCompact?.hookSpecificOutput.permissionDecision).toBe("deny");

    writeFileSync(
      transcript,
      jsonl([
        { type: "user", message: { content: SKILL_BODY } },
        { type: "system", subtype: "compact_boundary" },
        { type: "attachment", attachment: { type: "invoked_skills", content: SKILL_BODY } },
      ]),
    );

    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();
  });

  it("checks the nested subagent transcript when agent_id is set instead of the parent's", () => {
    const root = setupTempProject();
    const parentTranscript = join(root, "session.jsonl");
    writeFileSync(parentTranscript, jsonl([{ type: "user", message: { content: SKILL_BODY } }]));

    const nestedDir = join(root, "session", "subagents", "workflows");
    mkdirSync(nestedDir, { recursive: true });
    const childTranscript = join(nestedDir, "agent-abc123.jsonl");
    writeFileSync(
      childTranscript,
      jsonl([{ type: "user", message: { content: "File an issue" } }]),
    );

    const denied = evaluateLinearSkillHook({
      cwd: root,
      transcript_path: parentTranscript,
      agent_id: "abc123",
    });
    expect(denied?.hookSpecificOutput.permissionDecision).toBe("deny");

    writeFileSync(childTranscript, jsonl([{ type: "user", message: { content: SKILL_BODY } }]));
    expect(
      evaluateLinearSkillHook({
        cwd: root,
        transcript_path: parentTranscript,
        agent_id: "abc123",
      }),
    ).toBeNull();
  });

  it("fails open on missing transcript or bad JSON via CLI", () => {
    const root = setupTempProject();
    const missing = spawnSync("node", ["tools/linear-skill-hook.ts"], {
      cwd: join(import.meta.dirname, "../../.."),
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      input: JSON.stringify({ cwd: root, transcript_path: join(root, "missing.jsonl") }),
      encoding: "utf8",
    });
    expect(missing.status).toBe(0);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("linear skill hook skipped");

    const badJson = spawnSync("node", ["tools/linear-skill-hook.ts"], {
      cwd: join(import.meta.dirname, "../../.."),
      env: { ...process.env, CLAUDE_PROJECT_DIR: root },
      input: "{not json",
      encoding: "utf8",
    });
    expect(badJson.status).toBe(0);
    expect(badJson.stdout).toBe("");
    expect(badJson.stderr).toContain("linear skill hook skipped");
  });

  it("ignores compact_boundary text in normal messages and non-message fields, and handles split reads across large chunks", () => {
    const root = setupTempProject();
    const cacheDir = join(root, ".cache");
    vi.stubEnv("LCB_LINEAR_SKILL_CACHE_DIR", cacheDir);
    const transcript = join(root, "edge.jsonl");
    const lines = SKILL_BODY.split("\n");
    const firstHalf = lines.slice(0, 4).join("\n");
    const secondHalf = lines.slice(4).join("\n");
    // Exceeds the 1 MB chunk size in one line to exercise multi-chunk line assembly.
    const hugeLine = { type: "assistant", message: { content: "z".repeat(1_200_000) } };

    // Skill text only outside message/attachment must still deny.
    writeFileSync(transcript, jsonl([{ type: "user", ignored: SKILL_BODY }]));
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");

    // Split across two entries separated by a >1 MB line and a message mentioning "compact_boundary".
    writeFileSync(
      transcript,
      jsonl([
        { type: "user", message: { content: firstHalf } },
        hugeLine,
        { type: "user", message: { content: secondHalf } },
        { type: "assistant", message: { content: "Discussing subtype: compact_boundary in code" } },
      ]),
    );
    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();

    // Real compact_boundary between the two halves must deny.
    writeFileSync(
      transcript,
      jsonl([
        { type: "user", message: { content: firstHalf } },
        { type: "system", subtype: "compact_boundary" },
        { type: "user", message: { content: secondHalf } },
      ]),
    );
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");
  });

  it("caches large transcripts across appends and invalidates on rewrite, truncation, compaction, and skill edits", () => {
    const root = setupTempProject();
    const cacheDir = join(root, ".cache");
    vi.stubEnv("LCB_LINEAR_SKILL_CACHE_DIR", cacheDir);
    const transcript = join(root, "large.jsonl");
    const filler = jsonl(
      Array.from({ length: 40 }, (_, i) => ({
        type: "assistant",
        message: { content: `turn ${i} ${"x".repeat(2000)}` },
      })),
    );
    const skillEntry = jsonl([{ type: "user", message: { content: SKILL_BODY } }]);
    const emptyEntry = jsonl([{ type: "user", message: { content: "" } }]);
    const sameLengthNonSkill = jsonl([
      {
        type: "user",
        message: {
          content: "y".repeat(Buffer.byteLength(skillEntry) - Buffer.byteLength(emptyEntry)),
        },
      },
    ]);
    expect(Buffer.byteLength(sameLengthNonSkill)).toBe(Buffer.byteLength(skillEntry));

    // Cold scan populates the cache on >=64 KB transcripts.
    writeFileSync(transcript, `${filler}${skillEntry}${filler}`);
    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();
    expect(readdirSync(cacheDir).filter((f) => f.endsWith(".json"))).toHaveLength(1);

    // Same-size in-place rewrite removing the skill must invalidate the cache immediately.
    writeFileSync(transcript, `${filler}${sameLengthNonSkill}${filler}`);
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");

    // Append-only growth: still denied after ordinary append, allowed once skill is appended.
    appendFileSync(transcript, jsonl([{ type: "assistant", message: { content: "more work" } }]));
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");
    appendFileSync(transcript, skillEntry);
    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();

    // Appending a real compact_boundary invalidates the cached allow; re-attaching allows again.
    appendFileSync(transcript, jsonl([{ type: "system", subtype: "compact_boundary" }]));
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");
    appendFileSync(
      transcript,
      jsonl([{ type: "attachment", attachment: { type: "invoked_skills", content: SKILL_BODY } }]),
    );
    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();

    // Truncating to a smaller transcript without the skill must deny.
    writeFileSync(transcript, jsonl([{ type: "user", message: { content: "fresh short file" } }]));
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");

    // Editing SKILL.md invalidates the cached allow on a large transcript.
    writeFileSync(transcript, `${filler}${skillEntry}${filler}`);
    expect(evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })).toBeNull();
    appendFileSync(join(root, ".agents/skills/linear/SKILL.md"), "\nNever skip this new rule.\n");
    expect(
      evaluateLinearSkillHook({ cwd: root, transcript_path: transcript })?.hookSpecificOutput
        .permissionDecision,
    ).toBe("deny");
  });
});
