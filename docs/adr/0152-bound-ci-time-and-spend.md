# Bound the time and cost of pre-merge CI

An earlier setup spent about $48 in one month, while checks left until after merge could miss faults on a ready PR. The [CI policy](../agents/git.md#ci) budgets $15 a month for Blacksmith and targets an answer across push-triggered checks within four minutes at p90, with a five-minute hard stop. One required CI check must report on every ready PR so filtered checks cannot block a merge indefinitely.

## Considered Options

The earlier zero-budget, single-job policy controlled spending by restricting which checks could run. Explicit time and spend limits allow additional checks where they can catch failures before merge.
