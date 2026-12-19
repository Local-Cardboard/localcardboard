# Local Cardboard backend

Local Cardboard helps Magic players find cards at local shops, starting in Tulsa. The player UI lives in another repository.

Read the [shared engineering standard](docs/engineering/STANDARD.md) before planning. Update it through [Local-Cardboard/engineering](https://github.com/Local-Cardboard/engineering). When a player reply changes, check how the [web app](https://github.com/Local-Cardboard/localcardboard-web) uses it. Record the API and web revisions you tested together.

Use the [glossary](GLOSSARY.md) and short sentences. Explain technical points in plain words. Give Ronny short choices for open trade-offs. File side findings in Linear separately. The [historical Linear guide](https://github.com/Local-Cardboard/engineering/blob/10a728ba20112444d5a15116db837fea5dda2416/LINEAR.md) is for reference only.

Write anything worth keeping into this repository. Do not keep it in agent memory.

After a handoff or provider switch, read your own thread with `t3_thread_read` before editing. After compaction, read only what the summary leaves unclear. Share files in the worktree or `~/.t3/userdata/attachments`. Never use `$TMPDIR` or `/tmp` for handoffs.

Run `bun install --frozen-lockfile` in each checkout. Avoid editing installed dependencies in place. Hard links can carry edits into other worktrees. Use `sudo agent-pkg-install <name>` for system packages. Use `npx skills add <repo> -s <skill> -a universal --copy -y` or `npx skills remove <skill> -y` for skills.

## Choose a guide

- [Architecture](docs/architecture.md), [player API contract](docs/api/README.md), [server rehearsal](docs/agents/server.md)
- [Stock, images and external requests](docs/agents/data-sources.md), [imports](docs/agents/database.md), [search words](docs/agents/search-words.md)
- [Local development](docs/agents/local-dev.md), [Tests](docs/agents/testing.md), [Git and CI](docs/agents/git.md)
- [Real app verification](.agents/skills/verify-localcardboard/SKILL.md), [snapshot and fallback checks](.agents/skills/verify-search-fallback/SKILL.md)

Trace the [player journey](docs/agents/journeys.md). Name the action, the records behind the answer and what uses it next. Check missing and changed data. Prove the next action works and report any step the player still cannot take.
