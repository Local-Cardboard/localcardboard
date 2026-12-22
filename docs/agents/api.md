# Working on the API

`apps/api` holds the player API, Postgres schema, imports and Rust search daemon. See the [commands](../../README.md#backend) and the [architecture and privacy rules](../architecture.md).

- **Schemas and replies.** Change schemas in `apps/api`, [regenerate the types](../api/README.md#use-the-contract) and check both apps. Check callers through [rollout and rollback](local-dev.md#check-a-changed-contract).
- **Imports.** Verify the import and its [publication](database.md#refresh-search-after-an-import) separately. Publication can fail after commit.
- **Search results.** Compare Postgres and the daemon on [identical searches](search-words.md#check-both-search-paths), then [prove which answered each request](../../.agents/skills/verify-localcardboard/SKILL.md#prove-the-search-path).
- **Publication, snapshots, daemon reads or fallback.** Run [verify-search-fallback](../../.agents/skills/verify-search-fallback/SKILL.md). Changes to its [covered files](../../.agents/skills/verify-search-fallback/code-facts.tsv) need it too.
- **The shared dev API and its services.** Follow [local development](local-dev.md).
- **Load, server limits and restores.** Follow [server](server.md).
