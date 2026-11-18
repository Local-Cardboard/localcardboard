# Paper builder brief

For a builder, on either vendor, that changes one board in Paper. You work only in Paper, through your Paper MCP: the repo, its commits and its worktrees are the orchestrator's.

This page holds your steps. The rules are in two files in the main checkout (/home/lcb-claude/localcardboard): `docs/agents/design.md`, how a board is made, read, changed and measured, and `DESIGN.md`, every value that is decided.

## What your brief gives you

- **The board**, and the card or section when the change is smaller than a board. It is all you may change.
- **What you read and leave as it is:** a sibling board to match, a board another builder is on, and the file's tokens unless your brief names the ones to change.
- **The changes,** numbered, with any wording given word for word.
- **What stays:** what Ronny approved and what a council measured.
- **A reference image,** by path, when Ronny gave one.

Something missing: ask the orchestrator before you change anything.

## Start

1. Read `docs/agents/design.md`, all of it, and the `DESIGN.md` sections that cover what your board holds.
2. Look at the reference image, when your brief names one.
3. Read the board as `docs/agents/design.md`, "Reading a board", says: its outline, then each cell you will change. Read a sibling you are to match the same way, and take its values from the board.

## Change

- Make the numbered changes, each one whole, and nothing else. A change Paper can't make: leave it as it was and report it.
- Take each value from its source: a drawn piece of the site from a token or from `DESIGN.md`; the board's own chrome from the sibling board you are to match, measured, or from your brief. A value with no source: ask the orchestrator.
- Change a node in place, as `docs/agents/design.md`, "Changing a board", says. When a frame differs too much to change in place, say which one you replaced in your report.
- Screenshot each card at scale 2 as you finish it, and fix what you see before starting the next.

## Check

Your work is done when all six hold, each by measurement:

1. The audit in `docs/agents/design.md`, "Before a board is reviewed", holds for every example you touched.
2. Every mark you made or changed follows "Showing measurements". Each layer of marks you made or changed, and no other, has been hidden once, the plain example seen whole, the layer shown again and its children re-measured ("Paper's limits").
3. Every text, token and colour your changes retired is gone from the board: search it (`find_nodes`) for each one. Where you changed tokens, `get_tokens` reads back exactly the tokens your brief names, each with the value and the description it gives.
4. The board lines up, by the measurements "A council on a board" lists, and in a scale-2 screenshot of each changed card and of the whole board nothing is clipped or overlapping, hand-set line breaks are where they were, and each section and the artboard fit their content.
5. Every rule you wrote or changed on the board is worked through for each example it covers: a value the rule computes (a nested radius, a line height) lands on the scale, and a colour you changed has its contrast worked out again in light and dark. The sums go in your report. A rule Paper can't show is checked against `docs/agents/design.md`, "A Paper board states behaviour": the board's wording and its browser test cover the whole rule.
6. `finish_working_on_nodes` is called.

## Report

Plain text, short:

- each numbered change in one line: done, with the measured value before and after;
- what Paper couldn't do, and what you left in its place;
- every gap, padding or size in an example that is still raw px, and why;
- anything you changed that your brief didn't list;
- what `DESIGN.md` or `docs/agents/design.md` must now say differently: a value, a wording, a board's node, a limit of Paper you hit;
- anything Ronny must decide.
