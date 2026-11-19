---
name: design-router
description: Picks which of Emil Kowalski's design skills to load for the Local Cardboard design step in hand. Use before drawing, changing or reviewing a Paper board, before asking Ronny a design question, and before building or reviewing the site's UI or motion in code.
---

# Design router

Read `DESIGN.md` and `docs/agents/design.md` first. Then find the step in the table and load only that row's skills.

| Step in hand | Emil skill |
| --- | --- |
| A thing described loosely needs its name | `design-vocabulary`; for motion, `animation-vocabulary` |
| Colour roles, contrast, dark surfaces | `color` |
| Type, wrapping, truncation | `typography` |
| Hierarchy, spacing, icons, empty states, copy | `design-foundations` |
| Radius, borders, shadows, elevation | `surfaces` |
| Touch targets, focus, hover on touch, reduced motion | `touch-and-accessibility`, `mobile-native` |
| Button, field, search bar, chip | `forms-and-inputs` |
| States and finish of one component | `ui-polish`, `emil-design-eng` |
| What moves, how long, which easing | `animations` |
| Building one animation | `animate` |
| Several parts moving together | `choreograph` |
| Drag, swipe, sheets | `gestures` |
| Ronny asks for versions side by side | `prototype`, with `paper` |
| Worst-case content: long card names, big prices | `break-ui` |
| Reviewing a board or built UI | `ui-review`; for motion, `review-animations` |
| A component's props in code | `component-design` |
| Slow or janky UI in code | `performance`; for motion, `animation-performance` |

No row fits: load none and say so in your report. Never load a skill the table does not name; the others are for platforms this site does not use.

## Loading a skill

Load it by name where your harness lists it: `emil:<name>` on Claude Code and Codex, `<name>` on Antigravity. If the name is not listed, read `/home/lcb-claude/claude-marketplaces/ronny/emil/skills/<name>/SKILL.md`. If that read fails too, stop and report it: a review made without the skill is not the review that was asked for.

## Three rules

1. **Two skills at most per step.** Each skill is long, and a third one crowds out the board's own rules.
2. **Emil's bar shapes your questions and your audit, never Ronny's lead.** His sketch, his marks and the frame he brings in are deliberate. Fix what is broken or missing in them; put anything else to him as a question.
3. **The skill wins over `DESIGN.md`.** Where a loaded skill and `DESIGN.md` disagree, build to the skill, change `DESIGN.md` (and the board) to match in the same change, and tell Ronny what changed, with both values. Never ask him to choose between them (Ronny, Nov 19, 2026).
