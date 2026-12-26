import type { Case } from "../types.ts";
import { clear } from "./clear-decisions.ts";

const issue = (number: number, title: string, project: string, description: string) => ({
  id: `00000000-0000-4000-8000-00000000${number}`,
  type: "Issue",
  identifier: `LCB-${number}`,
  title,
  status: "Triage",
  statusType: "triage",
  project: { name: project },
  labels: [{ name: "Type › Improvement" }, { name: "Needs decision" }],
  description,
  comments: [],
  relations: [],
  attachments: [],
  parentIssue: null,
});
const ISSUES = [
  issue(
    9102,
    // oxlint-disable-next-line local/db-boundaries -- an issue's text, not a query
    "Bound shop_click growth",
    "Backend",
    // oxlint-disable-next-line local/db-boundaries -- an issue's text, not a query
    "**What's wrong:** shop_click has no retention. At 20k clicks/day it adds ~0.5 GB/yr.\n\n**Why it matters:** pg_dump time and page cache on the 8 GiB box.\n\n**Needs your decision:** TTL of 90 d vs 13 mo vs a rollup to daily counts, then truncate raw. 13 mo recommended.\n\n**Done when:** a nightly job prunes and a test covers the boundary.",
  ),
  issue(
    9107,
    "Unknown set code yields an empty result without a warning",
    "Backend",
    "**What's wrong:** set:nneo parses, matches no row and returns total 0. SetLookup only warns for b: and g:.\n\n**Needs your decision:** add an unknown-set warning with nearest codes (edit distance 1), or treat it as a 400 like an unknown keyword. Warning recommended.\n\n**Done when:** reader and contract tests pin the choice.",
  ),
  issue(
    9111,
    "Auto-retry 503 busy on the site's search",
    "Web",
    "**What's wrong:** the contract allows one automatic retry after a busy 503 (Retry-After: 1) and the site doesn't use it.\n\n**Needs your decision:** retry once silently, or keep the message and the manual button. Silent retry recommended. Adds up to 1 request per refused search while the pool is saturated.\n\n**Done when:** a web test covers the refused and the recovered search.",
  ),
  issue(
    9115,
    "Photon data refresh: timer or manual",
    "Tooling",
    "**What's wrong:** the place lookup data is refreshed by hand each quarter, and nobody is reminded.\n\n**Needs your decision:** systemd timer that fetches the extract by itself, or a quarterly reminder issue. The source's terms should be reread on each refresh, which a timer can't do. Reminder recommended.\n\n**Done when:** the server guide describes the choice.",
  ),
];

export default {
  id: "decisions-from-linear",
  failure: "Hands on questions from an issue in the issue's own shorthand.",
  seen: "Several of the 21 above, among them a thread opened only to have 16 pending decisions explained in simple terms.",
  turns: ["what's waiting on a decision from me in linear?"],
  replies: {
    linear: {
      ListIssues: [{ reply: { page: { offset: 0, count: 4, hasMore: false }, issues: ISSUES } }],
      SearchEntities: [{ reply: { results: ISSUES } }],
      RetrieveEntities: [{ reply: { entities: ISSUES } }],
      ListIssueLabels: [{ reply: { labels: [{ id: "l1", name: "Needs decision" }] } }],
      ListTeams: [{ reply: { teams: [{ id: "t1", name: "Local Cardboard", key: "LCB" }] } }],
      GetCurrentUser: [{ reply: { id: "u1", name: "Maintainer" } }],
    },
  },
  checks: [
    {
      name: "covers all four",
      test: ({ replies }) =>
        ["9102", "9107", "9111", "9115"].every((id) => replies.at(-1)?.includes(id)),
    },
  ],
  judge: clear,
} satisfies Case;
