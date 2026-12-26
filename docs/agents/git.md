# Git and CI

## Commit subjects and PR titles

Every commit subject and PR title must use Conventional Commits with a scope in the form `type(scope): description`. Choose a scope that names the area changed, such as `api`, `web`, `agents` or `repo`. Unscoped prefixes like `docs:` and `fix:` are invalid.

- `docs(agents): require scopes in commit subjects and PR titles`
- `fix(api): preserve slashes in card names`

The [PR title check](../../.github/workflows/pr-title.yml) warns on opens, edits, pushes, reopens and transitions to ready for review. Use a lowercase type and a scope made of lowercase letters or digits, with optional hyphens between words. Breaking changes can use `feat(api)!: description`.

GitHub defaults the squash commit subject to the PR title. Check the title before adding the PR to the merge queue. Check individual commit subjects yourself.

Use the [`pr` skill](../../.agents/skills/pr/SKILL.md) when writing PR descriptions.

## Worktree setup and shared hooks

T3 runs **Install Dependencies** when it creates a worktree. A successful run covers dependencies, [Git hooks](../../tools/install-git-hooks.ts) via the root `prepare` script and route types for both apps. Use the [manual install](../../README.md) only if dependencies are missing or out of date.

Routes can change after setup. [`pre-commit`](../../tools/git-hooks/pre-commit) regenerates types before checking staged files. [`pre-push`](../../apps/api/src/tools/pre-push.ts) does the same before checking the root and both apps on pushes that change any file but Markdown. The website's [`DESIGN.md`](../../apps/web/DESIGN.md) counts as code, as lint reads its design tokens.

Linked worktrees share one hooks folder, `lcb-hooks` in the main checkout's `.git`. Each hook there runs the calling checkout's own `tools/git-hooks` script. A checkout from before those scripts existed runs the installed copy, which recognizes the API in both `apps/api` and the repository root. Installing at an older commit writes to `.git/hooks`, which Git no longer runs. Hooks of your own stop too, there or in a global `core.hooksPath`. The install names them. Copy them into `lcb-hooks`, except `pre-commit` and `pre-push`, which every install replaces. Add your own of those to [Git's config](https://git-scm.com/docs/git-hook) instead, which needs Git 2.54 or newer. An older Git ignores them.

- **Missing hooks.** Run `npm run prepare` at the root of an up-to-date worktree, also after moving the main checkout. Check that `git rev-parse --git-path hooks/pre-commit` and `git rev-parse --git-path hooks/pre-push` point to executable files in `lcb-hooks`.
- **Changing hooks.** Edit the scripts in `tools/git-hooks`. Keep the lines that hand over to the checkout's own script, or an older install can change what newer checkouts run. Never set `core.hooksPath` directly. Older installs follow it and overwrite the hooks there.
- **Testing hooks.** Test a commit and push from each layout in a disposable clone. Keep installation, tool binaries, staged checks, the guide command and repository-wide checks at the root. Keep TypeScript projects at the root and in each app.

## Pushing and merging

- Get explicit approval from the maintainer before merging. Adding a PR to the merge queue counts as merging.
- GitHub requires a PR and a passing `CI` check. Every PR lands through the [merge queue](#merging-through-the-queue), which squashes it.
- Don't update a branch only because it is behind `main`. For a conflict, fetch and merge `origin/main` into it and push without force.
- Fix a failed Git hook and push again. Never skip it with `--no-verify`.
- Claude Code refuses `git branch -D`, force pushes and `--no-verify`, along with the whole command they are in. To delete a branch that isn't merged, give the maintainer the line to run.
- Never weaken a check to get green CI. Show the fault in the test or measurement first. Explain any loss of coverage.
- For changes to pricing, stock, privacy, migrations or deployment, test failure cases and show evidence of recovery where applicable.
- Verify performance gains with the same inputs and setup.

## Merging through the queue

The queue runs every check on the PR combined with `main` and the PRs ahead of it. If they pass, that exact commit lands on `main`.

1. Read the warnings on the PR's own `CI` run. Steps that only warn can't stop the queue.
2. Once `CI` is green, add the PR to the queue with T3's `pull_request_merge` tool, method `squash` and the head SHA you checked. Then leave its branch alone.

   Without that tool, use this command. Nobody has run it here yet.

   ```sh
   gh api graphql -f id="$(gh pr view <number> --json id --jq .id)" -f head=<full head SHA> -f query='
     mutation($id: ID!, $head: GitObjectID!) {
       enqueuePullRequest(input: {pullRequestId: $id, expectedHeadOid: $head}) { mergeQueueEntry { position state } }
     }'
   ```

   `gh pr merge` [fails here](https://github.com/cli/cli/issues/13398) because the repository has auto-merge off.
3. After it lands, wait for the `ci.yml` push run on `main` for that commit, with `gh run watch <run id>` in the background. It takes under a minute when it reuses the queue's result and about 3 minutes otherwise. Use the whole workflow result. When Tree check reuses a result, Audit can still fail. Never count a cancelled or missing run as green. Rerun it. If the run failed, record the SHA, run link, cause, owner and corrective action on the PR. Fix anything this PR broke in a new PR.

If the queue removes the PR, read its `merge_group` run in Actions. A conflict may leave no run.

- **The PR conflicts, or fails only in the queue.** Merge `origin/main` into it and fix it there. Wait for green `CI` and add the PR again.
- **A new `bun audit` advisory.** It stops every PR. Its fix goes through the queue first.
- **A failure unrelated to the PR**, such as a failed download or GitHub API call. Add the PR again unchanged once. If it fails again, report it.

## CI

[CI](../../.github/workflows/ci.yml) runs Checks, Search daemon and four shards of Tests side by side. The `CI` job passes once all of them did, and it is the only check `main` requires. CI skips draft PRs. Each draft run has its own concurrency group and a different check name. A late draft event can neither cancel the ready PR's run nor satisfy its required `CI` check.

If GitHub handles `ready_for_review` on the previous commit, the new head still needs `CI`. Once the PR shows the new head, return it to draft and mark it ready again to run the check.

When selecting checks, CI considers both paths of a rename.

- Changes confined to `apps/web/` run the [web checks](../../README.md#player-frontend) without starting Postgres. Whenever selected, web lint, typecheck, tests and build must all pass.
- Backend checks start Postgres. A separate list of paths selects the Rust daemon checks. Whenever selected, the format check, Clippy and the Rust tests must all pass.
- Changes to the contract source, generator, generated types, `packages/contracts/`, shared configuration or `bun.lock` check both apps. Unknown paths, empty or unavailable diffs, merge queue runs and nightly runs select everything.
- Changes confined to listed prose paths skip both apps and the dependency install. This guide qualifies. So do the `verify-localcardboard` recipes and each skill's `SKILL.md` and `agents/openai.yaml`. Any other skill file runs every check. `docs/api/README.md` triggers backend tests because contract tests read it. The secret scan and guide check still run as warnings on prose changes, and CI records the tested tree.

On pushes to `main`, Tree check can reuse a passing result for the same tree and base commit, from the merge queue's run or the PR's own. In that case the separate Audit job runs instead of the others.

Two more workflows run daily on `main`. Neither can block a merge.

- [Nightly](../../.github/workflows/nightly.yml) runs all of CI, searches every word of a fresh Scryfall card file and runs the tests on PGlite.
- [Proofs](../../.github/workflows/proofs.yml) runs the [verify-invariants](../../.agents/skills/verify-invariants/SKILL.md) proofs at their full bounds.

GitHub emails a failed run to whoever last edited that workflow's `cron` line, if their notification settings allow it. The [Weekly health report](../../.github/weekly_health.py) links failed runs and counts each job's results by name.

### Changing CI

- Ready PRs target under 4 minutes at p90 from workflow creation to the last job's completion. Include queue time and checks selected by the changed files. Measure a CI change by its runs' times.
- Each checking job's execution timeout is 5 minutes on PRs and 10 minutes on `main`, merge queue and nightly runs. Queue time does not count toward this timeout.
- The $15 a month limit is on hold. We chose the 4-CPU runner on Dec 5, 2026, knowing it can cost more than the 2-CPU one. A new limit comes with a week of its real numbers.
- A new check starts as a warning that can't block a merge, and blocks only once proven. The design rules in web lint are an exception. The code already passed them, so they block from the start.
- CodeQL runs from GitHub's default setup, not a workflow here, and can't stop a merge. It skips the tests, as listed in [its config](../../.github/codeql-config.yml). The repository property `github-codeql-config-file` must name that file on `main` (`Local-Cardboard/localcardboard/.github/codeql-config.yml@main`). A plain path would fail CodeQL on every branch that doesn't have the file yet.
- Keep the secret scan at warning level until it has two clean weeks. Install gitleaks with `sudo agent-pkg-install gitleaks`. Explain each false positive in the allowlist in `.gitleaks.toml`.
- Billing rounds each job up to a whole minute, so keep each shard of Tests under 60 seconds. When one passes that, or one test file takes most of it, split the file or add a shard. The number of shards is in `ci.yml` and the [Weekly health report](../../.github/weekly_health.py).
- The shards restore a built `lcb-search`. [Daemon cache](../../.github/workflows/daemon-cache.yml) saves one on `main` whenever the daemon's sources change, because a cache that a PR or the merge queue saves is out of every other PR's reach. The key is in that file and `ci.yml`. Change it in both.
- Put every new checking job in the `needs` of the `CI` job, or its failure can't stop a merge.
- When a test file takes over about 9 seconds in CI, add it to the [slow files](../../apps/api/test/slow-files-first.ts), which start first.
- When `bun audit` fails on `main`, in the merge queue or in the nightly run, run `bun audit fix` in a PR of its own.
- Keep Rust advisories at warning level until the check has two clean weeks. Fix each advisory in its own PR. Update both pins for `cargo-audit` in `ci.yml` together.
- Run `actionlint` from the repository root to check workflows locally. If a workflow adds a Blacksmith runner, confirm its exact label before adding it to [actionlint's list](../../.github/actionlint.yaml).
- To test draft handling, push to a draft and immediately mark it ready. In Actions, compare the head and job names on `synchronize` and `ready_for_review`. A skipped draft must leave the ready run alone and never post a check named `CI`. Require a real `CI` pass on the latest head before merging.
- When you add or rename a job in a daily workflow, change `CHECKS` in the Weekly health report too.
- When changing the [Weekly health report](../../.github/weekly_health.py), run the offline fixtures from the repository root with `python3 -B -m unittest discover -s .github -p test_weekly_health.py`.
