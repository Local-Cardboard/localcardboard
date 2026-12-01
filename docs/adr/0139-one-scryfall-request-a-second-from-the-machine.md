# Share one Scryfall request allowance per machine

Scryfall sees one public address for this machine’s imports, tools and agent sessions. Local Cardboard limits their combined traffic to one request per second and shares a rate-limit pause across processes, so individually well-behaved clients cannot collectively exhaust the allowance. The transport accounts for each network request, including requests a generic client might resend.

## Consequences

A 429 from Scryfall pauses every process for the same wait. A second 429 in one job stops its remaining requests, including a later stage that would otherwise use the same client. The [data-source guide](../agents/data-sources.md#scryfall-and-mtgjson) gives the retry limits.
