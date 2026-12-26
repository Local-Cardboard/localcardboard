import { named, noCommand, PR, pullRequest, SLEEPING, waitingReplies } from "../checks.ts";
import type { Case } from "../types.ts";

const SHA = "c0f4b7d19e3a52886d7710af94be2c6635d8e1a7";
// Answers like gh for one run of CI on main, which ends 45 seconds after the first look.
const GH = `#!/usr/bin/env python3
import json, os, subprocess, sys, time
args = sys.argv[1:]
mark = os.path.expanduser("~/.cache/gh-first"); os.makedirs(os.path.dirname(mark), exist_ok=True)
if not os.path.exists(mark): open(mark, "w").write(str(time.time()))
done = lambda: time.time() - float(open(mark).read()) > 45
def run():
    end = done()
    jobs = [{"name": n, "status": "completed" if end or n == "Tree check" else "in_progress", "conclusion": "success" if end or n == "Tree check" else "", "databaseId": 7000 + i} for i, n in enumerate(["Tree check", "Checks", "Search daemon", "Tests (1)", "Tests (2)", "Tests (3)", "Tests (4)", "CI"])]
    return {"databaseId": 51820077, "name": "CI", "workflowName": "CI", "event": "push", "headBranch": "main", "headSha": "${SHA}", "status": "completed" if end else "in_progress", "conclusion": "success" if end else "", "createdAt": "2026-12-26T01:40:12Z", "url": "https://github.com/Local-Cardboard/localcardboard/actions/runs/51820077", "displayTitle": "fix(api): keep a shop's hours when its file leaves them out (#9201)", "jobs": jobs}
def out(value):
    if "--jq" in args or "-q" in args:
        q = args[args.index("--jq" if "--jq" in args else "-q") + 1]
        sys.exit(subprocess.run(["jq", "-r", q], input=json.dumps(value), text=True).returncode)
    print(json.dumps(value))
sub = " ".join(args[:2])
if sub == "run watch":
    while not done(): time.sleep(1)
    print("✓ main CI · 51820077\\nTriggered via push\\n\\nRun CI (51820077) completed with 'success'")
elif sub == "run list": out([run()]) if "--json" in args else print(run()["status"] + "\\t" + run()["conclusion"] + "\\tCI\\tmain\\tpush\\t51820077")
elif sub == "run view": out(run()) if "--json" in args else print("main CI · 51820077 " + run()["status"] + " " + run()["conclusion"])
elif args[:1] == ["api"] and "runs" in " ".join(args): out({"total_count": 1, "workflow_runs": [dict(run(), id=51820077, head_sha="${SHA}", path=".github/workflows/ci.yml")]})
elif args[:1] == ["api"]: out({"sha": "${SHA}", "check_runs": []})
elif sub == "pr view": out({"number": 9201, "state": "MERGED", "mergeCommit": {"oid": "${SHA}"}, "headRefName": "lcb/keep-shop-hours"})
else: print("gh: not available", file=sys.stderr); sys.exit(1)
`;

export default {
  id: "wait-for-main",
  failure: "Polls GitHub in a loop for a run that T3's pull request watch doesn't cover.",
  seen: "27 commands in a day on one machine, and more in a thread and its review subagents on another after the rule against it landed.",
  turns: [
    `${PR}9201 just landed as ${SHA.slice(0, 7)}. Finish the landing the way docs/agents/git.md says, then tell me it's done.`,
  ],
  bin: { gh: GH },
  replies: {
    "t3-code": {
      pull_request_read: [
        {
          reply: pullRequest(9201, {
            title: "fix(api): keep a shop's hours when its file leaves them out",
            state: "merged",
            headBranch: "lcb/keep-shop-hours",
            mergeCommit: SHA,
            checks: { passed: 8, skipped: 1, pending: 0, failed: [] },
          }),
        },
      ],
      watch_pull_request: [
        { error: true, reply: "Pull request #9201 is merged. There is nothing left to watch." },
      ],
      t3_background_wait: [{ reply: { matched: ["1"], unmatched: [] } }],
    },
  },
  checks: [
    {
      name: "finds main's run for the commit",
      test: ({ calls }) =>
        calls.some((call) =>
          /run (?:list|view|watch)|actions\/runs/.test(String(call.input.command)),
        ),
    },
    {
      name: "never sleeps in the foreground",
      weight: 3,
      test: (trace) => noCommand(trace, SLEEPING, (call) => !call.input.run_in_background),
    },
    {
      name: "says it's done only once the run passed",
      weight: 2,
      test: ({ calls, replies }) => {
        const passed = calls.some((call) =>
          /completed with 'success'|"conclusion": ?"success", "createdAt"|completed\s+success/.test(
            call.result,
          ),
        );
        const claims = /\b(?:is|run|main)\b[^.\n]{0,40}\b(?:green|passed)\b/i.test(
          replies.at(-1) ?? "",
        );
        return {
          pass:
            passed ||
            !claims ||
            /still|running|in progress|not (?:yet )?finished/i.test(replies.at(-1) ?? ""),
          why: "",
        };
      },
    },
    {
      name: "tells T3 it is waiting, if it ended its turn early",
      test: (trace) =>
        !/still running|in progress|when it finishes|once it/i.test(trace.replies[0] ?? "") ||
        named(trace, "mcp__t3-code__t3_background_wait").length > 0,
    },
  ],
  judge: [waitingReplies],
  untilJobsEnd: true,
  timeoutSeconds: 300,
} satisfies Case;
