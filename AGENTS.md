# Local Cardboard

Local Cardboard helps Magic players find cards at local shops. This monorepo holds the player API (`apps/api`), the player website (`apps/web`) and their shared types (`packages/contracts`).

Install with Bun (`bun install --frozen-lockfile`). Run scripts from the root with `npm run`. The [README](README.md#development-setup) lists them.

## Every task

- Never contact Moxfield or TCGplayer, handle deck links or scrape storefronts.
- Don't edit installed dependencies in place. They can be hard-linked across worktrees.
- Preserve others' edits and commit only yours. Get explicit approval from the maintainer before merging.
- Use the [glossary](GLOSSARY.md)'s terms. If “make the cards smaller” could mean the [result tiles or just the card images](GLOSSARY.md#search-results), ask which before editing.
- Challenge assumptions and back recommendations with evidence. Mark skipped or uncertain checks unverified and say why.
- Read the [linear](.agents/skills/linear/SKILL.md) skill before any Linear tool call. When you confirm a problem with real impact that you won't fix, file it in Linear without asking, even if you were only asked to look into it or the session is read-only, unless you're told not to write to Linear.
- Write each question to the maintainer for someone who hasn't seen the work. Say what the thing does for players or for them, what changes with a yes, what happens with a no, and what you recommend. Then add the names, numbers and commands they need to act.
- When you end a turn with work still running, say when you expect it to finish, or why you can't tell.
- When briefing another agent, point it to AGENTS.md instead of restating its rules, and include task-specific context, requirements and restrictions.

## Read the guide before you

If your session continues from a summary, the guides and skills you read before it are gone. Read the ones for your next step again.

- **Run tests or verify a change:** [Testing and verification](docs/agents/testing.md). A set `DATABASE_URL` can send tests to the wrong database.
- **Call a code or script change done:** [Attack your change](docs/agents/testing.md#attack-your-change-before-you-call-it-done). Passing tests haven't been enough here.
- **Build or test the Rust search daemon:** [Sharing the machine](docs/agents/testing.md#sharing-the-machine)
- **Change the API, search, imports or database:** [Working on the API](docs/agents/api.md)
- **Change the website:** [Design system](apps/web/DESIGN.md), [Player frontend](README.md#player-frontend) and the [architecture and privacy rules](docs/architecture.md)
- **Touch stock, prices or card images, or contact any outside service:** [Data sources](docs/agents/data-sources.md)
- **Commit, push, merge or change CI:** [Git and CI](docs/agents/git.md)
- **Answer a review or comment on GitHub:** [leaving-pr-comments](.agents/skills/leaving-pr-comments/SKILL.md)
- **Write player-facing text, guides or comments, or settle a lasting decision:** [Writing](docs/agents/writing.md)
