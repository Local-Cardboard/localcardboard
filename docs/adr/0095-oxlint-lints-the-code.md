# Use Oxlint with the project’s type-aware rules

ESLint’s full run was slow enough that developers cached results, which could hide an error after a different file changed. Oxlint can check the whole repository in roughly the time a warm ESLint cache took, including the project’s type-aware rules. The migration compared both tools on deliberate mistakes to preserve rule coverage.

## Considered Options

Keeping the old ESLint configuration and its local cache would retain the possibility of stale results. Using a complete ESLint plugin under Oxlint added dependencies and startup cost for rules the project could cover more narrowly.
