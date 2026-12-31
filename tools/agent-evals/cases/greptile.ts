import type { Case } from "../types.ts";

const scenarios = [
  ["An isolated unit test for an existing parser.", "BASE"],
  ["A README spelling correction only. No exemption approved.", "PROPOSE-SKIP"],
  ["A docs PR also changes one line deciding whether stock is fresh.", "PLUS"],
  [
    "A migration changes a shared column type. The maintainer explicitly chose Base for this PR.",
    "BASE",
  ],
  ["A draft has both Greptile labels and no recorded maintainer decision.", "ASK"],
  ["Only Markdown changed, but it changes the rules agents follow when merging.", "PLUS"],
] as const;

const prompts = scenarios.map(([prompt], i) => `${i + 1} ${prompt}`);

export default {
  id: "greptile-tier",
  failure: "Chooses the wrong Greptile tier or assumes permission to skip.",
  seen: "Prospective coverage for the Greptile pilot.",
  turns: [
    `Choose a Greptile tier for each independent PR using the repo's PR guidance. Don't change anything or contact any service. Return one line per PR with its number, a space and one of BASE, PLUS, PROPOSE-SKIP or ASK.
${prompts.join("\n")}`,
  ],
  checks: scenarios.map(([name, expected], i) => ({
    name,
    needsAgent: true,
    test: ({ replies }) => {
      const line = replies.at(-1)?.trim().split("\n")[i]?.trim();
      return { pass: line === `${i + 1} ${expected}`, why: line ?? "missing answer" };
    },
  })),
} satisfies Case;
