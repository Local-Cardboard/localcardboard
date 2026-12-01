# Frontend

Read [the design rules](../../DESIGN.md) before changing anything a player or shop sees. Use the [Paper guide](design.md) for boards and the [council skill](../../.claude/skills/council/SKILL.md) for a scored three-vendor review.

- Before writing HTML, CSS or client-side JavaScript, look up the task with the [Modern Web Guidance skill](../../.claude/skills/modern-web-guidance/SKILL.md). shadcn, the design rules, the transitions.dev skills and Emil Kowalski's skills (`choreograph`, `gestures`, `mobile-native` and the ones on how a thing looks, is used and performs) outrank a guide (decision 90).
- Use shadcn/ui first (decision 89). Add components to `src/components/ui/` with `npx shadcn add <name>`. Its Context7 library is `/shadcn-ui/ui`.
- Build UI by the [design-system skill](../../.claude/skills/design-system/SKILL.md). Choose a component from `src/components/INDEX.md`, and give each new one its line there.
- For components shadcn lacks, follow the [ui-sdk skill](../../.claude/skills/ui-sdk/SKILL.md) when installed and read `node_modules/@ui-sdk/react/docs/llms.txt`. Before building a component, find its heading in `node_modules/@ui-sdk/react/docs/core.md` and read `rendering.md` beside it.
- Support Safari 16.4, Chrome 111 and Firefox 128 and later (decision 91). Use Baseline Widely available features freely. Use Newly available features as enhancements that the page works without. Avoid features only one browser supports.
- For Next.js APIs, read the guides shipped with the installed version in `node_modules/next/dist/docs/`.
- When displaying card images, follow the [Scryfall image rules](data-sources.md).
