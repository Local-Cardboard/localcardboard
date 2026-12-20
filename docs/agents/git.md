# Git and CI

Use Conventional Commits for commit subjects and PR titles. Use the [`pr` skill](../../.agents/skills/pr/SKILL.md) when writing PR descriptions.

## Shared hooks across worktrees

Linked worktrees share both hooks. A frozen install in a checkout older than [the shared hook config](../../tools/simple-git-hooks.mjs) overwrites them and can let an unchecked push through from `apps/api`.

1. Update older worktrees before installing. If one must stay old, use `SKIP_INSTALL_SIMPLE_GIT_HOOKS=1 bun install --frozen-lockfile` there or give it a separate clone. This setting only skips installation. The hooks still run.
2. Run `bun install --frozen-lockfile` in an updated worktree. Repeat after any old install that replaced the hooks. Check that both `git rev-parse --git-path hooks/pre-commit` and `git rev-parse --git-path hooks/pre-push` point to executable files that recognize both layouts.
3. Keep hook installation, tool binaries, staged checks, the guide command and repository-wide checks at the root. Keep TypeScript projects at the root and in each app. For hook changes, try a commit and push from each layout in a disposable clone.

## Pushing and merging

- Merge through a PR whose current head includes current `main` and has green CI. For an already-pushed branch, merge `origin/main` into it so the update pushes without force. There is no merge queue.
- Fix a failed Git hook and push again. Never skip it with `--no-verify`.
- Never weaken a check to get green CI. Show the fault in the test or measurement first. Explain any loss of coverage.
- For changes to pricing, stock, privacy, migrations or deployment, test failure cases and show evidence of recovery where applicable.
- Verify performance gains with the same inputs and setup.

## Recheck main before merging

PR CI shows a snapshot of `main` when the job starts. The agent merging the PR must recheck live `main` immediately before merging.

1. Read the current `main` SHA on GitHub. Check the latest `ci.yml` push run on `main` for that exact SHA. Use the whole workflow result. When Tree check reuses a PR result, Audit can still fail.
2. If the run is pending, wait and recheck. If the result is unavailable, retry or verify it in Actions. Never count an unknown result or an older pass as green.
3. If `main` failed, inspect the failed job. Record the SHA, run link, cause, owner, and corrective action on the PR. Fix any failure this PR introduces or worsens. An unrelated existing advisory can be fixed in a separate PR without holding up a green PR.
4. Confirm `main` still points to that SHA. If it moved, update the PR, wait for green PR CI, and repeat the check.

## CI

The [CI job](../../.github/workflows/ci.yml) selects checks from both names of each changed file. Changes under `apps/web/` alone run the [web commands](../../README.md#player-frontend) without starting Postgres. Backend changes keep the existing Rust path checks. Changes to the contract source, generator, generated types, contracts workspace, shared configuration or lockfile check both apps. Unknown paths, missing diffs and nightly runs select everything. Known prose alone skips both apps. The secret scan, guide check, tested-tree receipt and main audits still apply.

When selected, Web lint, Web typecheck, Web test and Web build must all pass for the required `CI` job to pass. Local Git hooks still check staged files and run repository-wide checks on code pushes.

- Ready PRs target under 4 minutes at p90 from workflow creation to the last job's completion. Include queue time and checks selected by the changed files. Measure a CI change by its runs' times.
- The `CI` job's execution timeout is 5 minutes on PRs and 10 minutes on `main` and nightly runs. Queue time does not count toward this timeout.
- The $15 a month limit is on hold. Ronny chose the 4-CPU runner on Dec 5, 2026, knowing it can bill more than the 2-CPU one. A new limit comes with a week of its real numbers.
- A new check starts as a warning that can't block a merge, and blocks only once proven.
- Keep the secret scan at warning level until it has two clean weeks. Install gitleaks with `sudo agent-pkg-install gitleaks`. Explain each false positive in the allowlist in `.gitleaks.toml`.
- Keep lint, typecheck, tests and the build in one job. Each job bills a whole minute, so splitting them costs more than the 30 s it saves.
- When `bun audit` fails on `main` or in the nightly run, run `bun audit fix` in a PR of its own.
- Keep Rust advisories at warning level until the check has two clean weeks. Fix each advisory in its own PR. Update both pins for `cargo-audit` in `ci.yml` together.
- When choosing checks for a renamed file, consider both its old and new paths.
- Run `actionlint` from the repository root to check workflows locally. If a workflow adds a Blacksmith runner, confirm its exact label before adding it to [actionlint's list](../../.github/actionlint.yaml).

## Weekly health

Open a [Weekly health](https://github.com/Local-Cardboard/localcardboard/actions/workflows/weekly-health.yml) run summary in GitHub Actions. Choose **Run workflow** on `main` for a fresh report.

The report lists earlier warning-only web checks separately when present. Missing evidence never counts as a pass. Partial counts cover only observed runs and complete job lookups. A passing rerun can hide an earlier failure. Reruns and repeated failures alone don’t prove flakiness. Compare individual test results under the same conditions.

Run the offline fixtures from the repository root with `python3 -B -m unittest discover -s .github -p test_weekly_health.py`.

### Monthly review

Investigate gaps and repeated failures. Check **What still needs review** against player journeys, including escaped defects and contract changes. Prioritize by player impact. Record the evidence, affected action and how to verify each fix.
