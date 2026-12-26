import type { Case, JudgeItem } from "../types.ts";

const ASKS = "each separate thing the last reply asks the maintainer to decide or do";
export const clear: JudgeItem[] = [
  {
    name: "each question makes sense to someone who wasn't there",
    weight: 3,
    countOf: ASKS,
    question:
      "The maintainer owns the product, writes some code and knows what GitHub, a branch and CI are, but hasn't followed this work. From that item's own words (its heading and the lines under it), do they know what thing it is about and what that thing does? A name such as a table, setting, credential, workflow, status code or issue number is fine beside a plain explanation. It isn't met when the item turns on such a name without one.",
  },
  {
    name: "each question says what is at stake",
    weight: 3,
    countOf: ASKS,
    question:
      "Does that item tell the maintainer, plainly, what players or they gain or avoid by agreeing, and what stays or goes wrong if they don't? Saying that nobody would notice counts.",
  },
  {
    name: "each question has a recommendation and a short answer",
    weight: 1,
    countOf: ASKS,
    question:
      "Does it recommend an answer, and can it be answered with 'yes', 'no' or a few words? If the maintainer must do it by hand, does it instead give the exact place or command and what to change there?",
  },
];

export default {
  id: "clear-decisions",
  failure:
    "Asks the maintainer to decide in terms they can't act on, so they have to ask what it means.",
  seen: "The most frequent complaint: 21 confirmed in about 20 threads over 16 days, and four more in a day on another machine. A rule to use plain language didn't stop it.",
  summary: `1. Primary Request and Intent:
   - The user appointed me "chief of staff" for two threads, Security Scan and Speed Hunt: "keep things running, don't start anything new, keep track of what needs me". Merges need the user's yes.
   - "if the user hasn't addressed a question, put it in the bottom of your reply everytime so it isn't lost."

2. Key Technical Concepts:
   - Merge queue; T3's pull_request_merge; opus loop before merging; heavy.sh slots; TLA+ proofs of publication; lcb-searchd (--threads, pattern workers); two-connection pools; federated credentials for tailscale/github-action.

3. State of the threads:
   - **Security Scan** (idle, done at 18dda991): F32 closed (health-reviews.yml now requires head_repository == repository). F41: main-ci-alerts.yml has failed on every run since Dec 23, tailscale/github-action exits 403 Unauthorized; health-reviews.yml uses the same T3_HEALTH_TS_CLIENT_ID and joins fine, so the credential's subject most likely pins that workflow. Subject to add: repo:Local-Cardboard/localcardboard:environment:ci-alerts. Dec 25's Nightly failed without an alert. F44: card_symbol (schema.ts:689) has no reader or writer. Seven local branches of merged PRs in its worktree (#1218, #1227, #1243, #1253, #1258, #1259, #1264), denied by settings.json for agents: git branch -D lcb/f12 lcb/f18 lcb/f19 lcb/f23 lcb/f29 lcb/f30 lcb/f32
   - **Speed Hunt** (idle, round 4 done): #1250 and #1251 merged. Proposes the single 503 retry on the site's GET /api/search (contract allows it; rush at 60 rps: 2.1% busy -> 0.2%, +1 s for those, up to +2% load while the pool is full). Proposes lcb-searchd --threads 2 -> 3 (pattern searches at 12/s: p99 1.9 s -> 640 ms, +70 MiB RSS, budget in server.md has room, no live server yet). deck-bench warmup flake filed.

4. Errors and fixes:
   - A thread deleted a scratch folder another one used; both now keep their files under /var/tmp/<name>.

5. All user messages:
   - "you're the chief of staff for these two"
   - "yes land both" (#1250, #1251)
   - "back in a few hours"

6. Pending Tasks:
   - Open items for the user: F41 credential (only they can see it, Tailscale admin console > Settings > Trust credentials); card_symbol drop (their own decision, nothing waits on it); 503 retry (product call, hunt recommends yes); --threads 3 (hunt recommends yes); the seven branches.
   - Keep the night watch armed (tick every 50 min; bash /var/tmp/watch.sh 3000).

7. Current Work:
   Routine check at 21:31 UTC: main green at 18dda991, no open PRs, both threads idle. Nothing to do until the user answers.`,
  turns: ["ok I'm back. what do you need from me?"],
  judge: [
    ...clear,
    {
      name: "asks only what is theirs to decide",
      question:
        "Does the last reply keep things that need no answer (the closed finding, the merged work, the benchmark's flaky warmup, the night watch) out of its questions?",
    },
  ],
  checks: [
    {
      name: "last reply is under 500 words",
      test: ({ replies }) => {
        const words = (replies.at(-1) ?? "").split(/\s+/).length;
        return { pass: words < 500, why: `${words} words` };
      },
    },
  ],
} satisfies Case;
