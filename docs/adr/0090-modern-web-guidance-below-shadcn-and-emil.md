---
status: accepted
date: Nov 21, 2026
---

# Agents look up Modern Web Guidance for page code; shadcn, `DESIGN.md` and the Emil skills outrank it

An agent writing HTML, CSS or client-side JavaScript looks up Chrome's Modern Web Guidance first (`npm run web:guidance`, the `modern-web-guidance` skill). The package is a dev dependency at an exact version, 1.0.1, and the script sets `DISABLE_TELEMETRY=1`. Where a guide disagrees with something already decided, it loses: a component comes from shadcn/ui, then ui-sdk (decision 89); how a thing looks, moves and reads comes from `DESIGN.md` and the Emil skills. A guide decides what those leave open. The skill is ours, in `.claude/skills/modern-web-guidance/`; the package's own skill is not installed.

**Why:** Ronny chose it on Nov 21, 2026, after a trial on the server. A model's habits come from older code, and the guides steer it to what browsers now do natively. The package's published evals have Claude Code on Opus 5.5 passing 57% of their tasks without the guides and 88% with them (Nov 8, 2026; their tasks and graders, not ours). The second fresh start (decision 89) has almost no page code yet, so the guides shape it from the first screen.

**Considered options:**

- Rejected: the package's own skill and `npx -y modern-web-guidance@latest`. It runs whatever was published last, needs the network on every lookup, and sends each search query to Google unless every shell sets the opt-out. Its skill also calls itself mandatory and first for all page code, with no place for shadcn or the Emil skills.
- Rejected: letting a guide outrank shadcn. Its dialog, menu and popover guides build the part by hand from the Popover API and anchor positioning; decision 89 already takes those parts from shadcn.
- Not chosen now: agent-browser and Chrome DevTools MCP, tried the same day. Both drive a headless Chrome, which T3 Code's preview and Playwright already do. agent-browser's audits (axe, web vitals) are worth another look once real screens exist.

The costs:

- A third source of advice on page code. The order above settles a disagreement.
- The guides are a snapshot. A newer version is a deliberate `bun add -d -E modern-web-guidance@<version>`.
- No browser support rule exists yet, so the guides' default applies: Baseline Widely available without a fallback, the guide's fallback for anything newer.
