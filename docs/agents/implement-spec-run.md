# Overnight runs

How the original tickets left in a milestone get built unattended: one **foreman** session starts one **build session** per group of sub-tickets, in order, each in a fresh context. Agreed with Ronny, Nov 2, 2026.

Ronny's part, before he leaves: split each original ticket with `/to-tickets`, then tell the foreman "go" and the order.

## Foreman

The session Ronny talks to. It builds nothing and reads no build work, only each build session's closing note.

1. Cut the sub-tickets into **groups** of at most five, in Ronny's order of original tickets, each original's along its blocking order. A small original can share a group with the next. (#46's six tickets took one session to about 190k tokens of context.)
2. Start one build session (`start_session`, `user_asked`, `fresh`, `use_worktree: false`, `wake_when_done: true`) per group, in order. Start the next only when the last has ended its turn and pushed: they share the folder.
3. Brief each one: its original tickets' numbers, its group of sub-tickets, and "follow `docs/agents/implement-spec-run.md`, Build session". Nothing else; the doc and the tickets carry the rest.
4. A session that ends unfinished (failing checks, a crash) gets one fresh session to finish its group. If that also fails, skip to the next group and note it in the "Overnight guesses" comment (below).
5. The last group ends with the milestone's side-by-side check, and its last session ends by opening the milestone's build PR as a **draft**. Ronny marks it ready, which runs CI once.

## Build session

1. Read `implement-spec`'s SKILL.md (`find ~/.claude/plugins/cache -path '*engineering/implement-spec/SKILL.md'`, newest version) and follow it on the tickets you were given. It is marked user-only; Ronny agreed sessions follow the file.
2. **Read each original ticket's comments** before starting a builder. Its split comment gives the build order and which sub-tickets must not run side by side; `implement-spec` reads only the blocking links, which don't carry that.
3. **Before starting each ticket,** check it against what has been built since it was written (`git log`, closed tickets' comments). Rewrite outdated facts in its description, fold away parts already built, or close it if nothing is left. Comment on the ticket saying what changed and why.
4. **Guess and go.** When a choice is Ronny's, take the option that matches Scryfall, or the one you'd recommend, and keep building. This includes a choice that changes an ADR or spec: update that ADR or spec in the same commit. For overnight runs this replaces CLAUDE.md's "ask Ronny before re-deciding any ADR".
5. **Record every guess** in one comment on the milestone issue titled "Overnight guesses" (edit it if it exists): the ticket, the choice made, the other option, and what undoing it would take. Note the guess on its ticket too. The build PR's body is built from this list.
6. Pair tickets so at most one in a pair adds a migration. Merge a finished builder yourself (`git merge --ff-only`; add-only conflicts too); send a merger helper only when both sides change the same code. Run your own full tests only once builders are idle.
7. Push `search` after every merge.
8. **Close an original ticket** once its last sub-ticket is built, with a comment naming each sub-ticket's commits, as #45 and #46 were closed. Later tickets are blocked by the original, not by its sub-tickets, so an open original stalls them.
9. When every ticket is built and reviewed, read `~/.claude/skills/retro/SKILL.md` and run it on this session. Apply the surviving findings (doc and check changes) on `search`, list them in the "Overnight guesses" comment under "Retro changes", and push.
10. End your turn with a short note: tickets closed, guesses made, anything unfinished.
