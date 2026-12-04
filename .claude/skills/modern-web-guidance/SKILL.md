---
name: modern-web-guidance
description: Looks up Chrome's Modern Web Guidance, short guides to current HTML, CSS and browser APIs, before page code is written. Use when writing or changing HTML, CSS or client-side JavaScript in src/app or src/components (layout, forms, dialogs and popovers, loading speed, accessibility). Not for imports, the database, search, tests or tooling.
---

# Modern Web Guidance

About 200 short guides on what browsers now do natively. A model's habits come from older code, so it reaches for JavaScript or a library where the browser has a built-in. Look a guide up before writing the code, not after.

Look one up with `npm run -s web:guidance -- search "<words>"`, then `retrieve <id>`. Always use the script, never the package's own `npx` command, which downloads the latest release and sends each query to Google.

- Search with two to five words naming one browser capability or UI part: `"responsive data table"`, not `"table"` and not `"close the shop menu in React"`. Two capabilities are two searches. If nothing fits after one rephrase, go on without a guide.
- The guides are plain HTML, CSS and JavaScript. Carry the browser feature into React rather than dropping it.
- When a guide shaped the code, name its id in your report or the PR.

## What wins when they disagree

1. shadcn/ui, then ui-sdk, for a component they ship (decision 89). Never edit `src/components/ui/` to match a guide.
2. `DESIGN.md` for how something looks, and the transitions.dev skills for how it moves.
3. The guide, for what the [frontend guide](../../../docs/agents/frontend.md) leaves open: layout mechanics, native features, loading speed, accessibility details.

## Browser support

Decision 91 sets the floor at Safari 16.4, Chrome 111 and Firefox 128. Safari updates only with iOS, so an older iPhone is the browser most likely to lack a feature. Use a Baseline Widely available feature freely. Use a Newly available one only when a player without it can still search, read stock and reach the shop. Never use a limited-availability feature. Unlocking those guides with a `.mwgrc` is Ronny's call.
