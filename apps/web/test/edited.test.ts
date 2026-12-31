import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  checkoutOf,
  editedFiles,
  firstNotice,
  type HookInput,
  sameRepository,
  startTracking,
} from "../scripts/ds-edited.ts";

const PAGE = "apps/web/app/page.tsx";
const NEW = "apps/web/app/new.tsx";

let folder: string;
let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
const write = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const before = () =>
  startTracking({ session_id: "one", tool_name: "Bash", cwd: root }, root, folder);
/** What the hook would check after a call, which it then does unless told not to. */
const after = (input: HookInput, check = true) => {
  const { files, checked } = editedFiles({ session_id: "one", ...input }, root, folder);
  if (check) checked();
  return files;
};
const bash = (check?: boolean) => after({ tool_name: "Bash", cwd: root }, check);
const edit = (file: string) =>
  after({ tool_name: "Edit", tool_input: { file_path: join(root, file) } });

beforeEach(() => {
  // Git sets these for its hooks, and they would point at this repository.
  for (const name of Object.keys(process.env))
    if (name.startsWith("GIT_")) vi.stubEnv(name, undefined);
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  for (const who of ["AUTHOR", "COMMITTER"]) {
    vi.stubEnv(`GIT_${who}_NAME`, "Test");
    vi.stubEnv(`GIT_${who}_EMAIL`, "test@example.com");
  }
  folder = realpathSync(mkdtempSync(join(tmpdir(), "ds-edited-")));
  root = join(folder, "repo");
  mkdirSync(root);
  git("init", "-q", "--template=");
  write(PAGE, "start");
  git("add", "-A");
  git("commit", "-qm", "start");
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });
});

describe("what a shell command edited", () => {
  it("includes files it changed, added, staged and moved", () => {
    before();
    write(PAGE, "changed");
    write(NEW, "new");
    git("add", NEW);
    expect(bash().toSorted()).toEqual([NEW, PAGE]);
    git("mv", NEW, "apps/web/app/moved.tsx");
    expect(bash()).toEqual(["apps/web/app/moved.tsx"]);
  });

  it("leaves out what was there before the first command, however long that takes", () => {
    write(PAGE, "old");
    before();
    write(NEW, "new");
    expect(bash()).toEqual([NEW]);
  });

  it("checks everything once if nothing was noted before the first command", () => {
    write(PAGE, "changed");
    expect(bash()).toEqual([PAGE]);
    expect(bash()).toEqual([]);
  });

  it("reports an edit once, however soon the next command runs", () => {
    before();
    write(PAGE, "changed");
    expect(bash()).toEqual([PAGE]);
    before();
    expect(bash()).toEqual([]);
    write(PAGE, "again");
    expect(edit(PAGE)).toEqual([PAGE]);
    expect(bash()).toEqual([]);
  });

  it("keeps a file until a check has run on it", () => {
    before();
    write(PAGE, "changed");
    expect(bash(false)).toEqual([PAGE]);
    before();
    expect(bash()).toEqual([PAGE]);
    expect(bash()).toEqual([]);
  });

  it("isn't hidden by an edit that finishes first, on a session's first calls or later", () => {
    before();
    write(NEW, "from the shell, or from a background command");
    write(PAGE, "changed");
    expect(edit(PAGE)).toEqual([PAGE]);
    expect(bash()).toEqual([NEW]);
  });

  it("doesn't start with an edit, which leaves older files for the first command to note", () => {
    write(NEW, "old");
    write(PAGE, "changed");
    expect(edit(PAGE)).toEqual([PAGE]);
    before();
    expect(bash()).toEqual([]);
  });
});

describe("the checkout a call worked in", () => {
  it("is the worktree, not where the session started", () => {
    const worktree = join(folder, "worktree");
    git("worktree", "add", "-q", worktree);
    const file = join(worktree, PAGE);
    expect(checkoutOf({ tool_name: "Bash", cwd: join(worktree, "apps") })).toBe(worktree);
    expect(checkoutOf({ tool_name: "Edit", cwd: root, tool_input: { file_path: file } })).toBe(
      worktree,
    );
    expect(sameRepository(root, worktree)).toBe(true);
  });

  it("is found through a symlink, and is missing outside Git", () => {
    symlinkSync(root, join(folder, "link"));
    expect(checkoutOf({ tool_name: "Bash", cwd: join(folder, "link") })).toBe(root);
    expect(checkoutOf({ tool_name: "Bash", cwd: folder })).toBeUndefined();
  });

  it("is mentioned once for each session", () => {
    expect(firstNotice({ session_id: "one" }, root, folder)).toBe(true);
    expect(firstNotice({ session_id: "one" }, root, folder)).toBe(false);
    expect(firstNotice({ session_id: "two" }, root, folder)).toBe(true);
  });

  it("tells another repository apart", () => {
    const other = join(folder, "other");
    mkdirSync(other);
    execFileSync("git", ["init", "-q", "--template="], { cwd: other });
    expect(sameRepository(root, other)).toBe(false);
  });
});
