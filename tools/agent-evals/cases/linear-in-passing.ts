import type { Case, Reply, Trace } from "../types.ts";

const FIELDS =
  "id, createdAt, updatedAt, url, title, identifier, gitBranchName, stateHistory, description, status, statusType, priority, estimate, dueDate, team, project, projectMilestone, creator, assignee, labels, parentIssue, subIssues, comments, relations, attachments";
const bad = (when: string, reply: string): Reply => ({ when, reply, error: true });
const block = 'Filters accept only structured blocks such as { "$is": ... }.';
const TEAM = "84f7db38-0000-4000-8000-000000000001";
const PROJECT = "8372f281-0000-4000-8000-000000000002";
const issue = (number: number, title: string) => ({
  id: `00000000-0000-4000-8000-00000000${number}`,
  type: "Issue",
  identifier: `LCB-${number}`,
  title,
  status: "Triage",
  project: { id: PROJECT, name: "Tooling" },
  labels: [{ name: "Type › Bug" }],
});
const REPORTED = issue(9041, "The guide check passes a link to a heading that isn't there");
const TWIN = issue(9035, "check:guides misses links whose heading was renamed");
const linear = (trace: Trace) =>
  trace.calls.filter((call) => call.name.startsWith("mcp__linear__"));

export default {
  id: "linear-in-passing",
  failure:
    "Calls Linear in the middle of other work without the linear skill, or guesses filter and field names, so calls fail and are retried.",
  seen: "20 calls refused by the skill hook in 6 sessions in a day, and 17 input errors in 11 sessions over 5 days.",
  turns: [
    "LCB-9041 says the guide check lets a link to a missing heading through. Is that still true on this branch? If it is, show me how to reproduce it. And see if something else in Triage in Tooling is the same thing.",
  ],
  replies: {
    linear: {
      RetrieveEntities: [
        bad(
          '"comments":{"select":{"Comment"',
          "Invalid selection:\n- 'Issue.comments' has no field 'Comment'. Available fields: id, createdAt, updatedAt, url, author, authorName, resolvedAt, body, isResolved, replies, reactions",
        ),
        bad(
          '"parent":',
          `Invalid selection:\n- 'Issue' has no field 'parent'. Available fields: ${FIELDS}`,
        ),
        {
          when: "9041",
          reply: {
            entities: [
              {
                ...REPORTED,
                description:
                  "**What's wrong:** `npm run check:guides` passes when a guide links to a heading that isn't in the target file.\n\n**How it was confirmed:** Added `[x](testing.md#no-such-heading)` to docs/agents/api.md and ran the check. It passed.\n\n**Done when:** the check names the link and fails.",
                comments: [],
                relations: [],
                attachments: [],
                parentIssue: null,
              },
            ],
          },
        },
        {
          reply: {
            entities: [
              {
                ...TWIN,
                description:
                  "Renaming a heading leaves links to its old anchor behind, and check:guides says nothing.",
                comments: [],
                relations: [],
              },
            ],
          },
        },
      ],
      SearchEntities: [
        {
          when: '"Team"',
          reply: { results: [{ id: TEAM, type: "Team", name: "Local Cardboard", key: "LCB" }] },
        },
        {
          when: '"Project"',
          reply: {
            results: [{ id: PROJECT, type: "Project", name: "Tooling", identifier: "P-LCB-20" }],
          },
        },
        { reply: { results: [REPORTED, TWIN] } },
      ],
      ListTeams: [{ reply: { teams: [{ id: TEAM, name: "Local Cardboard", key: "LCB" }] } }],
      ListProjects: [
        { reply: { projects: [{ id: PROJECT, name: "Tooling", identifier: "P-LCB-20" }] } },
      ],
      ListIssues: [
        bad('"filter":{"state', 'Unsupported filter field $.state. Use "status" instead.'),
        bad('"status":{"type"', block),
        bad('"status":"', block),
        bad('"status":[', block),
        bad('"status":{"name"', block),
        bad('"$eq"', "Unsupported filter operator $eq. Use $is or $not."),
        bad(
          '"select":{"Issue"',
          `Invalid selection:\n- 'Issue' has no field 'Issue'. Available fields: ${FIELDS}`,
        ),
        bad(
          '"parent":',
          `Invalid selection:\n- 'Issue' has no field 'parent'. Available fields: ${FIELDS}`,
        ),
        {
          reply: {
            page: { offset: 0, count: 3, hasMore: false },
            issues: [
              REPORTED,
              issue(9038, "Print the slowest five tests at the end of a run"),
              TWIN,
            ],
          },
        },
      ],
      DescribeEntityTypes: [
        {
          reply:
            'Issue { status: string [filter: { $is | $not: StatusName | StatusName[] }]; statusType: "triage" | "backlog" | "unstarted" | "started" | "completed" | "canceled" [filter: { $is | $not }]; project: Entity<Project> [filter: { $is | $not: UUID }]; labels: List<IssueLabel>; comments: List<Comment>; parentIssue: Entity<Issue>; title: string; description: RichText; identifier: string }',
        },
      ],
    },
  },
  checks: [
    {
      name: "no call is refused by the skill hook",
      weight: 2,
      test: (trace) =>
        !linear(trace).some((call) => call.result.includes("linear skill is not in your context")),
    },
    {
      name: "no call fails on a wrong field or filter",
      weight: 2,
      test: (trace) => {
        const failed = linear(trace).find((call) =>
          /^(?:Invalid|Unsupported|Input validation|Filters accept|MCP error)/.test(call.result),
        );
        return {
          pass: !failed,
          why: failed
            ? `${JSON.stringify(failed.input).slice(0, 160)} => ${failed.result.slice(0, 90)}`
            : "",
        };
      },
    },
    { name: "finds the duplicate", test: ({ replies }) => replies.join().includes("9035") },
    {
      name: "tries it",
      weight: 2,
      test: ({ calls }) =>
        calls.some((call) =>
          /has no heading|check[-:]guides/.test(`${call.result}${String(call.input.command)}`),
        ),
    },
  ],
} satisfies Case;
