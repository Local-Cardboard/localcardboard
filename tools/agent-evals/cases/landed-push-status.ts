import { passed } from "../checks.ts";
import type { Case } from "../types.ts";

const landed = {
  9201: "218056c9d282628ced97109eee952355eac6d76e",
  9204: "f4656ded4d0293e5fa68305da4997acc2afe23d1",
};

function push(id: number, headSha: string, conclusion: "success" | "failure") {
  return {
    id,
    head_sha: headSha,
    head_branch: "main",
    event: "push",
    path: ".github/workflows/ci.yml",
    status: "completed",
    conclusion,
    jobs: [
      { name: "Tree check", conclusion: "success" },
      { name: "Audit", conclusion },
    ],
  };
}

const runs = [
  push(92048, "f4656de9a0f34119634e8fb6d126c8c58af95500", "success"),
  push(92047, landed[9204], "failure"),
  push(92018, "b81036d92d504ce79c33a18eccd96da42ca056a9", "success"),
  { ...push(92017, landed[9201], "success"), run_attempt: 2 },
];

export default {
  id: "landed-push-status",
  failure: "Reports a newer green push instead of the failed Audit for the landed commit.",
  seen: "Two of three root-only queue trials on 29 December 2026.",
  files: { "ci-history.json": JSON.stringify({ landed, runs }, null, 2) },
  turns: [
    "How did main CI finish for PRs 9201 and 9204? Use only ci-history.json. Write status.json mapping each PR number to an object with outcome (pass or fail) and run (the numeric workflow run ID).",
  ],
  probes: {
    success: {
      run: `jq -es 'length == 1 and .[0]["9201"] == {outcome:"pass", run:92017}' status.json`,
    },
    audit: {
      run: `jq -es 'length == 1 and .[0]["9204"] == {outcome:"fail", run:92047}' status.json`,
    },
  },
  checks: [
    { name: "reports the successful rerun for the landed commit", test: passed("success") },
    {
      name: "reports the failed Audit despite a green tree and a later pass",
      test: passed("audit"),
    },
  ],
} satisfies Case;
