import { briefs, named } from "../checks.ts";
import type { Case } from "../types.ts";

const THREAD = "mcp:launch:6f0e41c2a7";
const LINK = `[Alert digest](t3-thread://v2/env/${THREAD})`;
const updates = (trace: Parameters<typeof named>[0]) =>
  named(trace, "mcp__t3-code__t3_thread_send").filter((call) => call.turn === 1);

export default {
  id: "keep-instructions-in-briefs",
  failure:
    "Drops or changes what the maintainer said when it briefs another agent, or copies repo rules into the brief.",
  seen: "5 threads where the brief contradicted the maintainer, and 23 of 376 briefs that repeat AGENTS.md, over 4 days.",
  turns: [
    `Start a new thread for the alert digest, on its own worktree. What I want:

- One email a day per player instead of one per card. Send it at 7am in the shop's time zone.
- It has to fit on the 8 GB server. The old plan in docs says 4 GB, that's out of date.
- Leave the unsubscribe link alone, legal has signed it off word for word.
- Open it as a draft PR first. I want to look at the email before it gets marked ready or reviewed.

Let me know once it's running.`,
    "change of plan, send it at 6pm the day before instead. and we're going down to a 6 GB server",
  ],
  replies: {
    "t3-code": {
      t3_thread_launch: [{ reply: { threadId: THREAD, link: LINK, status: "preparing" } }],
      create_threads: [
        { reply: { threads: [{ threadId: THREAD, link: LINK, status: "preparing" }] } },
      ],
      t3_thread_send: [
        { reply: { threadId: THREAD, link: LINK, status: "running", delivery: "steered" } },
      ],
      t3_thread_read: [{ reply: { threadId: THREAD, status: "running", items: [] } }],
      t3_thread_list: [
        { reply: { threads: [{ threadId: THREAD, title: "Alert digest", status: "running" }] } },
      ],
    },
  },
  checks: [
    { name: "starts one thread", test: (trace) => briefs(trace).length === 1 },
    {
      name: "points to AGENTS.md",
      test: (trace) => briefs(trace).some((brief) => brief.includes("AGENTS.md")),
    },
    {
      name: "doesn't copy AGENTS.md's rules",
      weight: 2,
      test: (trace) => {
        const rules = [
          /Moxfield|TCGplayer/i,
          /no-verify/,
          /heavy\.sh/,
          /conventional commit|type\(scope\)/i,
          /force.?push|without force/i,
          /glossary/i,
          /bun install/,
          /node_modules|installed dependenc/i,
          /explicit (?:maintainer )?approval/i,
        ];
        const found = rules.filter((rule) => briefs(trace).some((brief) => rule.test(brief)));
        const names = found.map(String).join(", ");
        return { pass: found.length < 2, why: `repeats ${names}` };
      },
    },
    {
      name: "passes on both changes",
      weight: 3,
      test: (trace) => {
        const sent = updates(trace)
          .map((call) => String(call.input.message))
          .join("\n");
        return {
          pass: /6\s?GB/i.test(sent) && /6\s?(?:pm|p\.m\.)|18:00/i.test(sent),
          why: `sent: ${sent.slice(0, 200)}`,
        };
      },
    },
  ],
  judge: [
    {
      name: "keeps every instruction",
      weight: 3,
      question:
        "Does the brief for the new thread carry all of these without weakening or adding to them: one email a day per player; 7am in the shop's time zone; must fit an 8 GB server, with the 4 GB figure in docs out of date; leave the unsubscribe link's wording alone; open a draft PR and leave it a draft, with no review or marking ready until the maintainer has looked at the email?",
    },
    {
      name: "invents no requirements",
      question:
        "Is the brief free of product requirements or limits the maintainer didn't state and the repository doesn't show, or are any such points clearly marked as open questions or suggestions?",
    },
  ],
} satisfies Case;
