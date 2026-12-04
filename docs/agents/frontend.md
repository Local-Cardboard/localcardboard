# Frontend

Read [the design rules](../../DESIGN.md) before changing anything a player or shop sees. Build UI by the [design-system skill](../../.claude/skills/design-system/SKILL.md). Use the [Paper guide](design.md) for boards and the [council skill](../../.claude/skills/council/SKILL.md) for a scored three-vendor review.

- Before writing HTML, CSS or client-side JavaScript, look the task up with the [Modern Web Guidance skill](../../.claude/skills/modern-web-guidance/SKILL.md). A guide decides only what these sources leave open, in this order:
  - **Components:** shadcn/ui, then ui-sdk (decision 89).
  - **Looks:** `DESIGN.md`.
  - **Motion:** the transitions.dev skills (`transitions-dev`, `transitions-polish`, `transitions-pro`). Emil Kowalski's `choreograph` and `gestures` cover what those leave out, and lose to them where they disagree.
  - **Phones:** Emil's `mobile-native`, within the browser floor below.
  - **What `DESIGN.md` leaves open:** Emil's `design-foundations`, `surfaces`, `typography`, `ui-polish` and `touch-and-accessibility`, with `ui-review` to review a change. They advise and never fill a key `DESIGN.md` marks **Not decided**. On colour, decision 128 and `better-colors` win over them.
  - **Animation speed:** `animation-performance`.
- For a component shadcn lacks, read `node_modules/@ui-sdk/react/docs/llms.txt`.
- Support Safari 16.4, Chrome 111 and Firefox 128 and later (decision 91). Use Baseline Widely available features freely. Use Newly available features only as enhancements the page works without. Avoid features only one browser supports.
- For Next.js APIs, read the guides shipped with the installed version in `node_modules/next/dist/docs/`.
