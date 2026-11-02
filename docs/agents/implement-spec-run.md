# Overnight runs

How the original tickets left in a milestone get built unattended: one **foreman** session starts one **build session** per original ticket, in order, each in a fresh context. Agreed with Ronny, Nov 2, 2026.

Ronny's part, before he leaves: split each original ticket with `/to-tickets`, then tell the foreman "go" and the order.

## Foreman

The session Ronny talks to. It builds nothing and reads no build work, only each build session's closing note.

1. Start one build session (`start_session`, `user_asked`, `fresh`, `use_worktree: false`, `wake_when_done: true`) per original ticket, in Ronny's order. Start the next only when the last has ended its turn and pushed: they share the folder.
2. Brief each one: the original ticket's number, its sub-tickets, and "follow `docs/agents/implement-spec-run.md`, Build session". Nothing else; the doc and the tickets carry the rest.
3. A session that ends unfinished (failing checks, a crash) gets one fresh session to finish its group. If that also fails, skip to the next group and note it in the "Overnight guesses" comment (below).
4. The last session is the milestone's side-by-side check ticket. It ends by opening the milestone's build PR as a **draft**. Ronny marks it ready, which runs CI once.

## Build session

1. Read `implement-spec`'s SKILL.md (`find ~/.claude/plugins/cache -path '*engineering/implement-spec/SKILL.md'`, newest version) and follow it on the tickets you were given. It is marked user-only; Ronny agreed sessions follow the file.
2. **Before starting each ticket,** check it against what has been built since it was written (`git log`, closed tickets' comments). Rewrite outdated facts in its description, fold away parts already built, or close it if nothing is left. Comment on the ticket saying what changed and why.
3. **Guess and go.** When a choice is Ronny's, take the option that matches Scryfall, or the one you'd recommend, and keep building. This includes a choice that changes an ADR or spec: update that ADR or spec in the same commit. For overnight runs this replaces CLAUDE.md's "ask Ronny before re-deciding any ADR".
4. **Record every guess** in one comment on the milestone issue titled "Overnight guesses" (edit it if it exists): the ticket, the choice made, the other option, and what undoing it would take. Note the guess on its ticket too. The build PR's body is built from this list.
5. Pair tickets so at most one in a pair adds a migration. Merge a finished builder yourself (`git merge --ff-only`; add-only conflicts too); send a merger helper only when both sides change the same code. Run your own full tests only once builders are idle.
6. Push `search` after every merge.
7. When every ticket is built and reviewed, read `~/.claude/skills/retro/SKILL.md` and run it on this session. Apply the surviving findings (doc and check changes) on `search`, list them in the "Overnight guesses" comment under "Retro changes", and push.
8. End your turn with a short note: tickets closed, guesses made, anything unfinished.
