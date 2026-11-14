@AGENTS.md

# For Claude

The shared rules are in `AGENTS.md`, above. What follows is Claude's alone.

## Workflow

- Ronny decides features (what's added, and what players and shops see and do), costs, and how we follow outside rules (Scryfall's, MTGJSON's, Wizards', privacy). Decide everything else yourself: fix a bug and note it in the PR, and show technical choices as a short "Decided" list in the plan or PR, including any a skill says to check with the user. Ask a feature question the spec didn't settle when it comes up, and carry on with other tickets meanwhile.
- Each ticket goes into `main` through its own PR, from its own short-lived branch, and you merge it as `docs/agents/pull-requests.md` says (decision 81). A milestone is the GitHub milestone that groups its tickets, not a branch. Work of several tickets, upkeep included, gets a milestone of its own (decision 75).
- Size each ticket to one behaviour, about 300 changed lines with tests: at most three test cases, estimated from a merged ticket's real size (`docs/agents/issue-tracker.md`, "Ticket size").
- `/implement-spec` and `/implement`: `main` is the integration branch. Merging a ticket means its own PR (`docs/agents/pull-requests.md`); skip the skill's draft PR. A ticket that depends on another starts from `main` once that one has merged.
- Who does what in a build: `docs/agents/models.md`. `/implement-spec`: point each builder at `docs/agents/builder-brief.md`, plus its ticket's particulars.
- `/implement`: every round of changes ends with Sol's review (`docs/agents/sol-review.md`); name it in the report.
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
