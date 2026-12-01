---
name: modern-web-guidance
description: Looks up Chrome's Modern Web Guidance, short guides to current HTML, CSS and browser APIs, before page code is written. Use when writing or changing HTML, CSS or client-side JavaScript in src/app or src/components (layout, forms, dialogs and popovers, loading speed, accessibility). Not for imports, the database, search, tests or tooling.
---

# Modern Web Guidance

About 200 short guides from the Chrome, Edge, Firefox and MDN teams on what browsers now do natively: container queries, the Popover API, anchor positioning, view transitions, form validation, loading speed. A model's habits come from older code, so it reaches for JavaScript or a library where the browser has a built-in. Look a guide up before writing the code, not after. The [frontend guide](../../../docs/agents/frontend.md) lists which project rules take precedence.

## Looking a guide up

```sh
npm run -s web:guidance -- search "light dismiss dialog"
npm run -s web:guidance -- retrieve light-dismiss-a-dialog
```

- **Search** with two to five words naming one browser capability or UI part: `"responsive data table"`, not `"table"` (too short) and not `"close the shop menu in React"` (framework and product words find nothing). Two capabilities are two searches.
- **Retrieve** the ids whose description fits, comma-separated. If nothing fits after one rephrase, go on without a guide.
- **Always through the script.** It runs the version pinned in `package.json`, offline, with `DISABLE_TELEMETRY=1`. The package's own instructions say `npx -y modern-web-guidance@latest`: that downloads whatever was published last and sends each search query to Google. `test/web-guidance.test.ts` fails if the script starts reporting.
- The guides are plain HTML, CSS and JavaScript. Carry the browser feature into React; don't drop it because the example isn't JSX.

## What wins when they disagree

1. **shadcn/ui, then ui-sdk, for a component they ship** (decision 89). A guide that builds a dialog, menu, popover, tooltip or select by hand loses to `npx shadcn add <name>`. Don't edit `src/components/ui/` to match a guide: the CLI overwrites it.
2. **`DESIGN.md`** for how something looks and reads: type, colour, spacing, form behaviour. **The transitions.dev skills** (`transitions-dev`, `transitions-polish`, `transitions-pro`) for how it moves.
3. **The guide** for what the project’s [frontend guidance](../../../docs/agents/frontend.md) leaves open: layout mechanics, native HTML and CSS features, loading speed, accessibility details.

When a guide shaped the code, name its id in your report or the PR. The package's own skill asks for a `### Modern Web Guidance` section in every reply; one line is enough here.

## Browser support

Decision 91 sets it. Each guide states its feature's Baseline status; read it before using the feature.

- **The floor** is Safari 16.4, Chrome 111 and Firefox 128, which Tailwind v4 already needs. Safari updates only with iOS, so an older iPhone is the browser most likely to lack a feature.
- **Baseline Widely available:** use it, no fallback.
- **Baseline Newly available:** only as an extra. Without it the player can still do the same thing (search, read stock, reach the shop), less smoothly. Take the guide's fallback, or let the older browser ignore the feature when ignoring it loses nothing.
- **Limited availability, origin trials, single-browser features:** not used. Their guides stay locked; adding a `.mwgrc` to unlock them is Ronny's call.

## Left alone

- `legacy-scan` only when Ronny asks for a sweep of old patterns. It checks about a fifth of the guides and its findings need judging one by one.
- `install`, `update` and `uninstall` never: they write the package's own skill, with the `@latest` commands above, into agent folders. A new version is `bun add -d -E modern-web-guidance@<version>`, then `npm test`.
