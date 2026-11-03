# Overnight runs

How the original tickets left in a milestone get built unattended: one **foreman** session starts one **build session** per group of sub-tickets, in order, each in a fresh context. Agreed with Ronny, Nov 2, 2026.

## Ronny's part

Before he leaves:

1. Split each original ticket with `/to-tickets`.
2. Keep the computer running Claude Desktop awake: plugged in, lid open, the app open, and `caffeinate -is` running in Terminal. Sessions run on the server, but the app starts and wakes them; on Nov 1 a session stalled while the computer was away.
3. Open a **new** session, choose **Auto** in its mode menu, and type: "go: follow `docs/agents/implement-spec-run.md` as foreman, order #…".

In the morning, if the chain stopped partway, type "continue" to the foreman.

## Foreman

The session Ronny talks to. It builds nothing and reads no build work, only each build session's closing note.

1. Cut the open sub-tickets into **groups** of at most five, in Ronny's order of original tickets, each original's in number order (every blocker has a lower number than what it blocks). A small original can share a group with the next. (#46's six tickets took one session to about 190k tokens of context.)
2. Start one build session per group, in order: `start_session` with `user_asked`, `fresh`, `use_worktree: false`, `wake_when_done: true` and `permission_mode: "auto"`. Its brief: its original tickets' numbers, its group of sub-tickets, and "follow `docs/agents/implement-spec-run.md`, Build session"; `background` says the same in a sentence or two.
3. You are woken whenever a build session ends a turn. Act only on a note whose first line is **GROUP DONE** or **GROUP UNFINISHED**; after any other note, start nothing and end your turn. After GROUP DONE, check that `git status -sb` shows `search` level with `origin/search`, then start the next group.
4. After GROUP UNFINISHED (or a crash), start one fresh session to finish that group. If that also ends unfinished, skip to the next group none of whose tickets waits, directly or through its original, on the failed group; if none is left, go to step 6. Note the skip in the "Overnight guesses" comment.
5. The last group holds the milestone's version ticket; its session opens the build PR as a draft (Build session, step 11).
6. When no group is left to start, end with the morning note: groups built, unfinished and skipped, the draft PR's link, the "Overnight guesses" comment's link, and a reminder to type `/mattpocock-skills:ask-matt`.
7. On "continue" in the morning: rebuild your place from which sub-tickets are closed, and carry on from step 2.

## Build session

1. Read `implement-spec`'s SKILL.md (`find ~/.claude/plugins/cache -path '*engineering/implement-spec/SKILL.md'`, newest version) and follow it on the tickets you were given, except its step 8: never mark a PR ready. It is marked user-only; Ronny agreed sessions follow the file.
2. **Stay in one turn until step 13.** Any end of turn wakes the foreman. An Agent call returns at once, its helper running in the background, so end each helper's prompt with "Last, before your report: `touch <your scratchpad>/done-<label>`", and wait for that file with one blocking Bash call at a time: `timeout 590 bash -c 'until [ -e <file> ]; do sleep 30; done'` (timeout 600000), repeated until it exits 0; the report then arrives as a message. Wait on a background command the same way. A helper whose worktree shows no new commit or change and no running process across two waits has stalled: send it one message to carry on (`SendMessage` to its agent ID). Ask no questions: step 5 answers them.
3. **Read each original ticket's comments** before starting a builder: its split comment gives the build order and which sub-tickets must not run side by side, which the blocking links don't carry. Add the line "group #a–#b: started <time>" to the progress list at the top of the "Overnight guesses" comment.
4. **Before starting each ticket,** check it against what has been built since it was written (`git log`, closed tickets' comments). Rewrite outdated facts in its description, fold away parts already built, or close it if nothing is left. Comment on the ticket saying what changed and why. An original ticket whose sub-tickets are all closed counts as closed when you read blockers.
5. **Guess and go.** When a choice is Ronny's, take the option that matches Scryfall, or the one you'd recommend, and keep building. This includes a choice that changes an ADR or spec: update that ADR or spec in the same commit. For overnight runs this replaces CLAUDE.md's "ask Ronny before re-deciding any ADR".
6. **Record every guess** in the "Overnight guesses" comment on the milestone issue (M8: #23), under its progress list: the ticket, the choice made, the other option, and what undoing it would take. Edit that comment by its ID (`gh api` PATCH on `issues/comments/<id>`, as its own Bash call: auto mode refused it chained to other commands, Nov 2), never with `--edit-last`. If the PATCH is refused even alone (it was, twice, for group #148–#152, Nov 2), never retry it another way: post the group's progress line, guesses and notes as a new comment on the milestone issue, headed "Overnight guesses, group #a–#b (the main comment's edit was refused)", and say so in the closing note. Note the guess on its ticket too. The build PR's body is built from this list and any such comments.
7. **Builders:** at most two at a time, paired so at most one adds a migration. Merge a finished builder yourself (`git merge --ff-only`; add-only conflicts too); send a merger helper only when both sides change the same code. Run the full test suite yourself, on PGlite and real Postgres, only once builders and review helpers are idle (a PGlite run beside two reviewers' searches timed out in 11 files' setup, Nov 2).
8. Push `search` after every merge. After merging a ticket that adds a migration, or a review fix to one, migrate the full card database before the next builder starts: `PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run db:migrate`, from the main folder.
9. **Imports** (a group that compares with Scryfall): run the card, price and tag imports once, before any builder starts. If a safety brake trips, never pass `--allow-missing`: compare on the data already loaded, give its import dates in the note, and record it in "Overnight guesses".
10. **Close an original ticket** once its last sub-ticket is built, as #45 and #46 were: first `gh issue comment <n> --body-file <file>` naming each sub-ticket's commits, then `gh issue close <n> --reason completed` as its own Bash call, with nothing chained to it. Later tickets are blocked by the original, not by its sub-tickets. If the close is refused, say so in "Overnight guesses" and in your closing note.
11. **The milestone's last group** (its version ticket): after step 12's push, open the build PR with `gh pr create --draft --milestone "<milestone>"`, never marked ready; Ronny reads the side-by-side note, then marks it ready, which runs CI once. Its body opens with the containers it touches (web, database, imports), then "Your decision, Ronny" with the Overnight guesses, the M8 bug issues the side-by-side check opened, every "Build PR must mention" or "must point out" item in the project memory note `project-milestone-status.md`, and `Closes #23` and `Closes #35` (only this PR closes them; PR #51 closed #23 by mistake).
12. When every ticket is built and reviewed, read `~/.claude/skills/retro/SKILL.md` and run it on this session. Apply the surviving doc and check changes on `search` after `npm run lint`, `npm run typecheck` and `npm test` pass; a proposed CI workflow, job or git hook is listed for Ronny instead, under "Retro proposals". List what you applied under "Retro changes", update your progress line to "done, pushed <sha>" or "unfinished: <why>", and push.
13. End your turn with a note whose first line is **GROUP DONE** or **GROUP UNFINISHED: <why>**, then: tickets closed, guesses made, anything unfinished.
