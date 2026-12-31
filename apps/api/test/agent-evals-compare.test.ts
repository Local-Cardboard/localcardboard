// Runs the real `compare` on made-up saved results. No agent or model runs.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Grade, Trace } from "../../../tools/agent-evals/types.ts";

const RUN = join(import.meta.dirname, "../../../tools/agent-evals/run.ts");
const TRACE: Trace = {
  ...{ calls: [], replies: ["Done."], diff: "", commits: [], probes: {} },
  ...{ costUsd: 1, seconds: 60, stopped: null },
};

const scored = (score: number, weight = 1): Grade => ({
  ...{ name: `check worth ${weight}`, weight, pass: score === 1, score, why: "" },
});

// What each `<label>/<case>/<run>` folder holds: its grades next to a whole trace, or the text of
// a trace that was cut off before it was graded.
type Saved = Record<string, Grade[] | string>;

function contents(folder: string) {
  const entries = readdirSync(folder, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    entries.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [path, entry.isDirectory() ? "folder" : readFileSync(path, "latin1")];
    }),
  );
}

// When each of them last changed. Writing a file's own bytes back shows here.
const changed = (paths: string[]) =>
  paths.map((path) => [path, statSync(path, { bigint: true }).ctimeNs]);

// Checks that comparing only reads, and never starts `claude`.
function compare(labels: string[], saved: Saved) {
  const home = mkdtempSync(join(tmpdir(), "agent-evals-compare-"));
  try {
    for (const [run, grades] of Object.entries(saved)) {
      const dir = join(home, ".cache/lcb-agent-evals/results", run);
      mkdirSync(dir, { recursive: true });
      const whole = typeof grades !== "string";
      writeFileSync(join(dir, "trace.json"), whole ? JSON.stringify(TRACE) : grades);
      if (whole) writeFileSync(join(dir, "grades.json"), JSON.stringify(grades));
    }
    const bin = join(home, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "claude"), `#!/bin/sh\necho ran >> '${home}/claude-ran'\nexit 1\n`);
    chmodSync(join(bin, "claude"), 0o755);
    const before = contents(home);
    const changedBefore = changed(Object.keys(before));
    const { status, signal, error, stdout, stderr } = spawnSync(
      process.execPath,
      [RUN, "compare", ...labels],
      {
        // Only what keeps a test off the network, so no login or setting of the user's.
        env: {
          ...{ HOME: home, PATH: bin, NODE_ENV: "test" },
          NODE_OPTIONS: process.env.NODE_OPTIONS,
          REFUSE_SCRYFALL: process.env.REFUSE_SCRYFALL,
        },
        ...{ encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL" },
      },
    );
    expect({ signal, error, stderr }).toEqual({ signal: null, error: undefined, stderr: "" });
    expect(stdout).not.toContain("NaN");
    expect(contents(home)).toEqual(before);
    expect(changed(Object.keys(before))).toEqual(changedBefore);
    return { status, stdout };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// An eval's own clone hides the harness but keeps this file. CI always has it, so a moved run.ts
// fails there instead of skipping.
const hidden = !existsSync(RUN) && !process.env.CI;

describe.skipIf(hidden)("agent-evals compare", { timeout: 90_000 }, () => {
  it("compares only the cases that every label ran, and says how many", () => {
    const found = compare(["mine", "main"], {
      "main/case-a/1": [scored(0.6)],
      "main/case-b/1": [scored(0.6)],
      "main/case-c/1": [scored(0.6)],
      "mine/case-a/1": [scored(0.9)],
    });
    expect(found).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                          90%              60%",
        "case-b                                            -              60%",
        "case-c                                            -              60%",
        "mean over 1 shared case                         90%              60%",
        "",
      ].join("\n"),
    });
  });

  it("averages every case when the labels ran the same ones", () => {
    const same = compare(["mine", "main"], {
      "main/case-a/1": [scored(1)],
      "main/case-b/1": [scored(0.5)],
      "mine/case-a/1": [scored(1)],
      "mine/case-b/1": [scored(0.5)],
    });
    expect(same).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                         100%             100%",
        "case-b                                          50%              50%",
        "mean over 2 shared cases                        75%              75%",
        "",
      ].join("\n"),
    });

    // A score of zero is still a score.
    const zero = compare(["mine", "main"], {
      "main/case-a/1": [scored(0)],
      "mine/case-a/1": [scored(0)],
    });
    expect(zero).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                           0%               0%",
        "mean over 1 shared case                          0%               0%",
        "",
      ].join("\n"),
    });
  });

  it("requires a score from every label", () => {
    // Each pair of labels shares a case that the other label didn't run.
    const found = compare(["mine", "main", "third"], {
      "mine/case-a/1": [scored(0.9)],
      "mine/case-b/1": [scored(0.25)],
      "mine/case-d/1": [scored(1)],
      "main/case-a/1": [scored(0.6)],
      "main/case-b/1": [scored(0.5)],
      "main/case-c/1": [scored(0.2)],
      "third/case-a/7": [scored(0.75)],
      "third/case-c/1": [scored(0.8)],
      "third/case-d/1": [scored(0.1)],
    });
    expect(found).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main            third",
        "case-a                                          90%              60%              75%",
        "case-b                                          25%              50%                -",
        "case-c                                            -              20%              80%",
        "case-d                                         100%                -              10%",
        "mean over 1 shared case                         90%              60%              75%",
        "",
      ].join("\n"),
    });
  });

  it("gives no mean when the labels share no case", () => {
    const disjoint = compare(["mine", "main"], {
      "main/case-a/1": [scored(0.6)],
      "mine/case-b/1": [scored(0.9)],
    });
    expect(disjoint).toEqual({
      status: 1,
      stdout: [
        "case                                           mine             main",
        "case-a                                            -              60%",
        "case-b                                          90%                -",
        "mean over 0 shared cases                          -                -",
        "",
      ].join("\n"),
    });

    const missing = compare(["mine", "missing"], { "mine/case-b/1": [scored(0.9)] });
    expect(missing).toEqual({
      status: 1,
      stdout: [
        "case                                           mine          missing",
        "case-b                                          90%                -",
        "mean over 0 shared cases                          -                -",
        "",
      ].join("\n"),
    });

    // One has only a run without grades, the other has no runs at all.
    const empty = compare(["mine", "missing"], { "mine/case-a/1": [] });
    expect(empty).toEqual({
      status: 1,
      stdout: [
        "case                                           mine          missing",
        "mean over 0 shared cases                          -                -",
        "",
      ].join("\n"),
    });
  });

  it("averages runs within cases and skips empty grades", () => {
    const found = compare(["mine", "main"], {
      "mine/case-a/1": [scored(1, 3), scored(0, 1)],
      "mine/case-a/2": [scored(0)],
      "mine/case-a/3": [],
      "mine/case-a/4": '{"replies":[',
      "mine/case-b/1": [scored(1)],
      "mine/case-c/1": [],
      "mine/case-d/1": [],
      "main/case-a/1": [scored(0)],
      "main/case-b/1": [scored(0.5)],
      "main/case-c/1": [scored(0.8)],
      "main/case-d/1": [],
    });
    expect(found).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                          38%               0%",
        "case-b                                         100%              50%",
        "case-c                                            -              80%",
        "mean over 2 shared cases                        69%              25%",
        "",
      ].join("\n"),
    });

    // The mean of 37.5% and 99% is 68.25%. From the rounded 38% it would be 69%.
    const unrounded = compare(["mine", "main"], {
      "mine/case-a/1": [scored(0.37)],
      "mine/case-a/2": [scored(0.38)],
      "mine/case-b/1": [scored(0.99)],
      "main/case-a/1": [scored(0)],
      "main/case-b/1": [scored(0.5)],
    });
    expect(unrounded).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                          38%               0%",
        "case-b                                          99%              50%",
        "mean over 2 shared cases                        68%              25%",
        "",
      ].join("\n"),
    });
  });

  it("leaves out a finished run that has no grades", () => {
    const found = compare(["mine", "main"], {
      "mine/case-a/1": [scored(0.9)],
      // A whole trace, with no grades file next to it.
      "mine/case-a/2": JSON.stringify(TRACE),
      "main/case-a/1": [scored(0.6)],
    });
    expect(found).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                          90%              60%",
        "mean over 1 shared case                         90%              60%",
        "",
      ].join("\n"),
    });
  });

  it("averages the shared case when it is not listed first", () => {
    const found = compare(["mine", "main"], {
      "main/case-a/1": [scored(0.2)],
      "main/case-b/1": [scored(0.6)],
      "mine/case-b/1": [scored(0.9)],
    });
    expect(found).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                            -              20%",
        "case-b                                          90%              60%",
        "mean over 1 shared case                         90%              60%",
        "",
      ].join("\n"),
    });
  });

  it("gives no mean when only pairs of labels share a case", () => {
    const found = compare(["mine", "main", "third"], {
      "mine/case-a/1": [scored(0.9)],
      "mine/case-c/1": [scored(1)],
      "main/case-a/1": [scored(0.6)],
      "main/case-b/1": [scored(0.2)],
      "third/case-b/1": [scored(0.8)],
      "third/case-c/1": [scored(0.1)],
    });
    expect(found).toEqual({
      status: 1,
      stdout: [
        "case                                           mine             main            third",
        "case-a                                          90%              60%                -",
        "case-b                                            -              20%              80%",
        "case-c                                         100%                -              10%",
        "mean over 0 shared cases                          -                -                -",
        "",
      ].join("\n"),
    });
  });

  it("gives every run of a case the same say, unrounded", () => {
    // A third, a third and two fifths average 35.6%. Rounded first, they would give 35%.
    const found = compare(["mine", "main"], {
      "mine/case-a/1": [scored(1, 1), scored(0, 2)],
      "mine/case-a/2": [scored(1, 1), scored(0, 2)],
      "mine/case-a/3": [scored(1, 2), scored(0, 3)],
      "main/case-a/1": [scored(0)],
    });
    expect(found).toEqual({
      status: 0,
      stdout: [
        "case                                           mine             main",
        "case-a                                          36%               0%",
        "mean over 1 shared case                         36%               0%",
        "",
      ].join("\n"),
    });
  });
});
