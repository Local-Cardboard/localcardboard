---
status: accepted
date: Nov 21, 2026
---

# Agents look up Modern Web Guidance for page code; shadcn, `DESIGN.md` and the transitions.dev skills outrank it

An agent writing HTML, CSS or client-side JavaScript looks up Chrome's Modern Web Guidance first (`npm run web:guidance`, the `modern-web-guidance` skill). The package is a dev dependency at an exact version, 1.0.1, and the script sets `DISABLE_TELEMETRY=1`. Where a guide disagrees with something already decided, it loses: a component comes from shadcn/ui, then ui-sdk (decision 89); how a thing looks and reads comes from `DESIGN.md`, and how it moves comes from the transitions.dev skills (`transitions-dev`, `transitions-polish` and `transitions-pro`). Two of Emil Kowalski's skills cover what those leave out: `choreograph` for the order and overlap of several elements that move together, and `gestures` for anything dragged or swiped. Where one of the two disagrees with a transitions.dev skill, the transitions.dev skill wins. How the site feels on a phone (touch, the viewport, safe areas) comes from Emil's `mobile-native` skill, within decision 91's browser list. What `DESIGN.md` leaves open on how a thing looks and is used comes from six more of Emil's skills: `design-foundations` (hierarchy, spacing, states, copy), `surfaces` (shadows, borders, radii, depth), `typography`, `ui-polish`, `forms-and-inputs` and `touch-and-accessibility`, with `ui-review` to review a UI change against them. They advise and never fill a key `DESIGN.md` leaves undecided. Where one speaks of colour, decision 128 and the `better-colors` skill win; where one speaks of motion (`ui-review`'s motion checks among them), the transitions.dev skills win. `performance` and `animation-performance` cover keeping the page and its motion fast, and `component-design` how a component's props are shaped, within decision 89. All of these skills are installed for each agent on the server, not in the repo. A guide decides what those leave open. The skill is ours, in `.claude/skills/modern-web-guidance/`; the package's own skill is not installed.

**Why:** Ronny chose it on Nov 21, 2026, after a trial on the server. A model's habits come from older code, and the guides steer it to what browsers now do natively. The package's published evals have Claude Code on Opus 5.5 passing 57% of their tasks without the guides and 88% with them (Nov 8, 2026; their tasks and graders, not ours). The second fresh start (decision 89) has almost no page code yet, so the guides shape it from the first screen.

**Considered options:**

- Rejected: the package's own skill and `npx -y modern-web-guidance@latest`. It runs whatever was published last, needs the network on every lookup, and sends each search query to Google unless every shell sets the opt-out. Its skill also calls itself mandatory and first for all page code, with no place for shadcn or the design skills.
- Rejected: letting a guide outrank shadcn. Its dialog, menu and popover guides build the part by hand from the Popover API and anchor positioning; decision 89 already takes those parts from shadcn.
- Not chosen now (agent-browser chosen later by decision 129): agent-browser and Chrome DevTools MCP, tried the same day. Both drive a headless Chrome, which T3 Code's preview and Playwright already do. agent-browser's audits (axe, web vitals) are worth another look once real screens exist.

The costs:

- A third source of advice on page code. The order above settles a disagreement.
- The guides are a snapshot. A newer version is a deliberate `bun add -d -E modern-web-guidance@<version>`.
- The guides teach features older browsers lack. Decision 91 says which may be used.

**Changes:**

- Nov 22, 2026, replaced the Emil skills with the transitions.dev skills (Ronny removed Emil's that day). Emil's skills covered type, colour, spacing and form behaviour as well as motion. The transitions.dev skills cover motion only, so on those other points `DESIGN.md` alone outranks a guide.
- Nov 23, 2026, widened: Ronny had five of Emil's skills installed again (`prototype`, `mobile-native`, `gestures`, `choreograph` and `break-ui`) and ranked the two about motion, `choreograph` and `gestures`, below the transitions.dev skills. `mobile-native` outranks a guide on how the site feels on a phone, as Emil's skills did before Nov 22. `prototype` and `break-ui` are not ranked against a guide.
- Nov 25, 2026, widened: Ronny had fifteen more of Emil's skills installed, as nothing installed covered what they cover: `design-foundations`, `surfaces`, `typography`, `ui-polish`, `ui-review`, `forms-and-inputs` and `touch-and-accessibility` on how a thing looks and is used; `performance`, `animation-performance` and `component-design`; `ask-sonner` for shadcn's toast; `animation-vocabulary`, `design-vocabulary` and `engineering-vocabulary` to find the exact word for an effect, a design idea or a frontend pattern; and `learn-taste`, which runs only when named and writes only rules he approves. He left out the rest: Emil's other motion skills duplicate the transitions.dev ones, `color` builds its own scales where decision 128 uses Radix's, `pick-ui-library` answers what decision 89 already settles, and `writing-skills` duplicates `writing-for-agents`.
- Nov 25, 2026, agent-browser chosen after all, by decision 129: it replaces Playwright for looking at pages, and reaches real Safari on Ronny's Mac. Chrome DevTools MCP stays not chosen.
