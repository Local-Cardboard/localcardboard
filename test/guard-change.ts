import { changeOf, type RepoComparison } from "./pr-change";

// Decision 147: a change to the shell guard, to its registrations or test table, or to a
// test that holds one of its rules in place says what it changes in a `Guard change:` line
// in its PR body or a commit message, so a reviewer reads it as a change to what every
// agent may run.
export const GUARD_FILES =
  /^(?:\.claude\/hooks\/|\.claude\/settings\.json$|\.codex\/|src\/tools\/agent-guard|test\/agent-guard|test\/fixtures\/agent-guard\/|test\/guard-change|test\/[^/]*-fence[^/]*\.test\.ts$|test\/pre-push\.test\.ts$)/;
// At the start of a line, after any list or emphasis marks, with words after it.
const GUARD_LINE = /^[ \t>*_-]*guard change:[*_]*[ \t]+\S.*$/im;

type GuardChangeResult =
  | { kind: "not-triggered" }
  | { kind: "said"; line: string }
  | { kind: "unsaid"; files: string[] };

export function checkGuardChange({
  changedFiles,
  text,
}: {
  changedFiles: readonly string[];
  text: string;
}): GuardChangeResult {
  const files = changedFiles.filter((file) => GUARD_FILES.test(file));
  if (files.length === 0) return { kind: "not-triggered" };
  const line = GUARD_LINE.exec(text)?.[0];
  return line ? { kind: "said", line: line.trim() } : { kind: "unsaid", files };
}

/** Checks the change from `base` to `head`, its commit messages and PR body included. */
export function checkRepoGuardChange(comparison: RepoComparison): GuardChangeResult {
  return checkGuardChange(changeOf(comparison));
}
