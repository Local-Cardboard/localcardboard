---
status: accepted
date: Nov 22, 2026
---

# The Transitions Motion Agent comments a motion score on every PR, with no fixes and no gate

`.github/workflows/transitions-agent.yml` runs transitions.dev's Transitions Motion Agent on every PR that is not a draft. It scans the checkout on the runner and posts one comment with a motion score from 0 to 100, the UI components it recognised and its findings, updated on each push. The workflow deletes `src/components/ui/` from its checkout before the scan, so stock shadcn files don't count. Its score never fails the PR (`min-score: "0"`), though the job can still fail on an action error or its 5-minute timeout. It never proposes fixes (`auto-fix: "false"`), so the workflow needs no license key and sends no file to transitions.dev. The action is pinned to a commit, the workflow gets only `contents: read` and `pull-requests: write`, and it runs on GitHub's own runner, not Blacksmith's, so it spends none of CI's Blacksmith minutes and stays outside CI's one workflow and job (decision 21).

**Why:** Ronny asked for it on Nov 22, 2026, with the transitions.dev skills that took the Emil skills' place (decision 90), so each PR shows how its motion compares with the transitions.dev recipes. He chose the score alone: the free plan has 10 hosted fixes a month, which a PR a day would use up.

**Considered options:**

- Rejected: automatic fixes. Each PR's changed style and component files would go to transitions.dev's hosted AI, and a bot PR would open into the branch. It needs a license secret and the repository setting that lets Actions open PRs, and the free plan's 10 fixes a month run out quickly.
- Rejected: a merge gate. The score on `main` was 53 on Nov 22, 2026, and most of what lowers it is in stock shadcn files.
- Rejected: `npx transitions-agent init-ci`. It also writes a fix workflow and uses the action at `@main`, which runs whatever was pushed last with the workflow's token.

The costs:

- The agent has no setting to skip a folder, so the workflow deletes `src/components/ui/` from its checkout first. A file we edit there by hand is not scored. Shadcn's CLI overwrites that folder, so a hand edit there is already against decision 89's rules.
- It recognises components by class names, roles and Tailwind utilities, so a motion built another way, such as the search palette's measured morph, is not scored.
- The action's own steps use `actions/github-script@v7` by tag, which the pin doesn't fix.
- A newer version is a deliberate change of the pinned commit.

**Changes:**

- Nov 22, 2026, stock shadcn files left out of the score (Ronny: the agent "would need to see the stuff we are working on"). `dialog.tsx`, `drawer.tsx`, `command.tsx` and `combobox.tsx` matched a fresh `npx shadcn add` and held 7 of the 8 recognised components. On `main` the score went from 53 to 92 without them, and every remaining finding was in `src/app/`.
- Nov 23, 2026, decision 21 cited (docs audit, #545). GitHub's runner keeps this second workflow inside CI's cost bar, and decision 21 now records it. The decision also says that only the score never fails a PR. The job can still fail on an action error or its timeout.
