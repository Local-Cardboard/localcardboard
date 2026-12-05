# Git and CI

## Pushing and reviewing

Merge through a PR whose current head includes current `main` and has green CI (decision 152). For an already-pushed branch, merge `origin/main` into it, so the update pushes without force. There is no merge queue.

- Fix a failed Git hook and push again. Never skip it with `--no-verify`. The hook reads the working tree, so commit the files it names first.
- A PR that changes code talking to Scryfall or MTGJSON raises `package.json`'s version (decision 36), unless its body or a commit message says `no version bump: nothing Scryfall or MTGJSON can see changed`, or `no version bump: tools only` when only agent tools changed. An edited PR body counts from the next push. A commit message counts at once.
- For side findings, issue status and the PR body line, use the [Linear guide](linear.md).

## Greptile reviews

A ready PR that changes product code may get one Greptile review at Plus (3 credits). Automatic reviews stay off.

From Dec 1, 2026 to the grant's expiry on Dec 30:

- **Routine cap.** In Chicago time, allow 75 credits (25 requests) in each seven-day window starting Dec 1, 8, 15 and 22, and 18 credits for Dec 29–30. Unused capacity expires with its window. When requests compete, put migrations and changes that could corrupt stock, imports or search results first.
- **Urgent reserve.** Keep 60 credits for fixes to an active outage, a security issue, or data loss or corruption, for use once the routine cap is reached.
- **Before asking.** One coordinator keeps one shared ledger, so agents asking at once can't overrun the cap. Count pending requests. Confirm the balance and that the tier will be Plus, then comment `@greptileai review this at plus` once.
- **Fallback.** With no capacity, no confirmed balance, or no review 15 minutes after asking, use an independent reviewer and record why on the PR. Send at most one request per PR. On an explicit credit refusal, every agent pauses requests until the balance is confirmed.

## CI

- CI runs on every push to a ready PR, never on a draft, so work in progress costs no CI minutes.
- On a push to `main`, Tree check looks for a green CI run on the merged PR's head with the same files, tested against the `main` it landed on. On a hit the full CI is skipped and only `bun audit` runs. On a miss, or when the lookup fails, the full CI runs. A PR merged with current `main` in its head, as the rule above asks, gives a hit.
- The bar (decision 152): a ready PR's CI answers in under 4 minutes at p90, with a hard stop at 5. Measure a CI change against it with `npm run ci:usage`, which also reports the bill.
- Decision 152's $15 a month limit is on hold. Ronny chose the 4-CPU runner on Dec 5, 2026, knowing it can bill more than the 2-CPU one. A new limit comes with a week of its real numbers.
- `CI` is the only check `main` requires. Keep the job's name and keep it reporting on every ready PR. A path filter or a rename leaves a PR waiting forever. The ruleset doesn't require an up-to-date head, so the reviewer checks the merge rule above.
- A new check starts as a warning that can't block a merge, and blocks only once proven.
- Lint, typecheck, tests and the build stay in one job. Each job bills a whole minute, so splitting them costs more than the 30 s it saves.
- A CI failure on `main` or in the nightly run goes to a Linear issue in LCB's Triage, never a GitHub issue. The failure alert files it.
- `bun audit` runs on a PR only when it changes `bun.lock`, `bunfig.toml` or `ci.yml`, and on every push to `main` and every nightly run. When it fails there, a new advisory was published. Run `bun audit fix` in a PR of its own.
- The nightly run can only be rerun from GitHub's Actions tab, which needs Ronny, because the GitHub App's Actions access is read-only.
- When choosing checks for a renamed file, consider both its old and new paths.
- The Motion score runs only when asked. Add the `motion-score` label to a PR that changes `src/app` or `src/components` outside `src/components/ui`, and it comments the score once. To score again after a push, remove the label and add it again.
