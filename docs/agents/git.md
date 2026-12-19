# Git and CI

## Pushing and reviewing

- Merge through a PR whose current head includes current `main` and has green CI. For an already-pushed branch, merge `origin/main` into it so the update pushes without force. There is no merge queue.
- Fix a failed Git hook and push again. Never skip it with `--no-verify`.
- Never weaken a check to get green CI. Show the fault in the test or measurement first. Explain any loss of coverage and get independent review.

Until Ronny revisits review requirements, ordinary player-facing changes need one independent review from another model family. Pricing, stock, privacy, migrations and deployment need two independent reviews, failure cases and recovery evidence where applicable. Count only completed reviews of the change. Have a different model verify performance gains with the same inputs and setup.

## Recheck main before merging

PR CI shows a snapshot of `main` when the job starts. The agent merging the PR must recheck live `main` immediately before merging.

1. Read the current `main` SHA on GitHub. Check the latest `ci.yml` push run on `main` for that exact SHA. Use the whole workflow result. When Tree check reuses a PR result, Audit can still fail.
2. If the run is pending, wait and recheck. If the result is unavailable, retry or verify it in Actions. Never count an unknown result or an older pass as green.
3. If `main` failed, inspect the failed job. Record the SHA, run link, cause, owner, and corrective action on the PR. Fix any failure this PR introduces or worsens. An unrelated existing advisory can be fixed in a separate PR without holding up a green PR.
4. Confirm `main` still points to that SHA. If it moved, update the PR, wait for green PR CI, and repeat the check.

## Greptile reviews

A ready PR that changes product code may get one Greptile review at Plus (3 credits). Automatic reviews stay off.

From Dec 1, 2026 to the grant's expiry on Dec 30:

- **Routine cap.** In Chicago time, allow 75 credits (25 requests) in each seven-day window starting Dec 1, 8, 15 and 22, and 18 credits for Dec 29–30. Unused capacity expires with its window. When requests compete, put migrations and changes that could corrupt stock, imports or search results first.
- **Urgent reserve.** Keep 60 credits for fixes to an active outage, a security issue, or data loss or corruption, for use once the routine cap is reached.
- **Before asking.** One coordinator keeps one shared ledger, so agents asking at once can't overrun the cap. Count pending requests. Confirm the balance and that the tier will be Plus, then comment `@greptileai review this at plus` once.
- **Fallback.** With no capacity, no confirmed balance, or no review 15 minutes after asking, use an independent reviewer and record why on the PR. Send at most one request per PR. On an explicit credit refusal, every agent pauses requests until the balance is confirmed.

## CI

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

Open a [Weekly health](https://github.com/Local-Cardboard/localcardboard-api/actions/workflows/weekly-health.yml) run summary in GitHub Actions. Choose **Run workflow** on `main` for a fresh report.

Missing evidence never counts as a pass. Partial counts cover only observed runs and complete job lookups. A passing rerun can hide an earlier failure. Reruns and repeated failures alone don’t prove flakiness. Compare individual test results under the same conditions.

Run the offline fixtures from the repository root with `python3 -B -m unittest discover -s .github -p test_weekly_health.py`.

### Monthly review

Investigate gaps and repeated failures. Check **What still needs review** against player journeys, including escaped defects and contract changes. Prioritize by player impact. Record the evidence, affected action and how to verify each fix.
