# Bound the time and cost of pre-merge CI

**Time limit in force.** A ready PR must get an answer in under four minutes at p90, with a five-minute hard stop. The [required CI check](../../.github/workflows/ci.yml) reports on every ready PR so file filters cannot leave it waiting.

**Spending limit on hold.** The original $15 monthly Blacksmith limit is suspended under the [CI policy](../agents/git.md#ci). Ronny chose the 4-CPU runner on Dec 5, 2026. The next limit depends on a week of actual costs.

An earlier setup spent about $48 in one month. Checks left until after merge could miss faults on a ready PR.

## Considered Options

The earlier zero-budget, single-job policy controlled spending by restricting which checks could run. Explicit time and spend limits allow additional checks where they can catch failures before merge.
