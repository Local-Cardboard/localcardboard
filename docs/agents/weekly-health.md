# Review weekly API health

The [workflow](../../.github/workflows/weekly-health.yml) runs Mondays at 06:41 UTC.
In Actions, choose **Weekly health**, open a run and read its summary.
For a fresh report, choose **Run workflow** on `main`.
The report sends no messages and opens no issues.

The window covers CI and Nightly runs created in the previous seven full UTC days.
Runs show the latest result. Selected jobs and steps include all returned attempts,
even later reruns. A skipped job can reflect an intentional CI rule.
A failed step can repeat across attempts. Neither a repeat nor a rerun proves flakiness.

Check coverage first. Missing data gives no verdict. Partial counts cover only the records read.
Each workflow lists up to 1,000 runs. Job lookups stop after 500 calls or eight minutes.
The report omits incomplete job lists, including runs with over 100 jobs.
Check linked runs before drawing conclusions from warnings or skips.

## Run locally

Use Python 3 from the repository root. The fixture tests need no network.
For a live report, use a clean checkout with full history and an authenticated GitHub CLI.

```sh
python3 -B -m unittest discover -s .github -p test_weekly_health.py
python3 -B .github/weekly_health.py
```

## Review monthly

1. Compare weekly API summaries with the independent web summaries for the same windows. Record both revisions and links. Keep the counts separate.
2. Investigate repeated failures and gaps. Check escaped defects, contract changes and the other unmeasured topics against player journeys.
3. For each material finding, record an owner, the affected player action, the impact and a check that proves the fix. Prioritize by player impact. Give the coordinator the evidence for follow-up.
