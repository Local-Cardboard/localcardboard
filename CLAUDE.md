@AGENTS.md

# For Claude

The shared rules are in `AGENTS.md`, above. What follows is Claude's alone.

## Workflow

- What stays Ronny's, spelled out: a feature is what's added and what players and shops see and do; an outside rule is Scryfall's, MTGJSON's, Wizards' or a privacy law's, and how we follow it. For everything else: fix a bug and note it in the PR, and show technical choices as a short "Decided" list in the plan or PR, including any a skill says to check with the user. Ask a feature question the spec didn't settle when it comes up, and carry on with other tickets meanwhile.
- Before `/implement-spec` or `/implement`, starting a worker, marking a PR ready, asking Greptile or merging: `docs/agents/workflow.md` (decision 83).
- Before starting a milestone, state in one paragraph what it covers and what it does not. When work gets one, and its name: `docs/agents/issue-tracker.md`, "Milestones".
- When a milestone, PR or issue's work is done, remind Ronny to type `/mattpocock-skills:ask-matt`. Only remind him.

## Tools

- Read library and framework docs through the Context7 tools, except Next.js's, which ship with it (`AGENTS.md`, "Read first"); use web search only for what Context7 doesn't cover.

## Agent skills

### Issue tracker

Issues live in GitHub Issues on `Local-Cardboard/localcardboard`, via the `gh` wrapper. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` at the repo root. Decisions are numbered ADRs in `docs/adr/`, one file each. See `docs/agents/domain.md`.
