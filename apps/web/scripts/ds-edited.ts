import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

// Finds the files that Claude Code's last tool call edited. A shell command doesn't say, so this
// remembers, for each session, when every uncommitted file last changed. What a background command
// writes after its call returns is found after the next call.

export type HookInput = {
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: { file_path?: string };
  duration_ms?: number;
};

function git(cwd: string, ...args: string[]) {
  const { status, stdout } = spawnSync("git", args, { cwd, encoding: "utf8" });
  return status === 0 ? stdout : "";
}

/** The checkout the call worked in. In a worktree, it isn't the one the session started in. */
export function checkoutOf({ tool_name: tool, tool_input: input, cwd }: HookInput) {
  const folder = tool === "Bash" ? cwd : dirname(String(input?.file_path ?? ""));
  if (!folder || !existsSync(folder)) return undefined;
  const root = git(folder, "rev-parse", "--show-toplevel").trimEnd();
  return root ? realpathSync(root) : undefined;
}

/** Whether both are checkouts of one repository. */
export function sameRepository(one: string, two: string) {
  const [first, second] = [one, two].map((root) =>
    git(root, "rev-parse", "--path-format=absolute", "--git-common-dir").trimEnd(),
  );
  return first !== "" && first === second;
}

// Not the file's edit time, which a move keeps.
const changedAt = (path: string) => statSync(path, { throwIfNoEntry: false })?.ctimeMs;

/** Every uncommitted file under apps/web, staged or not, and when it last changed. */
function uncommitted(root: string) {
  const web = ["-z", "--", "apps/web"];
  const listed =
    git(root, "diff", "--name-only", "--no-renames", "HEAD", ...web) +
    git(root, "ls-files", "--others", "--exclude-standard", ...web);
  return new Map(
    listed.split("\0").flatMap((file) => {
      const at = file ? changedAt(join(root, file)) : undefined;
      return at === undefined ? [] : [[file, at] as const];
    }),
  );
}

export function editedFiles(input: HookInput, root: string, memory = tmpdir()): string[] {
  const now = Date.now();
  const key = createHash("sha256")
    .update(`${input.session_id}\0${root}`)
    .digest("hex")
    .slice(0, 16);
  const path = join(memory, `lcb-ds-edited-${key}.json`);
  let seen: Record<string, number> | undefined;
  try {
    seen = JSON.parse(readFileSync(path, "utf8")) as Record<string, number>;
  } catch {
    // The session's first call.
  }
  const files = uncommitted(root);
  const remember = (record: Record<string, number>) => writeFileSync(path, JSON.stringify(record));

  if (input.tool_name !== "Bash") {
    const target = String(input.tool_input?.file_path ?? "");
    const file = relative(root, existsSync(target) ? realpathSync(target) : target);
    const at = files.get(file);
    // Leaves the others for the next shell command, as one may be writing in the background.
    remember({
      ...(seen ?? Object.fromEntries(files)),
      ...(at === undefined ? {} : { [file]: at }),
    });
    return [file];
  }
  remember(Object.fromEntries(files));
  // With nothing to compare with, only the time tells this command's edits from older ones.
  const since = now - (input.duration_ms ?? 0) - 2000;
  return [...files].flatMap(([file, at]) =>
    (seen ? seen[file] !== at : at >= since) ? [file] : [],
  );
}
