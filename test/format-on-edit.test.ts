import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// The hook's comment says a file it can't format is left alone, silently, and the
// edit goes through; a claim like that needs a test (CODING_STANDARDS.md, "Failures").
describe("the format-on-edit hook", () => {
  const hook = resolve(".claude/hooks/format-on-edit.sh");
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  // Runs the hook as Claude Code does: the tool call as JSON on stdin.
  function edited(folder: string, name: string, written: string) {
    folders.push(folder);
    const file = join(folder, name);
    writeFileSync(file, written);
    const call = JSON.stringify({ tool_input: { file_path: file } });
    const ran = spawnSync(hook, { input: call, encoding: "utf8" });
    return { code: ran.status, said: ran.stdout + ran.stderr, now: readFileSync(file, "utf8") };
  }
  const inRepo = () => mkdtempSync(resolve("test/.format-on-edit-"));

  it("formats the file that was edited, and leaves Markdown as written", () => {
    expect(edited(inRepo(), "a.ts", "export const   a = {b:1}\n")).toEqual({
      code: 0,
      said: "",
      now: "export const a = { b: 1 };\n",
    });
    expect(edited(inRepo(), "a.md", "# T\n\n\n*  odd   list\n").now).toBe(
      "# T\n\n\n*  odd   list\n",
    );
  });

  it("borrows Prettier from the folder above a worktree, and keeps to the worktree's own ignore file", () => {
    const worktree = inRepo();
    spawnSync("git", ["init", "-q", worktree]);
    writeFileSync(join(worktree, ".prettierignore"), "kept.ts\n");
    const written = "export const   a = {b:1}\n";

    expect(edited(worktree, "a.ts", written).now).toBe("export const a = { b: 1 };\n");
    expect(edited(worktree, "kept.ts", written)).toEqual({ code: 0, said: "", now: written });
  });

  it("leaves a file Prettier can't parse as it is, silently", () => {
    const unfinished = "export const a = {{{\n";

    expect(edited(inRepo(), "a.ts", unfinished)).toEqual({ code: 0, said: "", now: unfinished });
  });

  it("does nothing, silently, where no node_modules is in reach", () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "format-on-edit-"));
    spawnSync("git", ["init", "-q", elsewhere]);
    const written = "export const   a = {b:1}\n";

    expect(edited(elsewhere, "a.ts", written)).toEqual({ code: 0, said: "", now: written });
  });

  it("does nothing, silently, for a file outside any git checkout", () => {
    // Claude's scratch files are written outside the repo.
    const scratch = mkdtempSync(join(tmpdir(), "format-on-edit-"));
    const written = "export const   a = {b:1}\n";

    expect(edited(scratch, "a.ts", written)).toEqual({ code: 0, said: "", now: written });
  });
});
