import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { checkoutOf, editedFiles, type HookInput, sameRepository } from "../scripts/ds-edited.ts";

const PAGE = "apps/web/app/page.tsx";
const NEW = "apps/web/app/new.tsx";

let folder: string;
let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
const write = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const bash = (more: HookInput = {}) =>
  editedFiles({ session_id: "one", tool_name: "Bash", cwd: root, ...more }, root, folder);
const edit = (file: string) =>
  editedFiles(
    { session_id: "one", tool_name: "Edit", tool_input: { file_path: join(root, file) } },
    root,
    folder,
  );
/** Moves the clock past the first call's allowance, so what is there already counts as old. */
const later = () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
};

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
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });
});

describe("what a shell command edited", () => {
  it("includes files it changed, added, staged and moved", () => {
    expect(bash()).toEqual([]);
    write(PAGE, "changed");
    write(NEW, "new");
    git("add", NEW);
    expect(bash().toSorted()).toEqual([NEW, PAGE]);
    git("mv", NEW, "apps/web/app/moved.tsx");
    expect(bash()).toEqual(["apps/web/app/moved.tsx"]);
  });

  it("leaves out edits from before the session, with or without a duration", () => {
    write(PAGE, "old");
    later();
    expect(bash({ session_id: "without" })).toEqual([]);
    expect(bash({ session_id: "with", duration_ms: 5 })).toEqual([]);
  });

  it("reports an edit once, however soon the next command runs", () => {
    bash();
    write(PAGE, "changed");
    expect(bash()).toEqual([PAGE]);
    expect(bash()).toEqual([]);
    write(PAGE, "again");
    expect(edit(PAGE)).toEqual([PAGE]);
    expect(bash()).toEqual([]);
  });

  it("finds a background command's edit after the next command, past an edit between", () => {
    bash();
    write(NEW, "written in the background");
    write(PAGE, "changed");
    expect(edit(PAGE)).toEqual([PAGE]);
    expect(bash()).toEqual([NEW]);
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

  it("tells another repository apart", () => {
    const other = join(folder, "other");
    mkdirSync(other);
    execFileSync("git", ["init", "-q", "--template="], { cwd: other });
    expect(sameRepository(root, other)).toBe(false);
  });
});
