import { describe, expect, it } from "vitest";
import { decide, DEFAULT_MODE } from "../.claude/hooks/agent-guard.mjs";
import { DIALECTS } from "../.claude/hooks/guard-dialects.mjs";
import { denies, ENFORCE, passes, payload } from "../.claude/hooks/guard-self-test.mjs";

const home = "/home/fixture";
const cwd = "/home/fixture/work";
const options = { mode: ENFORCE, home };
const quote = (line: string) => `'${line.replaceAll("'", "'\\''")}'`;
const words = (count: number) => Array.from({ length: count }, (_, i) => `sample${i}`).join(" ");

describe("the shell guard's analysis limits", () => {
  it.each([0, 3, 4])("counts %i nested shells equally in string and argv calls", (depth) => {
    let line = "fixture-program ./sample";
    for (let i = 0; i < depth; i++) line = `sh -c ${quote(line)}`;

    const expected = depth > 3 ? ["P0"] : [];
    for (const dialect of DIALECTS) {
      const result = decide(dialect, payload(dialect, line, cwd), options);
      expect(
        result.hits.map(({ rule }) => rule),
        dialect,
      ).toEqual(expected);
    }
    const argv = JSON.stringify({ cwd, tool_input: { command: ["/bin/bash", "-lc", line] } });
    expect(decide("codex", argv, options).hits.map(({ rule }) => rule)).toEqual(expected);
  });

  it.each([
    [8, 8, []],
    [8, 9, ["P0"]],
    [65, 1, []],
  ])("reports omissions with %i choices by %i choices", (left, right, expected) => {
    const line = `for a in ${words(left)}; do for b in ${words(right)}; do fixture-program "$a" "$b"; done; done`;
    const result = decide("codex", payload("codex", line, cwd), options);
    expect(result.hits.map(({ rule }) => rule)).toEqual(expected);
  });

  it.each([
    [32, 2, []],
    [33, 2, ["P0"]],
    [65, 1, []],
  ])("reports omissions across %i folders and %i variants", (folders, choices, expected) => {
    const line = `for d in ${words(folders)}; do cd "$d"; for a in ${words(choices)}; do fixture-program "$a"; done; done`;
    const result = decide("codex", payload("codex", line, cwd), options);
    expect(result.hits.map(({ rule }) => rule)).toEqual(expected);
  });

  it("applies the existing P0 mode to incomplete analysis", () => {
    const line = `for a in ${words(9)}; do fixture-program "$a" "$a"; done`;
    for (const dialect of DIALECTS) {
      const input = payload(dialect, line, cwd);
      const enforced = decide(dialect, input, options);
      expect(enforced.hits).toEqual([expect.objectContaining({ rule: "P0", mode: "enforce" })]);
      expect(denies(dialect, enforced.reply)).toBe(true);
      const shadowed = decide(dialect, input, { mode: DEFAULT_MODE, home });
      expect(shadowed.hits).toEqual([expect.objectContaining({ rule: "P0", mode: "shadow" })]);
      expect(passes(dialect, shadowed.reply)).toBe(true);
    }
  });
});
