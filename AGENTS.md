# Local Cardboard monorepo

Local Cardboard helps Magic players find cards at local shops.

- `apps/api` holds the player API, Postgres schema, imports and Rust search daemon. See [backend commands](README.md#backend) and [verification](#verification).
- `apps/web` holds the player website. Use the [frontend commands and checks](README.md#player-frontend).
- `packages/contracts` re-exports [shared API types](docs/api/README.md#use-the-contract). Change schemas in `apps/api` and check both apps.

Challenge assumptions and justify recommendations with empirical evidence. Give short choices for trade-offs.

Use the shared [glossary](GLOSSARY.md) across both apps when discussing the product, naming features or writing player-facing text. “Card” can mean a Magic card or a UI component. Use context and name the specific part in your reply. If “make the cards smaller” could mean the [result tiles or just the card images](GLOSSARY.md#search-results), ask which before editing.

Flag conflicting meanings and agree on new product terms with the maintainer. Use [domain-modeling](.agents/skills/domain-modeling/SKILL.md) to record agreed terms as you go. Keep implementation details in the technical guides.

Follow [Git and CI](docs/agents/git.md). Report side findings to the person requesting the work. Get explicit approval from the project maintainer before merging. When you confirm a problem you won't fix, file it in Linear without asking, even if you were only asked to look into it or the session is read-only, unless you're told not to write to Linear. Use the [linear](.agents/skills/linear/SKILL.md) skill to file it, and whenever you read or change anything in Linear. When briefing another agent, point it to AGENTS.md instead of restating its rules, and include task-specific context, requirements and restrictions.

Use “local pilot” when describing the rollout. Preserve shop names, locations and permanent slugs. Refer to people by role in public guidance, code comments and test descriptions. Keep personal instructions out of tracked files.

## Worktrees

Check the branch and local changes before editing. Preserve others' edits and commit only yours. When the maintainer settles a lasting decision during a change, record it in the guide it affects. Otherwise, say which guide needs updating.

Don't edit installed dependencies in place. They can be hard-linked across worktrees.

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

For read-only investigations, explain the checks and expected results. When asked to make a change, run affected tests, then verify behavior, data or migration changes with [verify-localcardboard](.agents/skills/verify-localcardboard/SKILL.md) on your own disposable copy.

Report evidence, failures and blocked player actions. Mark skipped or uncertain checks unverified and say why.
