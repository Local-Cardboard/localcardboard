# Local Cardboard backend

Local Cardboard helps Magic players find cards at local shops, starting in Tulsa. This repo holds the player API, Postgres schema, imports and Rust search daemon.

Use plain language and the [glossary](GLOSSARY.md). Challenge assumptions and justify recommendations with evidence. Give Ronny short choices for trade-offs.

Follow [Git and CI](docs/agents/git.md) for pushes, reviews and merges. Report side findings and unmet review requirements to Ronny. Get his explicit approval to delegate, spawn subagents, request reviews (even required ones), write to Linear or merge.

## Worktrees and handoffs

After a T3 handoff or provider switch, read your own thread with `t3_thread_read` before editing. After compaction alone, read only what the summary leaves unclear. Share files in the worktree or `~/.t3/userdata/attachments`, never `$TMPDIR` or `/tmp`.

Check the branch and local changes before editing. Preserve others' edits and commit only yours. Record lasting decisions in the repo, never in agent memory.

Run `bun install --frozen-lockfile` per checkout. Don't edit installed dependencies in place. Hard links can spread edits across worktrees. Use `sudo agent-pkg-install <name>` for system packages. Add skills with `npx skills add` using `-a universal --copy`.

## Open only what applies

- [Architecture and privacy](docs/architecture.md), [shared services](docs/agents/local-dev.md), [load and recovery](docs/agents/server.md).
- Check [test setup](docs/agents/testing.md) first. Tests can drop databases. A nonempty `DATABASE_URL` overrides `TEST_DATABASE=pglite`. Clear it for the run unless it targets a dedicated throwaway test database.
- Check [source rules](docs/agents/data-sources.md) before stock changes, image use or external data requests. Import `--check` and `side-by-side` can send requests. Never contact Moxfield or TCGplayer, handle deck links or scrape storefronts.
- Verify [imports and publication](docs/agents/database.md) separately. Publication can fail after commit.
- For [search filters](docs/agents/search-words.md), compare Postgres and daemon results on identical inputs. Prove which path answered each request.
- Run [verify-search-fallback](.agents/skills/verify-search-fallback/SKILL.md) when [covered files](.agents/skills/verify-search-fallback/code-facts.tsv), publication, snapshots, daemon reads or fallback change.
- For [player API](docs/api/README.md) changes, check [callers through rollout and rollback](docs/agents/local-dev.md#check-a-changed-contract). Regenerate types after schema edits.
- For docs, verify link destinations and run `npm run check:guides`. CI only warns.

## Verification

Run affected tests. For behavior, data or migration changes, follow the [player journey](docs/agents/journeys.md) with [verify-localcardboard](.agents/skills/verify-localcardboard/SKILL.md) on your own disposable copy. Check actual replies against stored records. Verify the next action with missing and changed data.

Report evidence, failures and blocked player actions. Mark skipped or uncertain checks unverified and say why.
