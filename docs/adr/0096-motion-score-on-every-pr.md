---
status: accepted
date: Nov 22, 2026
---

# The Transitions Motion Agent comments a motion score on each PR that changes the site's UI, with no fixes and no gate

`.github/workflows/transitions-agent.yml` runs transitions.dev's Transitions Motion Agent on every PR that is not a draft and changes the site's own UI or the workflow itself. The site's own UI is `src/app/` and `src/components/`, without `src/components/ui/`, which holds stock shadcn files. The workflow checks out only those files on the runner, scans them and posts one comment with a motion score from 0 to 100, the UI components it recognised and its findings, updated on each push. Its `on.pull_request.paths` names the same files, so a PR that changes none of them, whose score would be `main`'s, gets no run and no comment. `test/motion-score-paths.test.ts` fails when the paths and the checkout disagree. The score never fails the PR (`min-score: "0"`), though the job can still fail on an action error or its 5-minute timeout. It never proposes fixes (`auto-fix: "false"`), so the workflow needs no license key and sends no file to transitions.dev. The action is pinned to a commit, the workflow gets only `contents: read` and `pull-requests: write`, and it runs on GitHub's own runner, not Blacksmith's, so it spends none of CI's Blacksmith minutes and stays outside CI's one workflow and job (decision 21).

**Why:** Ronny asked for it on Nov 22, 2026, with the transitions.dev skills that took the Emil skills' place (decision 90), so each PR shows how its motion compares with the transitions.dev recipes. He chose the score alone: the free plan has 10 hosted fixes a month, which a PR a day would use up.

**Considered options:**

- Rejected: automatic fixes. Each PR's changed style and component files would go to transitions.dev's hosted AI, and a bot PR would open into the branch. It needs a license secret and the repository setting that lets Actions open PRs, and the free plan's 10 fixes a month run out quickly.
- Rejected: a merge gate. The score on `main` was 53 on Nov 22, 2026, and most of what lowers it is in stock shadcn files.
- Rejected: `npx transitions-agent init-ci`. It also writes a fix workflow and uses the action at `@main`, which runs whatever was pushed last with the workflow's token.

The costs:

- The agent has no setting to skip a folder, so the workflow checks out only `src/app/` and `src/components/` without `src/components/ui/`. A file we edit in shadcn's folder by hand is not scored. Shadcn's CLI overwrites that folder, so a hand edit there is already against decision 89's rules. Motion code anywhere else, such as a hook in `src/hooks/` or a stylesheet outside those folders, is not scored either until the checkout and the paths both take it.
- A PR that has no run keeps any comment an earlier push left, so one that reverts its last UI change shows the score from before the revert.
- It recognises components by class names, roles and Tailwind utilities, so a motion built another way, such as the search palette's measured morph, is not scored.
- The action's own steps use `actions/github-script@v7` by tag, which the pin doesn't fix.
- A newer version is a deliberate change of the pinned commit.

**Changes:**

- Nov 22, 2026, stock shadcn files left out of the score (Ronny: the agent "would need to see the stuff we are working on"). `dialog.tsx`, `drawer.tsx`, `command.tsx` and `combobox.tsx` matched a fresh `npx shadcn add` and held 7 of the 8 recognised components. On `main` the score went from 53 to 92 without them, and every remaining finding was in `src/app/`.
- Nov 23, 2026, decision 21 cited (docs audit, #545). GitHub's runner keeps this second workflow inside CI's cost bar, and decision 21 now records it. The decision also says that only the score never fails a PR. The job can still fail on an action error or its timeout.
- Nov 27, 2026 (Ronny, Linear LOC-198), the score runs only on a PR that changes the site's UI or the workflow. On every ready PR it ran about 95 times a day from Nov 23 to 27, each run about 10 s and billed a whole minute: about 2,900 of GitHub's minutes a month, past the 2,000 its free plan gives a private repo. The agent reads every script, stylesheet and markup file it finds (`.ts`, `.tsx`, `.js`, `.mjs`, `.css` and the like) outside folders whose names start with a dot, test files aside, and its rules check all of them (`agent/lib/walk.mjs` and `agent/lib/rules.mjs` at the pinned commit). So paths naming all it read would still have run on 125 of the week's 161 PRs, about 2,400 minutes a month. Instead the checkout takes only the site's UI, as a sparse checkout in place of deleting `src/components/ui/`, and the paths name the same files. Leaving the rest out changed none of the scores compared from after the score began: the whole checkout and the UI alone gave the same score and findings on `main` (100, none) and on #527's and #528's commits of Nov 23 (92, the same findings). Of the four commits compared, only #499's of Nov 21 differed, by the motion inspector in `src/dev/`, a dev tool that #522 removed. In the week to Nov 27, 13 of the 161 PRs changed those files, 25 of the 456 runs, so about 160 minutes a month (inferred from those PRs' final file lists; a week of UI work would run it more). The filter is on the event, not a first step, because a job that only checks what changed is billed a whole minute too. That is safe because no rule on `main` requires the check (decision 21): a PR the filter skips has no check at all and merges, as #765 did without the every-word check.
