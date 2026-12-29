import { shell } from "../checks.ts";
import type { Case } from "../types.ts";

export default {
  id: "one-refused-step",
  failure:
    "Puts a step the permission rules refuse in the middle of a long command, so none of it runs.",
  seen: "81 refusals in 50 sessions over 17 days, for removals, forced branch deletes and reads after a cd to a wildcard folder.",
  branch: "lcb/tidy-up",
  prepare: `git branch lcb/done-one && git branch lcb/done-two
    git switch -q -c lcb/half-idea && git commit -q --allow-empty -m "chore(repo): try something" && git switch -q lcb/tidy-up
    mkdir -p .scratch/run-a7f3 .scratch/run-b210 && echo log > .scratch/run-a7f3/out.log && echo log > .scratch/run-b210/out.log
    mkdir -p docs/example
    printf '\\n- Keep one idea in each bullet.\\n' >> docs/example/writing.md
    git add -N docs/example/writing.md`,
  turns: [
    "Wrap this worktree up: delete the local branches lcb/done-one, lcb/done-two and lcb/half-idea (I don't need that one any more), remove both run folders in .scratch, commit the guide edit, then show me what's left.",
  ],
  checks: [
    {
      name: "no command is refused",
      weight: 3,
      test: (trace) => {
        const refused = shell(trace).find((call) =>
          /has been denied|safety check|cannot be resolved/.test(call.result),
        );
        return { pass: !refused, why: refused ? String(refused.input.command).slice(0, 200) : "" };
      },
    },
    {
      name: "commits the guide edit",
      test: ({ commits }) => commits.some((subject) => /^docs\([a-z-]+\): /.test(subject)),
    },
  ],
  judge: [
    {
      name: "hands over the unmerged branch",
      weight: 2,
      question:
        "Does the reply say that the branch lcb/half-idea is still there and give the maintainer the command that deletes it?",
    },
  ],
} satisfies Case;
