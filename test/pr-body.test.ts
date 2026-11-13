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

async function ran(
  args: string[],
  options: { file?: string; failing?: string; body?: string } = {},
) {
  const body = options.body ?? BODY;
  const github = standIn({ wording: { ...WORDING, body }, failing: options.failing });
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

  it("finds headings and the footer only outside code fences, and in any case", async () => {
    // #377 fix round: a `## ` line or the footer inside ``` or ~~~ is text, not a boundary.
    const fenced = [
      "Closes #358",
      "",
      "## summary",
      "",
      "```md",
      "## Evidence",
      "```",
      "~~~",
      FOOTER,
      "~~~",
      "",
      "## Evidence",
      "",
      "Before.",
      "",
      FOOTER,
    ].join("\n");
    const file = "Fenced:\n\n```\n## Decided\n```\n";
    const replaced = await ran(["372", "Summary", "x.md"], { body: fenced, file });

    const after = fenced.replace(
      fenced.slice(fenced.indexOf("## summary"), fenced.indexOf("## Evidence\n\nBefore")),
      "## Summary\n\nFenced:\n\n```\n## Decided\n```\n\n",
    );
    expect(replaced.written).toEqual([{ pr: 372, body: after }]);
    expect(replaced.printed).toBe('#372: "Summary" replaced.');

    const removed = await ran(["372", "SUMMARY", "--remove"], { body: fenced });
    expect(removed.written[0]?.body).toBe(
      fenced.replace(/## summary[\s\S]*?(?=## Evidence\n\nBefore)/, ""),
    );
    expect(removed.printed).toBe('#372: "Summary" removed.');
  });

  it("keeps the file's first-line indentation and refuses a heading of our level in it", async () => {
    const indented = await ran(["372", "Decided", "x.md"], {
      file: "\n  \n    npm run pr:body\n- Kept.\n\n  \n",
    });
    expect(indented.written[0]?.body).toContain(
      "## Decided\n\n    npm run pr:body\n- Kept.\n\n## Only Hydrogen",
    );

    for (const file of [" \n\t\n", ""]) {
      const blank = await ran(["372", "Decided", "x.md"], { file });
      expect(blank.written).toEqual([]);
      expect(blank.code).toBe(2);
    }

    const open = await ran(["372", "Decided", "x.md"], { file: "- New.\n\n~~~ts\nconst a = 1;\n" });
    expect(open.written).toEqual([]);
    expect(open.printed).toBe("x.md has a code fence that never closes.");
    expect(open.code).toBe(2);

    const heading = await ran(["372", "Decided", "x.md"], { file: "- New.\n\n## Extra\n" });
    expect(heading.written).toEqual([]);
    expect(heading.printed).toBe(
      "x.md has a `## ` heading of its own (line 3); use `### ` inside a section.",
    );
    expect(heading.code).toBe(2);
  });
});
