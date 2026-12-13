# Git and CI

## Pushing and reviewing

- Merge through a PR whose current head includes current `main` and has green CI (decision 152). For an already-pushed branch, merge `origin/main` into it so the update pushes without force. There is no merge queue.
- Fix a failed Git hook and push again. Never skip it with `--no-verify`.

## Greptile reviews

A ready PR that changes product code may get one Greptile review at Plus (3 credits). Automatic reviews stay off.

From Dec 1, 2026 to the grant's expiry on Dec 30:

- **Routine cap.** In Chicago time, allow 75 credits (25 requests) in each seven-day window starting Dec 1, 8, 15 and 22, and 18 credits for Dec 29–30. Unused capacity expires with its window. When requests compete, put migrations and changes that could corrupt stock, imports or search results first.
- **Urgent reserve.** Keep 60 credits for fixes to an active outage, a security issue, or data loss or corruption, for use once the routine cap is reached.
- **Before asking.** One coordinator keeps one shared ledger, so agents asking at once can't overrun the cap. Count pending requests. Confirm the balance and that the tier will be Plus, then comment `@greptileai review this at plus` once.
- **Fallback.** With no capacity, no confirmed balance, or no review 15 minutes after asking, use an independent reviewer and record why on the PR. Send at most one request per PR. On an explicit credit refusal, every agent pauses requests until the balance is confirmed.

## CI

- A ready PR's CI answers in under 4 minutes at p90, with a hard stop at 5 (decision 152). Measure a CI change by its runs' times.
- Decision 152's $15 a month limit is on hold. Ronny chose the 4-CPU runner on Dec 5, 2026, knowing it can bill more than the 2-CPU one. A new limit comes with a week of its real numbers.
- A new check starts as a warning that can't block a merge, and blocks only once proven.
- Keep the secret scan at warning level until it has two clean weeks. Install gitleaks with `sudo agent-pkg-install gitleaks`. Explain each false positive in the allowlist in `.gitleaks.toml`.
- Keep lint, typecheck, tests and the build in one job. Each job bills a whole minute, so splitting them costs more than the 30 s it saves.
- When `bun audit` fails on `main` or in the nightly run, run `bun audit fix` in a PR of its own.
- Keep Rust advisories at warning level until the check has two clean weeks. Fix each advisory in its own PR. Update both pins for `cargo-audit` in `ci.yml` together.
- When choosing checks for a renamed file, consider both its old and new paths.
- Run `actionlint` from the repository root to check workflows locally. If a workflow adds a Blacksmith runner, confirm its exact label before adding it to [actionlint's list](../../.github/actionlint.yaml).
