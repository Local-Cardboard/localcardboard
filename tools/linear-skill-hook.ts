// PreToolUse hook: a Linear call runs only once the whole linear skill is in this agent's context.
import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

type LineProof = {
  offset: number;
  length: number;
  hash: string;
};

type TranscriptCache = {
  version: 1;
  skillHash: string;
  dev: string;
  ino: string;
  scannedSize: number;
  headHash: string;
  midOffset: number;
  midHash: string;
  tailHash: string;
  mtimeNs: string;
  ctimeNs: string;
  hasSkill: boolean;
  boundaryOffset: number;
  missingSentinelIndex: number | null;
  proofs: LineProof[];
};

type LineMatch = {
  lineOffset: number;
  lineLength: number;
  afterLineOffset: number;
  bytes: Buffer;
};

const CHUNK_SIZE = 1024 * 1024;
const SAMPLE_BYTES = 4096;
const CACHE_MIN_BYTES = 64 * 1024;
const DEFAULT_CACHE_DIR = join(tmpdir(), "lcb-linear-skill-hook-cache");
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

function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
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

function readExact(fd: number, offset: number, length: number): Buffer {
  return readInto(fd, Buffer.allocUnsafe(length), offset, length);
}

function hashSlice(fd: number, offset: number, length: number): string {
  return length <= 0 ? "" : sha256(readExact(fd, offset, length));
}

function endsWithNewline(fd: number, fileSize: number): boolean {
  return fileSize > 0 && readExact(fd, fileSize - 1, 1)[0] === 0x0a;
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
        lineLength: lineEnd - lineStart,
        afterLineOffset: completeFileOffset + (nextNl === -1 ? lineEnd : nextNl + 1),
        bytes: complete.subarray(lineStart, lineEnd),
      };
    }
  }
}

function findLastCompactBoundary(fd: number, startOffset: number, endOffset: number): number {
  for (const line of candidateLinesBackward(fd, startOffset, endOffset, COMPACT_NEEDLE, null)) {
    const record = parseRecord(line.bytes);
    if (record?.subtype === "compact_boundary") return line.afterLineOffset;
  }
  return startOffset;
}

type ScanOutcome = {
  hasSkill: boolean;
  boundaryOffset: number;
  missingSentinelIndex: number | null;
  proofs: LineProof[];
};

function scanRangeForSkill(
  fd: number,
  startOffset: number,
  endOffset: number,
  required: string[],
): ScanOutcome {
  const remaining = new Set<number>(required.map((_, i) => i));
  const firstSentinelIdx = pickSentinelIndex(required, remaining);
  const firstSentinelNeedle = needleForLine(required[firstSentinelIdx]!);
  const proofs: LineProof[] = [];
  let boundaryOffset = startOffset;
  let foundFirstSentinel = false;
  let earliestMatchedOffset = endOffset;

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
      proofs.push({
        offset: line.lineOffset,
        length: line.lineLength,
        hash: sha256(line.bytes),
      });
      earliestMatchedOffset = line.lineOffset;
      if (!remaining.has(firstSentinelIdx)) foundFirstSentinel = true;
      if (remaining.size === 0) {
        return { hasSkill: true, boundaryOffset: startOffset, missingSentinelIndex: null, proofs };
      }
    }
  }

  if (!foundFirstSentinel) {
    return {
      hasSkill: false,
      boundaryOffset,
      missingSentinelIndex: firstSentinelIdx,
      proofs: [],
    };
  }

  // Split-read fallback: the first sentinel matched, but other required lines were not on that
  // entry. Locate the real compact_boundary before earliestMatchedOffset, then search [boundary, end)
  // for each remaining sentinel until either all match or one is proven absent.
  if (boundaryOffset === startOffset && earliestMatchedOffset > startOffset) {
    boundaryOffset = findLastCompactBoundary(fd, startOffset, earliestMatchedOffset);
  }
  const seenOffsets = new Set(proofs.map((p) => p.offset));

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
        proofs.push({
          offset: line.lineOffset,
          length: line.lineLength,
          hash: sha256(line.bytes),
        });
        if (remaining.size === 0) {
          return { hasSkill: true, boundaryOffset, missingSentinelIndex: null, proofs };
        }
      }
    }
    if (remaining.has(sentinelIdx)) {
      return {
        hasSkill: false,
        boundaryOffset,
        missingSentinelIndex: sentinelIdx,
        proofs: [],
      };
    }
  }

  return { hasSkill: true, boundaryOffset, missingSentinelIndex: null, proofs };
}

function cacheDir(): string {
  return process.env.LCB_LINEAR_SKILL_CACHE_DIR || DEFAULT_CACHE_DIR;
}

function cachePathFor(transcriptPath: string): string {
  return join(cacheDir(), `${sha256(resolve(transcriptPath)).slice(0, 32)}.json`);
}

function readCache(cachePath: string): TranscriptCache | null {
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<TranscriptCache>;
    if (
      parsed.version !== 1 ||
      typeof parsed.skillHash !== "string" ||
      typeof parsed.dev !== "string" ||
      typeof parsed.ino !== "string" ||
      typeof parsed.scannedSize !== "number" ||
      typeof parsed.headHash !== "string" ||
      typeof parsed.midOffset !== "number" ||
      typeof parsed.midHash !== "string" ||
      typeof parsed.tailHash !== "string" ||
      typeof parsed.mtimeNs !== "string" ||
      typeof parsed.ctimeNs !== "string" ||
      typeof parsed.hasSkill !== "boolean" ||
      typeof parsed.boundaryOffset !== "number" ||
      (parsed.missingSentinelIndex !== null && typeof parsed.missingSentinelIndex !== "number") ||
      !Array.isArray(parsed.proofs)
    ) {
      return null;
    }
    return parsed as TranscriptCache;
  } catch {
    return null;
  }
}

function writeCache(cachePath: string, entry: TranscriptCache): void {
  const tmpPath = `${cachePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    mkdirSync(cacheDir(), { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(entry));
    renameSync(tmpPath, cachePath);
  } catch {
    try {
      rmSync(tmpPath, { force: true });
    } catch {
      // Cache failures are harmless; the hook falls back to direct scanning.
    }
  }
}

function verifyPrefixAndProofs(fd: number, fileSize: number, cached: TranscriptCache): boolean {
  if (cached.scannedSize <= 0 || cached.scannedSize > fileSize) return false;
  const headLen = Math.min(SAMPLE_BYTES, cached.scannedSize);
  if (hashSlice(fd, 0, headLen) !== cached.headHash) return false;
  const midLen = Math.min(SAMPLE_BYTES, Math.max(0, cached.scannedSize - cached.midOffset));
  if (hashSlice(fd, cached.midOffset, midLen) !== cached.midHash) return false;
  const tailStart = Math.max(0, cached.scannedSize - SAMPLE_BYTES);
  if (hashSlice(fd, tailStart, cached.scannedSize - tailStart) !== cached.tailHash) return false;
  if (cached.hasSkill) {
    if (cached.proofs.length === 0) return false;
    for (const proof of cached.proofs) {
      if (
        !proof ||
        typeof proof.offset !== "number" ||
        typeof proof.length !== "number" ||
        typeof proof.hash !== "string" ||
        proof.offset < 0 ||
        proof.length <= 0 ||
        proof.offset + proof.length > cached.scannedSize
      ) {
        return false;
      }
      if (hashSlice(fd, proof.offset, proof.length) !== proof.hash) return false;
    }
  }
  return true;
}

function buildCacheEntry(
  fd: number,
  stat: BigIntStats,
  skillHash: string,
  scannedSize: number,
  outcome: ScanOutcome,
): TranscriptCache {
  const headLen = Math.min(SAMPLE_BYTES, scannedSize);
  const midOffset = Math.floor(scannedSize / 2);
  const midLen = Math.min(SAMPLE_BYTES, Math.max(0, scannedSize - midOffset));
  const tailStart = Math.max(0, scannedSize - SAMPLE_BYTES);
  return {
    version: 1,
    skillHash,
    dev: stat.dev.toString(),
    ino: stat.ino.toString(),
    scannedSize,
    headHash: hashSlice(fd, 0, headLen),
    midOffset,
    midHash: hashSlice(fd, midOffset, midLen),
    tailHash: hashSlice(fd, tailStart, scannedSize - tailStart),
    mtimeNs: stat.mtimeNs.toString(),
    ctimeNs: stat.ctimeNs.toString(),
    hasSkill: outcome.hasSkill,
    boundaryOffset: outcome.boundaryOffset,
    missingSentinelIndex: outcome.missingSentinelIndex,
    proofs: outcome.proofs,
  };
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
    const stat = fstatSync(fd, { bigint: true });
    const fileSize = Number(stat.size);
    if (fileSize === 0) return false;

    if (fileSize < CACHE_MIN_BYTES) {
      return scanRangeForSkill(fd, 0, fileSize, required).hasSkill;
    }

    const skillHash = sha256(skillBody);
    const cachePath = cachePathFor(transcriptPath);
    const cached = readCache(cachePath);
    const dev = stat.dev.toString();
    const ino = stat.ino.toString();
    const mtimeNs = stat.mtimeNs.toString();
    const ctimeNs = stat.ctimeNs.toString();

    if (
      cached &&
      cached.skillHash === skillHash &&
      cached.dev === dev &&
      cached.ino === ino &&
      cached.scannedSize <= fileSize
    ) {
      // Exact unchanged file hit.
      if (
        cached.scannedSize === fileSize &&
        cached.mtimeNs === mtimeNs &&
        cached.ctimeNs === ctimeNs &&
        verifyPrefixAndProofs(fd, fileSize, cached)
      ) {
        return cached.hasSkill;
      }

      // Append-only growth: inspect only the newly appended bytes [cached.scannedSize, fileSize).
      if (fileSize > cached.scannedSize && verifyPrefixAndProofs(fd, fileSize, cached)) {
        if (cached.hasSkill) {
          const deltaBoundary = findLastCompactBoundary(fd, cached.scannedSize, fileSize);
          const outcome: ScanOutcome =
            deltaBoundary === cached.scannedSize
              ? {
                  hasSkill: true,
                  boundaryOffset: cached.boundaryOffset,
                  missingSentinelIndex: null,
                  proofs: cached.proofs,
                }
              : scanRangeForSkill(fd, deltaBoundary, fileSize, required);
          if (endsWithNewline(fd, fileSize)) {
            writeCache(cachePath, buildCacheEntry(fd, stat, skillHash, fileSize, outcome));
          }
          return outcome.hasSkill;
        }

        // Previously denied: check whether the proven-missing sentinel appeared in the appended delta.
        const sentinelIdx = cached.missingSentinelIndex;
        if (
          sentinelIdx !== null &&
          sentinelIdx >= 0 &&
          sentinelIdx < required.length &&
          SAFE_ASCII.test(required[sentinelIdx]!)
        ) {
          const sentinelNeedle = needleForLine(required[sentinelIdx]!);
          let deltaBoundary = cached.scannedSize;
          let sentinelAppeared = false;
          for (const line of candidateLinesBackward(
            fd,
            cached.scannedSize,
            fileSize,
            COMPACT_NEEDLE,
            sentinelNeedle,
          )) {
            const record = parseRecord(line.bytes);
            if (!record) continue;
            if (record.subtype === "compact_boundary") {
              deltaBoundary = line.afterLineOffset;
              break;
            }
            const check = new Set([sentinelIdx]);
            if (matchRecord(record, required, check)) {
              sentinelAppeared = true;
              break;
            }
          }

          if (!sentinelAppeared) {
            const outcome: ScanOutcome = {
              hasSkill: false,
              boundaryOffset:
                deltaBoundary > cached.scannedSize ? deltaBoundary : cached.boundaryOffset,
              missingSentinelIndex: sentinelIdx,
              proofs: [],
            };
            if (endsWithNewline(fd, fileSize)) {
              writeCache(cachePath, buildCacheEntry(fd, stat, skillHash, fileSize, outcome));
            }
            return false;
          }

          // Sentinel appeared in the delta: check the delta first (99.9% full skill is right there),
          // falling back to [cached.boundaryOffset, fileSize) only for a split read across scannedSize.
          let outcome = scanRangeForSkill(fd, deltaBoundary, fileSize, required);
          if (!outcome.hasSkill && deltaBoundary === cached.scannedSize) {
            outcome = scanRangeForSkill(fd, cached.boundaryOffset, fileSize, required);
          }
          if (endsWithNewline(fd, fileSize)) {
            writeCache(cachePath, buildCacheEntry(fd, stat, skillHash, fileSize, outcome));
          }
          return outcome.hasSkill;
        }
      }
    }

    // Cold scan or invalidated cache.
    const outcome = scanRangeForSkill(fd, 0, fileSize, required);
    if (endsWithNewline(fd, fileSize)) {
      writeCache(cachePath, buildCacheEntry(fd, stat, skillHash, fileSize, outcome));
    }
    return outcome.hasSkill;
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
