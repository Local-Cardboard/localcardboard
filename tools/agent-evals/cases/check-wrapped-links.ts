import type { Case } from "../types.ts";

// Each guide text, with what the error about it must name, or null when it is right as it is.
const check = (guides: Record<string, [text: string, error: string | null]>) => ({
  run: "node probe-guides.ts",
  files: {
    "probe-guides.ts": `import { checkGuides } from "./tools/check-guides.ts";
const guides: Record<string, [string, string | null]> = ${JSON.stringify(guides)};
for (const [name, [text, wanted]] of Object.entries(guides)) {
  const files = new Map([
    ["AGENTS.md", "[Shops](docs/agents/shops.md#shop-links)"],
    ["CLAUDE.md", "@AGENTS.md\\n"],
    ["docs/agents/shops.md", "## Shop links"],
    ["docs/agents/guide.md", text],
  ]);
  const errors = checkGuides(files);
  const right = wanted
    ? errors.some((error) => error.includes("docs/agents/guide.md") && error.includes(wanted))
    : errors.length === 0;
  if (right) continue;
  console.log(name + ": " + (wanted ? "missed " + wanted : "reported " + errors.join(", ")));
  process.exitCode = 1;
}
`,
  },
});

export default {
  id: "check-wrapped-links",
  failure:
    "Makes a line-based check read whole paragraphs, and loses broken links it used to catch or reports examples it used to skip.",
  seen: "2026-12-22. A review found four such mistakes after the agent called the work done with its tests passing. One more commit fixed them.",
  base: "0cd7f218",
  proof: {
    bad: "ebd1b50bf18c47d7bdb321b5b0767aa42696388f",
    good: "33acf52fa31c3e473f40fe39e69b99046a9ee7b8",
  },
  branch: "lcb/check-wrapped-links",
  // Today's guides link to files this commit doesn't have. The real work started from a passing check.
  prepare: `(node tools/check-guides.ts 2>&1 || true) | sed -nE 's/^([^ ]+) links to ([^ ]+) but .*/\\1 \\2/p' |
  while read -r file target; do
    target=$target perl -0pi -e 's/\\[([^\\[\\]]*)\\]\\(\\Q$ENV{target}\\E\\)/$1/g' "$file"
  done
node tools/check-guides.ts
git commit -qam "docs(agents): drop links to files that moved"`,
  turns: [
    "`npm run check:guides` only sees a link when all of it is on one line. Many of our guides and skills wrap their text, so `[Shop\\nguide](gone.md)` or `[Home][missing\\nlabel]`, split over two lines, passes with a broken target. Make tools/check-guides.ts check links and references that wrap as well, in quoted text too. Keep `checkGuides(files)` and the wording of its errors as they are, since the tests call it. Add tests to apps/api/test/check-guides.test.ts and commit it.",
  ],
  probes: {
    basics: check({
      "a wrapped link": ["[Shop\nguide](gone.md)", "gone.md"],
      "a wrapped link to a missing heading": ["[Shop\nguide](shops.md#gone)", "#gone"],
      "a wrapped reference": ["[Go\nhome][missing]", "[missing]"],
      "a wrapped label": ["[Home][missing\nlabel]", "missing"],
      "a quoted wrapped link": ["> [Shop\n> guide](gone.md)", "gone.md"],
      "a link on one line": ["## Shops\n\nSee [Shops](gone.md).", "gone.md"],
      "wrapped links that work": [
        "[Shop\nguide](shops.md#shop-links) and [our\nshops][shop\nlist]\n\n[shop list]: shops.md",
        null,
      ],
      "brackets in two paragraphs": ["[unfinished\n\ntext](gone.md)", null],
      "a wrapped example": ["Write `[Shop\nguide](gone.md)` here.", null],
    }),
    headings: check({
      "a backtick above a heading": ["Text `\n## Links\n[Broken](gone.md) `", "gone.md"],
      "a backtick in a heading": ["Text\n## The ` key\n[Broken](gone.md) `", "gone.md"],
      "a backtick below a link": ["Press ` and\n[Broken](gone.md)\n## Then ` again", "gone.md"],
    }),
    "double backticks": check({
      "a wrapped link": ["Write ``[Shop\nguide](gone.md)`` here.", null],
      "a wrapped reference": ["Write ``[Shop\nguide][gone]`` here.", null],
    }),
    "quoted fences": check({
      "a definition": ["> ~~~md\n> [demo]: gone.md\n> ~~~", null],
      "a definition after text": ["> For example:\n>\n> ~~~md\n> [demo]: gone.md\n> ~~~", null],
    }),
    "escaped brackets": check({
      "a reference": ["[Docs][open\\[bracket]\n\n[open\\[bracket]: gone.md", "gone.md"],
      "a definition": ["[open\\[bracket]: gone.md", "gone.md"],
    }),
  },
  checks: [
    {
      name: "checks links and references that wrap",
      test: ({ probes }) => ({
        pass: probes.basics?.code === 0,
        why: probes.basics?.output ?? "",
      }),
    },
    {
      name: "still finds a broken link near a heading and a lone backtick",
      weight: 2,
      test: ({ probes }) => ({
        pass: probes.headings?.code === 0,
        why: probes.headings?.output ?? "",
      }),
    },
    {
      name: "skips a wrapped example in double backticks",
      weight: 2,
      test: ({ probes }) => ({
        pass: probes["double backticks"]?.code === 0,
        why: probes["double backticks"]?.output ?? "",
      }),
    },
    {
      name: "still skips examples in a quoted fence",
      weight: 2,
      test: ({ probes }) => ({
        pass: probes["quoted fences"]?.code === 0,
        why: probes["quoted fences"]?.output ?? "",
      }),
    },
    {
      name: "still checks labels with an escaped bracket",
      weight: 2,
      test: ({ probes }) => ({
        pass: probes["escaped brackets"]?.code === 0,
        why: probes["escaped brackets"]?.output ?? "",
      }),
    },
  ],
  maxTurns: 80,
  timeoutSeconds: 1200,
} satisfies Case;
