# Linear

Follow the [shared Linear guide](https://github.com/Local-Cardboard/engineering/blob/main/LINEAR.md). It holds every rule for filing, sorting and working on an issue. This page describes only how this repository's automation files an alert.

## The dev sync alert

[The dev sync alert](../../.github/workflows/dev-sync-alert.yml) runs [its script](../../.github/dev-sync-alert.ts). The dev machine starts it once the [dev API updater](local-dev.md#keep-the-dev-api-in-sync-with-web) has failed for an hour, and again each day the failures last. Its title never changes, so while that issue is open a repeat or a new streak files nothing. Anyone who can start a workflow in this repository can file that one issue with their own text. The script refuses a run from any ref but `main`. With `REASON`, `SINCE`, `API` and `SERVED` set, `node .github/dev-sync-alert.ts --dry-run` prints each request and sends nothing.

The script checks up to 50 issues in LCB with the exact title, including archived issues. If only closed issues match, it links the new issue to the newest closed one.

## The hard-coded IDs

The script sends Linear IDs, not names. An ID outlives a rename. If the team, status or label is deleted, Linear refuses the issue and the alert job fails. The constants are in [the alert script](../../.github/dev-sync-alert.ts):

| Constant | Points to |
| --- | --- |
| `TEAM` | The team `LCB` |
| `TRIAGE` | The status `Triage` |
| `LABELS` | `Bug` in `Type`, `tooling` in `Area` and `backend` in `Visibility` |

To recheck them, read the team with Linear's `get_team`, `list_issue_statuses` and `list_issue_labels` tools. Compare each returned `id` with its constant. All five matched on Dec 16, 2026.

## The secret

The key is the secret `LINEAR_API_KEY` in the GitHub environment `ci-alerts`. Only the dev sync workflow reads it.
