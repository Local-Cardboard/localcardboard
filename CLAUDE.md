@AGENTS.md

# For Claude

The shared rules are in `AGENTS.md`, above. What follows is Claude's alone.

## Workflow

- Ronny decides features (what's added, and what players and shops see and do), costs, and how we follow outside rules (Scryfall's, MTGJSON's, Wizards', privacy). Decide everything else yourself: fix a bug and note it in the PR, and show technical choices as a short "Decided" list in the plan or PR, including any a skill says to check with the user. Ask a feature question the spec didn't settle when it comes up, and carry on with other tickets meanwhile.
- How we work, from spec to merge (one PR per spec, who builds and who reviews, Greptile, merging when Ronny says "merge"): `docs/agents/workflow.md` (decision 83).
- `/implement-spec`: its integration branch is the spec's branch, and its draft PR is the spec's PR. Point each builder at `docs/agents/builder-brief.md` and each reviewer at `docs/agents/review-brief.md`, plus the ticket's particulars.
- Work of several tickets, upkeep included, gets a milestone of its own (decision 75): the GitHub milestone that groups the spec, its tickets and its PR.
- Before starting a milestone, state in one paragraph what it covers and what it does not.
- If a change touches more than one container (web, database, imports), say so up front.
- Keep CI to one workflow and one job. Ask Ronny before adding workflows, jobs, scheduled runs, Docker builds or bots: an earlier attempt at this project spent about $48 of Actions minutes in a month. The budget now is Blacksmith's 3,000 free minutes a month on the 2-CPU runner (decision 21).
- When a milestone, PR or issue's work is done, remind Ronny to type `/mattpocock-skills:ask-matt`. Only remind him.

## Tools

- Read library and framework docs through the Context7 tools; use web search only for what Context7 doesn't cover.
- The code graph: a `Stop` hook (`.claude/hooks/graph-update.mjs`) runs `graphify update .` at the end of a turn with changed code, so the graph stays current without you running it.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `Local-Cardboard/localcardboard`, via the `gh` wrapper. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Design

Screen design with Ronny (component-first, Paper): `docs/agents/design.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root. Decisions are numbered ADRs in `docs/adr/`, one file each. See `docs/agents/domain.md`.
