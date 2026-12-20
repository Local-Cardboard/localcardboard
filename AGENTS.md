# Local Cardboard monorepo

Local Cardboard helps Magic players find cards at local shops, starting in Tulsa.

- `apps/api` holds the player API, Postgres schema, imports and Rust search daemon. See [backend commands](README.md#backend) and [verification](#verification).
- `apps/web` holds the player website. Use the [frontend commands and checks](README.md#player-frontend).
- `packages/contracts` re-exports [shared API types](docs/api/README.md#use-the-contract). Change schemas in `apps/api` and check both apps.

Use plain language and the [glossary](GLOSSARY.md). Challenge assumptions and justify recommendations with evidence. Give Ronny short choices for trade-offs.

Follow [Git and CI](docs/agents/git.md). Report side findings to Ronny. Get his explicit approval to delegate, spawn subagents, write to Linear or merge.

## Worktrees and handoffs

After a T3 handoff or provider switch, read your own thread with `t3_thread_read` before editing. After compaction alone, look up only missing context. Share files in the worktree or `~/.t3/userdata/attachments`, never `$TMPDIR` or `/tmp`.

Check the branch and local changes before editing. Preserve others' edits and commit only yours. Record lasting decisions in the repo, never in agent memory.

Run `bun install --frozen-lockfile` per checkout. Don't edit installed dependencies in place. They can be hard-linked across worktrees. Use `sudo agent-pkg-install <name>` for system packages and `-a universal --copy` with `npx skills add`.

## Open only what applies

- [Architecture and privacy](docs/architecture.md), [shared services](docs/agents/local-dev.md), [load and recovery](docs/agents/server.md).
- Before tests, check [worker cleanup](docs/agents/testing.md#running-tests). A nonempty `DATABASE_URL` overrides `TEST_DATABASE=pglite`. Clear it per run unless it names a dedicated throwaway Postgres base. Vitest keeps that base and runs tests in worker databases it can drop. Keep tests off verification copies.
- Check [source rules](docs/agents/data-sources.md) before stock changes, image use or external data requests. Import `--check` and `side-by-side` can send requests. Never contact Moxfield or TCGplayer, handle deck links or scrape storefronts.
- Verify [imports and publication](docs/agents/database.md) separately. Publication can fail after commit.
- Compare Postgres and daemon results on [identical searches](docs/agents/search-words.md#check-both-search-paths). [Prove which answered each request](.agents/skills/verify-localcardboard/SKILL.md#prove-the-search-path). Settings alone can't establish daemon use. Tie daemon activity to a fresh, successful lookup.
- Run [verify-search-fallback](.agents/skills/verify-search-fallback/SKILL.md) for changes to [covered files](.agents/skills/verify-search-fallback/code-facts.tsv), publication, snapshots, daemon reads or fallback.
- Check [player API](docs/api/README.md) callers through [rollout and rollback](docs/agents/local-dev.md#check-a-changed-contract). Regenerate types after schema edits.
- For docs, verify link destinations and run `npm run check:guides`. CI only warns.

## Verification

Follow the [player journey](docs/agents/journeys.md). Check replies against stored records. Verify the next action using the original reply, even after data changes or disappears.

For read-only investigations, explain the checks and expected results. When authorized, run affected tests, then verify behavior, data or migration changes with [verify-localcardboard](.agents/skills/verify-localcardboard/SKILL.md) on your own disposable copy.

Report evidence, failures and blocked player actions. Mark skipped or uncertain checks unverified and say why.
