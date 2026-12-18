# Review weekly API health

In GitHub Actions, open a [Weekly health](../../.github/workflows/weekly-health.yml) run and read its summary. **Run workflow** on `main` requests a fresh report. The report opens no issues.

Check coverage first. Missing data gives no verdict. A partial run list covers only observed runs. Job counts omit incomplete lookups. The [report code](../../.github/weekly_health.py) defines the limits and selected checks.

- The window covers CI and Nightly runs created in the previous seven full UTC days. Runs show the latest result. Selected jobs and steps count all observed attempts, including later reruns.
- Check linked runs. Skips can be intentional and warning steps can pass with findings. A repeated failure or a rerun alone cannot establish flakiness.

## Check locally

Run the offline fixture tests from the repository root.

```sh
python3 -B -m unittest discover -s .github -p test_weekly_health.py
```

## Review monthly

1. Compare API and web summaries for the same windows. Record both revisions and links. Keep the counts separate.
2. Investigate repeated failures and gaps. Check escaped defects, contract changes and the report's **What still needs review** items against player journeys.
3. Prioritize findings by player impact. Give the coordinator the evidence, owner, affected action, impact and a check that proves each fix.
