# Linear

Follow the [shared Linear guide](https://github.com/Local-Cardboard/engineering/blob/main/LINEAR.md). It holds every rule for filing, sorting and working on an issue. This page describes only how this repository's automation files an alert.

## The CI failure alert

[The alert workflow](../../.github/workflows/ci-failure-alert.yml) runs [the alert script](../../.github/ci-failure-alert.ts). Two workflows call it:

- [CI](../../.github/workflows/ci.yml), when its `CI` or `Audit` job fails on a push to `main`.
- [Nightly](../../.github/workflows/nightly.yml), when any of its `CI / CI`, `Every word` and `PGlite` jobs fails. It calls the alert once for each of the three jobs. The script files nothing for a job that GitHub reports as passed. If the script cannot read the run's job list, it treats the job it was given as failed and files.

A job that runs past its timeout files an issue too. A run that a newer run cancelled files nothing.

## One issue for each failure

The issue's title names the workflow and the job. It adds the failing step and the first failing Vitest test when GitHub's records name them. A timeout names no test. The script searches `LCB` for that exact title before it files, and reads at most 50 matches.

- When an open issue has the title, the run files nothing and adds no comment.
- When only closed issues have the title, the run files a new issue and relates it to the newest closed one.
- Otherwise the run files a new issue.

The script writes the description in the shape of Linear's `Agent finding` template, with `Filed by: GitHub Actions`.

## The dev sync alert

[The dev sync alert](../../.github/workflows/dev-sync-alert.yml) runs [its script](../../.github/dev-sync-alert.ts), which files through the same step as the CI alert, `fileOnce`, with the same labels. The dev machine starts it once the [dev API updater](local-dev.md#keep-the-dev-api-in-sync-with-web) has failed for an hour, and again each day the failures last. Its title never changes, so while that issue is open a repeat or a new streak files nothing. Anyone who can start a workflow in this repository can file that one issue with their own text. The script refuses a run from any ref but `main`. With `REASON`, `SINCE`, `API` and `SERVED` set, `node .github/dev-sync-alert.ts --dry-run` prints each request and sends nothing.

## The hard-coded IDs

The script sends Linear IDs, not names. An ID outlives a rename. If the team, status or label is deleted, Linear refuses the issue and the alert job fails. The constants are in [the alert script](../../.github/ci-failure-alert.ts):

| Constant | Points to |
| --- | --- |
| `TEAM` | The team `LCB` |
| `TRIAGE` | The status `Triage` |
| `LABELS` | `Bug` in `Type`, `tooling` in `Area` and `backend` in `Visibility` |

To recheck them, read the team with Linear's `get_team`, `list_issue_statuses` and `list_issue_labels` tools. Compare each returned `id` with its constant. All five matched on Dec 16, 2026.

## The secret

The key is the secret `LINEAR_API_KEY` in the GitHub environment `ci-alerts`. Only the `File it in Linear` jobs of the two alert workflows read it. With `FAILURE` set, `node .github/ci-failure-alert.ts file --dry-run` prints each request and sends nothing.
