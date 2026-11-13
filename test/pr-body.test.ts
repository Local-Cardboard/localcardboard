import { describe, expect, it } from "vitest";
import { runPrBody } from "@/tools/pr-body";
import { mergerStandIn, standIn, WORDING } from "./pr-check/stand-in";

// pr:body (src/tools/pr-body.ts) through the stand-ins: the PR's body as
// GitHub's read gives it, and each body the command would write.
const FOOTER = "🤖 Generated with [Claude Code](https://claude.com/claude-code)";

// Laid out as merged #372's is, with CodeRabbit's summary after the footer.
const BODY = [
  "Closes #358",
  "",
  "## Summary",
  "",
  "`npm run pr:findings <n>` prints a PR's findings.",
  "",
  "### Sketch",
  "",
  "One read of each list.",
  "",
  "## Evidence",
  "",
  "Before and after.",
  "",
  "## Decided",
  "",
  "- Size: 293 added against 300.",
  "",
  "## Only Hydrogen",
  "",
  "Hydrogen: nothing found.",
  "",
  FOOTER,
  "",
  "## Summary by CodeRabbit",
  "",
  "* **New Features**",
].join("\n");

async function ran(args: string[], options: { file?: string; failing?: string } = {}) {
  const github = standIn({ wording: { ...WORDING, body: BODY }, failing: options.failing });
  const merger = mergerStandIn();
  const lines: string[] = [];
  const code = await runPrBody(args, {
    github,
    merger,
    readFile: () => options.file ?? "",
    print: (line) => lines.push(line),
  });
  const written = merger.edited as { pr: number; body: string }[];
  return { code, printed: lines.join("\n"), written };
}

describe("pr:body", () => {
  it("replaces a section, up to the next heading of its level", async () => {
    const { code, printed, written } = await ran(["372", "Summary", "summary.md"], {
      file: "One command prints them.\n\n### Sketch\n\nTwo reads.\n",
    });

    const summary = BODY.slice(BODY.indexOf("## Summary\n"), BODY.indexOf("## Evidence"));
    const after = BODY.replace(
      summary,
      "## Summary\n\nOne command prints them.\n\n### Sketch\n\nTwo reads.\n\n",
    );
    expect(written).toEqual([{ pr: 372, body: after }]);
    expect(printed).toBe('#372: "Summary" replaced.');
    expect(code).toBe(0);

    const unknown = await ran(["372", "Turned down", "x.md"], { file: "x" });
    expect(unknown.written).toEqual([]);
    expect(unknown.printed).toContain(
      '"Turned down" isn\'t a section of ours. They are: Your decision, Ronny; Summary; ' +
        "Evidence; Merge Danger; Decided; Review comments turned down; Only CodeRabbit; " +
        "Only Hydrogen.",
    );
    expect(unknown.code).toBe(2);
  });

  it("adds a missing section in the PR body's order, and --remove takes it out", async () => {
    const turnedDown = "- [Greptile](https://example.com/1): the name is kept.";
    const added = await ran(["372", "review comments turned down", "x.md"], {
      file: `${turnedDown}\n`,
    });

    const withIt = BODY.replace(
      "## Only Hydrogen",
      `## Review comments turned down\n\n${turnedDown}\n\n## Only Hydrogen`,
    );
    expect(added.written).toEqual([{ pr: 372, body: withIt }]);
    expect(added.printed).toBe('#372: "Review comments turned down" added.');

    // The footer ends the last section: it and CodeRabbit's summary below it stay.
    const removed = await ran(["372", "Only Hydrogen", "--remove"]);
    const without = BODY.replace("## Only Hydrogen\n\nHydrogen: nothing found.\n\n", "");
    expect(removed.written).toEqual([{ pr: 372, body: without }]);
    expect(removed.printed).toBe('#372: "Only Hydrogen" removed.');
    expect(removed.code).toBe(0);
  });

  it("writes nothing when the body can't be read", async () => {
    const { code, printed, written } = await ran(["372", "Decided", "x.md"], {
      file: "- New.",
      failing: "HTTP 502: Bad Gateway",
    });

    expect(written).toEqual([]);
    expect(printed).toBe("Couldn't read #372's body: HTTP 502: Bad Gateway. Nothing written.");
    expect(code).toBe(1);
  });
});
