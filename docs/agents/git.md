# Git and CI

## Commit subjects and PR titles

Every commit subject and PR title must use Conventional Commits with a scope in the form `type(scope): description`. Choose a scope that names the area changed, such as `api`, `web`, `agents` or `repo`. Unscoped prefixes like `docs:` and `fix:` are invalid.

- `docs(agents): require scopes in commit subjects and PR titles`
- `fix(api): preserve slashes in card names`

The [PR title check](../../.github/workflows/pr-title.yml) warns on opens, edits, pushes, reopens and transitions to ready for review. Use a lowercase type and a scope made of lowercase letters or digits, with optional hyphens between words. Breaking changes can use `feat(api)!: description`.

GitHub defaults the squash commit subject to the PR title. Keep that title when merging. Check individual commit subjects yourself.

Use the [`pr` skill](../../.agents/skills/pr/SKILL.md) when writing PR descriptions.

## Worktree setup and shared hooks

T3 runs **Install Dependencies** when it creates a worktree. A successful run covers dependencies, [Git hooks](../../tools/install-git-hooks.ts) via the root `prepare` script and route types for both apps. Use the [manual install](../../README.md) only if dependencies are missing or out of date.

Routes can change after setup. [`pre-commit`](../../tools/git-hooks/pre-commit) regenerates types before checking staged files. [`pre-push`](../../apps/api/src/tools/pre-push.ts) does the same before checking the root and both apps on pushes that change any file but Markdown. The website's [`DESIGN.md`](../../apps/web/DESIGN.md) counts as code, as lint reads its design tokens.

Linked worktrees share one hooks folder, `lcb-hooks` in the main checkout's `.git`. Each hook there runs the calling checkout's own `tools/git-hooks` script. A checkout from before those scripts existed runs the installed copy, which recognizes the API in both `apps/api` and the repository root. Installing at an older commit writes to `.git/hooks`, which Git no longer runs. Hooks of your own stop too, there or in a global `core.hooksPath`. The install names them. Copy them into `lcb-hooks`, except `pre-commit` and `pre-push`, which every install replaces. Add your own of those to [Git's config](https://git-scm.com/docs/git-hook) instead, which needs Git 2.54 or newer. An older Git ignores them.

- **Missing hooks.** Run `npm run prepare` at the root of an up-to-date worktree, also after moving the main checkout. Check that `git rev-parse --git-path hooks/pre-commit` and `git rev-parse --git-path hooks/pre-push` point to executable files in `lcb-hooks`.
- **Changing hooks.** Edit the scripts in `tools/git-hooks`. Keep the lines that hand over to the checkout's own script, or an older install can change what newer checkouts run. Never set `core.hooksPath` directly. Older installs follow it and overwrite the hooks there.
- **Testing hooks.** Test a commit and push from each layout in a disposable clone. Keep installation, tool binaries, staged checks, the guide command and repository-wide checks at the root. Keep TypeScript projects at the root and in each app.

## Pushing and merging

- Get explicit approval from the maintainer before merging.
- GitHub requires a PR, a passing `CI` check and a squash merge. There is no merge queue.
- The `protect-main` ruleset requires the PR branch to be up to date with `main` before merging. If the branch falls behind, fetch and merge `origin/main` into it, push without force and wait for `CI` to pass again.
- Fix a failed Git hook and push again. Never skip it with `--no-verify`.
- Never weaken a check to get green CI. Show the fault in the test or measurement first. Explain any loss of coverage.
- For changes to pricing, stock, privacy, migrations or deployment, test failure cases and show evidence of recovery where applicable.
- Verify performance gains with the same inputs and setup.

## Recheck main before merging

GitHub checks that the PR branch is current and refuses the merge if `main` has moved. The latest push to `main` has its own workflow, which can still fail. Once the PR's `CI` is green, the agent merging it reads the latest `ci.yml` push run on `main` once. Use the whole workflow result. When Tree check reuses a PR result, Audit can still fail.

- **It passed.** Merge. Don't compare SHAs or read the run again. If `main` moved in the meantime, GitHub refuses the merge. Then update the PR, wait for green PR CI and read the new run.
- **It is still running.** Wait for it. It usually finishes within a minute.
- **It was cancelled, is missing or can't be read.** Retry or verify it in Actions. Never count an unknown result as green.
- **It failed.** Inspect the failed job. Record the SHA, run link, cause, owner, and corrective action on the PR. Fix any failure this PR introduces or worsens. An unrelated existing advisory can be fixed in a separate PR without holding up a green PR.

## CI

The [CI job](../../.github/workflows/ci.yml) skips draft PRs. Each draft run has its own concurrency group and a different check name. A late draft event can neither cancel the ready PR's run nor satisfy its required `CI` check.

If GitHub handles `ready_for_review` on the previous commit, the new head still needs `CI`. Once the PR shows the new head, return it to draft and mark it ready again to run the check.

When selecting checks, CI considers both paths of a rename.

- Changes confined to `apps/web/` run the [web checks](../../README.md#player-frontend) without starting Postgres. Whenever selected, web lint, typecheck, tests and build must all pass.
- Backend checks start Postgres. A separate list of paths selects the Rust daemon checks, which currently warn on failure.
- Changes to the contract source, generator, generated types, `packages/contracts/`, shared configuration or `bun.lock` check both apps. Unknown paths, empty or unavailable diffs and nightly runs select everything.
- Changes confined to listed prose paths skip both apps and the dependency install. This guide qualifies. So do the `verify-localcardboard` recipes and each skill's `SKILL.md` and `agents/openai.yaml`. Any other skill file runs every check. `docs/api/README.md` triggers backend tests because contract tests read it. The secret scan and guide check still run as warnings on prose changes, and CI records the tested tree.

On pushes to `main`, Tree check can reuse passing PR results for the same tree and base commit. In that case the separate Audit job runs instead of `CI`.

Two more workflows run daily on `main`. Neither can block a merge.

- [Nightly](../../.github/workflows/nightly.yml) runs the whole CI job, searches every word of a fresh Scryfall card file and runs the tests on PGlite.
- [Proofs](../../.github/workflows/proofs.yml) runs the [verify-invariants](../../.agents/skills/verify-invariants/SKILL.md) proofs at their full bounds.

GitHub emails a failed run to whoever last edited that workflow's `cron` line, if their notification settings allow it. The [Weekly health report](../../.github/weekly_health.py) links failed runs and counts each job's results by name.

### Changing CI

- Ready PRs target under 4 minutes at p90 from workflow creation to the last job's completion. Include queue time and checks selected by the changed files. Measure a CI change by its runs' times.
- The `CI` job's execution timeout is 5 minutes on PRs and 10 minutes on `main` and nightly runs. Queue time does not count toward this timeout.
- The $15 a month limit is on hold. We chose the 4-CPU runner on Dec 5, 2026, knowing it can cost more than the 2-CPU one. A new limit comes with a week of its real numbers.
- A new check starts as a warning that can't block a merge, and blocks only once proven. The design rules in web lint are an exception. The code already passed them, so they block from the start.
- Keep the secret scan at warning level until it has two clean weeks. Install gitleaks with `sudo agent-pkg-install gitleaks`. Explain each false positive in the allowlist in `.gitleaks.toml`.
- Keep lint, typecheck, tests and the build in one job. With billing rounded up to whole minutes per job, splitting them costs more than the estimated 30 seconds it saves.
- When `bun audit` fails on `main` or in the nightly run, run `bun audit fix` in a PR of its own.
- Keep Rust advisories at warning level until the check has two clean weeks. Fix each advisory in its own PR. Update both pins for `cargo-audit` in `ci.yml` together.
- Run `actionlint` from the repository root to check workflows locally. If a workflow adds a Blacksmith runner, confirm its exact label before adding it to [actionlint's list](../../.github/actionlint.yaml).
- To test draft handling, push to a draft and immediately mark it ready. In Actions, compare the head and job names on `synchronize` and `ready_for_review`. A skipped draft must leave the ready run alone and never post a check named `CI`. Require a real `CI` pass on the latest head before merging.
- When you add or rename a job in a daily workflow, change `CHECKS` in the Weekly health report too.
- When changing the [Weekly health report](../../.github/weekly_health.py), run the offline fixtures from the repository root with `python3 -B -m unittest discover -s .github -p test_weekly_health.py`.
