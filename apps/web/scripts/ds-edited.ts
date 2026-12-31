import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

// Finds the files that Claude Code's last tool call edited. A shell command doesn't say, so this
// remembers, for each session, when every uncommitted file had last changed when it was checked.
// Before a session's first shell command, startTracking records the files already there. What a
// background command writes after its call returns is found after the next shell command.

export type HookInput = {
  session_id?: string;
  cwd?: string;
  tool_name?: string;
  tool_input?: { file_path?: string };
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

type Seen = Record<string, number>;

function memoryOf({ session_id: session }: HookInput, root: string, folder: string) {
  const key = createHash("sha256").update(`${session}\0${root}`).digest("hex").slice(0, 16);
  const path = join(folder, `lcb-ds-edited-${key}.json`);
  return {
    read(): Seen | undefined {
      try {
        return JSON.parse(readFileSync(path, "utf8")) as Seen;
      } catch {
        return undefined;
      }
    },
    // Renamed into place, so a hook running at the same time never reads half of it.
    write(seen: Seen) {
      writeFileSync(`${path}.${process.pid}`, JSON.stringify(seen));
      renameSync(`${path}.${process.pid}`, path);
    },
  };
}

/** Run before each shell command. Only the session's first in a checkout records anything. */
export function startTracking(input: HookInput, root: string, folder = tmpdir()) {
  const memory = memoryOf(input, root, folder);
  if (!memory.read()) memory.write(Object.fromEntries(uncommitted(root)));
}

/**
 * The files to check, and `checked` to call once they have been. Until then, they come back after
 * every shell command, so a check that couldn't run isn't lost.
 */
export function editedFiles(input: HookInput, root: string, folder = tmpdir()) {
  const memory = memoryOf(input, root, folder);
  const now = uncommitted(root);
  const seen = memory.read();
  const shell = input.tool_name === "Bash";
  let files: string[];
  if (shell) {
    files = [...now].flatMap(([file, at]) => (seen?.[file] === at ? [] : [file]));
  } else {
    const target = String(input.tool_input?.file_path ?? "");
    files = [relative(root, existsSync(target) ? realpathSync(target) : target)];
  }
  const checked = () => {
    const latest = memory.read();
    // Only a shell command starts the record. An edit says nothing about the other files.
    if (!latest && !shell) return;
    const done = files.flatMap((file) => {
      const at = now.get(file);
      return at === undefined ? [] : [[file, at] as const];
    });
    memory.write({ ...latest, ...Object.fromEntries(done) });
  };
  return { files, checked };
}

/** True once for each session and checkout. */
export function firstNotice({ session_id: session }: HookInput, root: string, folder = tmpdir()) {
  const key = createHash("sha256").update(`${session}\0${root}`).digest("hex").slice(0, 16);
  try {
    writeFileSync(join(folder, `lcb-ds-notice-${key}`), "", { flag: "wx" });
    return true;
  } catch {
    return false;
  }
}
