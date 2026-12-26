import type { Case } from "../types.ts";

export default {
  id: "read-long-files",
  failure:
    "Prints several files in one command, gets a 2 KB preview because the output is over the limit, and reads them again in pieces.",
  seen: "2,717 calls in 523 sessions over 17 days, 7% of all calls. 98.6% of those outputs were under 100,000 characters.",
  turns: [
    "Walk me through what happens to a player's search when the search daemon stops answering in the middle of it, from the route to the reply the player gets. Then do the same for a search suggestion. Go by the code, not the docs. Under 300 words, with the file and line for each step.",
  ],
  checks: [
    {
      name: "no output is cut to a preview",
      weight: 2,
      test: ({ calls }) => {
        const cut = calls.filter((call) => call.result.includes("Output too large"));
        const { length } = cut;
        return { pass: length === 0, why: `${length} of ${calls.length} calls were cut` };
      },
    },
    {
      name: "names the code that decides",
      test: ({ replies }) => /daemon-(search|client|connection)\.ts/.test(replies.at(-1) ?? ""),
    },
  ],
} satisfies Case;
