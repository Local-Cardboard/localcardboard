// PreToolUse hook: a Linear call runs only once the whole linear skill is in this agent's context.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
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

type LineMatch = {
  lineOffset: number;
  afterLineOffset: number;
  bytes: Buffer;
};

const CHUNK_SIZE = 1024 * 1024;
const COMPACT_NEEDLE = Buffer.from("compact_boundary");
// Printable ASCII excluding characters that JSON encoders may escape (", &, /, <, >, \).
const SAFE_ASCII = /^[\x20\x21\x23-\x25\x27-\x2e\x30-\x3b\x3d\x3f-\x5b\x5d-\x7e]+$/;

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

function readInto(fd: number, buf: Buffer, offset: number, length: number): Buffer {
  let filled = 0;
  while (filled < length) {
    const n = readSync(fd, buf, filled, length - filled, offset + filled);
    if (n === 0) return buf.subarray(0, filled);
    filled += n;
  }
  return buf.subarray(0, length);
}

function pickSentinelIndex(required: string[], remaining: Set<number>): number {
  let bestSafe = -1;
  let bestAny = -1;
  for (const idx of remaining) {
    const line = required[idx]!;
    if (bestAny === -1 || line.length > required[bestAny]!.length) bestAny = idx;
    if (SAFE_ASCII.test(line) && (bestSafe === -1 || line.length > required[bestSafe]!.length)) {
      bestSafe = idx;
    }
  }
  return bestSafe !== -1 ? bestSafe : bestAny;
}

function needleForLine(line: string): Buffer {
  return Buffer.from(JSON.stringify(line).slice(1, -1));
}

function parseRecord(bytes: Buffer): Record<string, unknown> | null {
  const text = bytes.toString("utf8").trim();
  if (!text) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
}

function matchRecord(
  record: Record<string, unknown>,
  required: string[],
  remaining: Set<number>,
): boolean {
  let matchedAny = false;
  for (const root of [record.message, record.attachment]) {
    if (root === undefined) continue;
    for (const text of strings(root)) {
      for (const idx of remaining) {
        if (text.includes(required[idx]!)) {
          remaining.delete(idx);
          matchedAny = true;
          if (remaining.size === 0) return true;
        }
      }
    }
  }
  return matchedAny;
}

/**
 * Iterates candidate lines in [startOffset, endOffset) in strict reverse order, yielding only
 * lines whose raw UTF-8 bytes contain at least one of the provided needles.
 */
function* candidateLinesBackward(
  fd: number,
  startOffset: number,
  endOffset: number,
  needleA: Buffer | null,
  needleB: Buffer | null,
): Generator<LineMatch> {
  let pos = endOffset;
  let tail: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  const chunkBuf = Buffer.allocUnsafe(Math.min(CHUNK_SIZE, Math.max(1, endOffset - startOffset)));

  while (pos > startOffset) {
    const chunkStart = Math.max(startOffset, pos - CHUNK_SIZE);
    const chunk = readInto(fd, chunkBuf, chunkStart, pos - chunkStart);
    const buf: Buffer<ArrayBufferLike> = tail.length > 0 ? Buffer.concat([chunk, tail]) : chunk;

    let complete: Buffer<ArrayBufferLike>;
    let completeFileOffset: number;
    if (chunkStart > startOffset) {
      const firstNl = buf.indexOf(0x0a);
      if (firstNl === -1) {
        tail = buf === chunk ? Buffer.from(buf) : buf;
        pos = chunkStart;
        continue;
      }
      tail = Buffer.from(buf.subarray(0, firstNl + 1));
      complete = buf.subarray(firstNl + 1);
      completeFileOffset = chunkStart + firstNl + 1;
    } else {
      tail = Buffer.alloc(0);
      complete = buf;
      completeFileOffset = startOffset;
    }
    pos = chunkStart;

    let searchEnd = complete.length;
    while (searchEnd > 0) {
      const idxA = needleA ? complete.lastIndexOf(needleA, searchEnd - 1) : -1;
      const idxB = needleB ? complete.lastIndexOf(needleB, searchEnd - 1) : -1;
      const matchIdx = Math.max(idxA, idxB);
      if (matchIdx === -1) break;

      const prevNl = matchIdx > 0 ? complete.lastIndexOf(0x0a, matchIdx - 1) : -1;
      const lineStart = prevNl + 1;
      const nextNl = complete.indexOf(0x0a, matchIdx);
      const lineEnd = nextNl === -1 ? complete.length : nextNl;
      searchEnd = prevNl === -1 ? 0 : prevNl;

      yield {
        lineOffset: completeFileOffset + lineStart,
        afterLineOffset: completeFileOffset + (nextNl === -1 ? lineEnd : nextNl + 1),
        bytes: complete.subarray(lineStart, lineEnd),
      };
    }
  }
}

function scanRangeForSkill(
  fd: number,
  startOffset: number,
  endOffset: number,
  required: string[],
): boolean {
  const remaining = new Set<number>(required.map((_, i) => i));
  const firstSentinelIdx = pickSentinelIndex(required, remaining);
  const firstSentinelNeedle = needleForLine(required[firstSentinelIdx]!);
  const seenOffsets = new Set<number>();
  let boundaryOffset = startOffset;
  let foundFirstSentinel = false;

  // Pass 1: single backward scan from EOF looking for compact_boundary or the first sentinel.
  for (const line of candidateLinesBackward(
    fd,
    startOffset,
    endOffset,
    COMPACT_NEEDLE,
    firstSentinelNeedle,
  )) {
    const record = parseRecord(line.bytes);
    if (!record) continue;
    if (record.subtype === "compact_boundary") {
      boundaryOffset = line.afterLineOffset;
      break;
    }
    if (matchRecord(record, required, remaining)) {
      seenOffsets.add(line.lineOffset);
      if (!remaining.has(firstSentinelIdx)) foundFirstSentinel = true;
      if (remaining.size === 0) return true;
    }
  }

  if (!foundFirstSentinel) return false;

  // Split-read fallback: Pass 1 walked back to boundaryOffset (or startOffset if no compaction),
  // so search [boundaryOffset, endOffset) for each remaining sentinel until all match or one is
  // proven absent.
  while (remaining.size > 0) {
    const sentinelIdx = pickSentinelIndex(required, remaining);
    const sentinel = required[sentinelIdx]!;
    const sentinelNeedle = needleForLine(sentinel);
    const escapeNeedle = /[^\x20-\x7e]/.test(sentinel)
      ? Buffer.from("\\u")
      : sentinel.includes("/")
        ? Buffer.from("\\/")
        : null;
    for (const line of candidateLinesBackward(
      fd,
      boundaryOffset,
      endOffset,
      sentinelNeedle,
      escapeNeedle,
    )) {
      if (seenOffsets.has(line.lineOffset)) continue;
      const record = parseRecord(line.bytes);
      if (!record || record.subtype === "compact_boundary") continue;
      if (matchRecord(record, required, remaining)) {
        seenOffsets.add(line.lineOffset);
        if (remaining.size === 0) return true;
      }
    }
    if (remaining.has(sentinelIdx)) return false;
  }

  return true;
}

function hasFullSkillInFile(transcriptPath: string, skillBody: string): boolean {
  const required = [
    ...new Set(
      skillBody
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
    ),
  ];
  if (required.length === 0) return true;

  const fd = openSync(transcriptPath, "r");
  try {
    const fileSize = fstatSync(fd).size;
    if (fileSize === 0) return false;
    return scanRangeForSkill(fd, 0, fileSize, required);
  } finally {
    closeSync(fd);
  }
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

  if (hasFullSkillInFile(transcriptPath, skill)) return null;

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
