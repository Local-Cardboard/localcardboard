// Whether the T3 threads working in a checkout searched the shared memory before its first
// edit (decision 133), read from T3's record of every thread's tool calls, whichever agent
// ran it. The prepare-commit-msg hook (package.json's simple-git-hooks) stamps each commit
// with the answer as a Memory-search trailer, and test/memory-search.test.ts fails a PR
// whose commits say skipped unless its body has a line starting "Memory search skipped:".
//   node src/tools/memory-search.ts                  the trailer for this checkout
//   node src/tools/memory-search.ts <checkout>       for any checkout, a removed worktree too
//   node src/tools/memory-search.ts --stamp <file>   the hook: writes it into a commit message
// The record is ${T3CODE_HOME:-~/.t3}/userdata/statev2.sqlite, opened read-only. A thread's
// family is every thread with its root, so a parent's search covers the delegates it
// briefed. The first edit is the family's earliest file change inside the checkout; T3
// records no edit made through the shell, so with none recorded the commit is the first.
// The verdict is "searched" when a memory search started before the first edit, "skipped"
// when none did, and "unknown" when no thread works in the checkout or the record can't be
// read. The hook never stops a commit.
// Only Node's own modules: the hook runs in checkouts that have no node_modules.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

type MemorySearch =
  | { kind: "searched"; thread: string; searchedAt: string }
  | { kind: "skipped"; thread: string; editedAt: string; file?: string }
  | { kind: "unknown"; reason: string };

// What T3's record holds for one checkout: the threads working in it, and the completed
// memory searches and file changes of every thread in their families.
type CheckoutRecord = {
  threads: { id: string; createdAt: string }[];
  searches: { thread: string; at: string }[];
  edits: { thread: string; at: string; path: string }[];
};

type SkippedCommit = { sha: string; trailer: string };

type PullRequestCheck =
  | { kind: "no-skip" }
  | { kind: "declared"; reason: string; commits: SkippedCommit[] }
  | { kind: "undeclared"; commits: SkippedCommit[] };

export const DECLARATION = "Memory search skipped:";
const declared = new RegExp(`^${DECLARATION}[ \\t]*(\\S.*)$`, "im");

// T3's own index expressions, written exactly so its indexes apply.
const WORKTREE =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.worktreePath') END";
const ROOT =
  "CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.lineage.rootThreadId') END";
const STARTED = "COALESCE(json_extract(payload_json, '$.startedAt'), updated_at)";
const FAMILY = `SELECT thread_id FROM orchestration_v2_projection_threads
  WHERE ${ROOT} IN (SELECT value FROM json_each(:roots))`;

function text(value: SQLOutputValue | undefined): string {
  if (typeof value !== "string") throw new Error(`T3's record has ${String(value)} for a text`);
  return value;
}

function readRecord(file: string, checkout: string): CheckoutRecord {
  const db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
  try {
    const rows = db
      .prepare(
        `SELECT thread_id, created_at, ${ROOT} AS root FROM orchestration_v2_projection_threads WHERE ${WORKTREE} = ?`,
      )
      .all(checkout);
    const roots = JSON.stringify(rows.map((row) => text(row.root)));
    const searches = db
      .prepare(
        `SELECT thread_id, ${STARTED} AS at FROM orchestration_v2_projection_turn_items
         WHERE thread_id IN (${FAMILY}) AND type = 'dynamic_tool' AND status = 'completed'
           AND json_extract(payload_json, '$.toolName') LIKE '%notion-memory-search'`,
      )
      .all({ roots });
    // Claude and Antigravity name the file; Codex also lists every file it changed.
    const edits = db
      .prepare(
        `SELECT thread_id, ${STARTED} AS at, json_extract(payload_json, '$.fileName') AS file_name,
           json_extract(payload_json, '$.changes') AS changes
         FROM orchestration_v2_projection_turn_items
         WHERE thread_id IN (${FAMILY}) AND type = 'file_change' AND status = 'completed'`,
      )
      .all({ roots });
    return {
      threads: rows.map((row) => ({ id: text(row.thread_id), createdAt: text(row.created_at) })),
      searches: searches.map((row) => ({ thread: text(row.thread_id), at: text(row.at) })),
      edits: edits.flatMap((row) => {
        const changes = row.changes === null ? [] : (JSON.parse(text(row.changes)) as unknown[]);
        const paths = [
          row.file_name,
          ...changes.map((change) => (change as { path?: unknown }).path),
        ];
        return paths
          .filter((path) => typeof path === "string")
          .map((path) => ({ thread: text(row.thread_id), at: text(row.at), path }));
      }),
    };
  } finally {
    db.close();
  }
}

function earliest<T>(rows: T[], time: (row: T) => string): T | undefined {
  return rows.toSorted((a, b) => Date.parse(time(a)) - Date.parse(time(b)))[0];
}

function judge(record: CheckoutRecord, checkout: string, now: Date): MemorySearch {
  const first = earliest(record.threads, (thread) => thread.createdAt);
  if (!first) return { kind: "unknown", reason: "no T3 thread works in this checkout" };
  const inside = record.edits.filter((edit) => edit.path.startsWith(`${checkout}/`));
  const edit = earliest(inside, (row) => row.at);
  const editedAt = edit?.at ?? now.toISOString();
  const before = record.searches.filter((search) => Date.parse(search.at) < Date.parse(editedAt));
  const search = earliest(before, (row) => row.at);
  if (search) return { kind: "searched", thread: search.thread, searchedAt: search.at };
  if (!edit) return { kind: "skipped", thread: first.id, editedAt };
  const file = edit.path.slice(checkout.length + 1);
  return { kind: "skipped", thread: edit.thread, editedAt, file };
}

function firstLine(error: unknown): string {
  return String(error instanceof Error ? error.message : error).split("\n")[0] ?? "";
}

/** The verdict for `checkout`, an absolute path, from the T3 record at `recordFile`. */
export function memorySearch(checkout: string, recordFile: string, now = new Date()): MemorySearch {
  try {
    return judge(readRecord(recordFile, checkout), checkout, now);
  } catch (error) {
    return { kind: "unknown", reason: `T3's record could not be read: ${firstLine(error)}` };
  }
}

function trailer(verdict: MemorySearch): string {
  switch (verdict.kind) {
    case "searched":
      return `Memory-search: searched at ${verdict.searchedAt} in ${verdict.thread}, before the first edit`;
    case "skipped": {
      const what = verdict.file ? `edited ${verdict.file}` : "committed";
      return `Memory-search: skipped, ${verdict.thread} ${what} at ${verdict.editedAt} with no search before it`;
    }
    case "unknown":
      return `Memory-search: unknown, ${verdict.reason}`;
  }
}

/** The PR's commits from `base` to `head` whose Memory-search trailer says skipped. */
export function checkPullRequest({
  base,
  head,
  prBody = "",
  cwd,
  env,
}: {
  base: string;
  head: string;
  prBody?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}): PullRequestCheck {
  const format = "--format=%h%x1f%(trailers:key=Memory-search,valueonly,unfold,separator=%x1f)";
  const log = execFileSync("git", ["log", "--no-merges", "-z", format, `${base}..${head}`], {
    cwd,
    env,
    encoding: "utf8",
  });
  const commits = log
    .split("\0")
    .filter((entry) => entry !== "")
    .flatMap((entry) => {
      const [sha = "", ...values] = entry.split("\x1f");
      return values
        .filter((value) => /^skipped\b/.test(value))
        .map((value) => ({ sha, trailer: value }));
    });
  if (commits.length === 0) return { kind: "no-skip" };
  const reason = declared.exec(prBody)?.[1]?.trim();
  return reason ? { kind: "declared", reason, commits } : { kind: "undeclared", commits };
}

function recordFile(env: NodeJS.ProcessEnv): string {
  return join(env.T3CODE_HOME || join(homedir(), ".t3"), "userdata", "statev2.sqlite");
}

function toplevel(): string {
  return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
}

// A message with nothing but comments is one git aborts on; a trailer would commit it.
function hasText(message: string): boolean {
  const written = message.split(/^# -+ >8 -+$/m)[0] ?? "";
  return written.split("\n").some((line) => !line.startsWith("#") && line.trim() !== "");
}

function stamp(messageFile: string): void {
  if (!hasText(readFileSync(messageFile, "utf8"))) return;
  let verdict: MemorySearch;
  try {
    verdict = memorySearch(toplevel(), recordFile(process.env));
  } catch (error) {
    verdict = { kind: "unknown", reason: `T3's record could not be read: ${firstLine(error)}` };
  }
  execFileSync("git", [
    "interpret-trailers",
    "--in-place",
    "--if-exists",
    "replace",
    "--trailer",
    trailer(verdict),
    messageFile,
  ]);
  if (verdict.kind === "skipped") {
    const what = verdict.file ? `edited ${verdict.file}` : "made this commit";
    console.error(
      `memory-search: ${verdict.thread} ${what} at ${verdict.editedAt} with no search of the shared memory before it. ` +
        `CI fails the PR unless its body has a line starting "${DECLARATION}" that says why (docs/agents/memory.md).`,
    );
  }
}

if (import.meta.main) {
  const [first, second] = process.argv.slice(2);
  if (first === "--stamp") {
    try {
      if (!second) throw new Error("--stamp needs the commit message file");
      stamp(second);
    } catch (error) {
      console.error(`memory-search: no trailer written: ${firstLine(error)}`);
    }
  } else {
    console.log(
      trailer(memorySearch(first ? resolve(first) : toplevel(), recordFile(process.env))),
    );
  }
}
