---
status: accepted
date: Nov 19, 2026
---

# Tailwind CSS styles the site, with ui-sdk's components and @shadcn/lint checking them

The site is styled with Tailwind CSS 4, set up the way Next.js documents it: `@tailwindcss/postcss` in `postcss.config.mjs` and `@import "tailwindcss"` in `src/app/globals.css`. Components come from ui-sdk (`@ui-sdk/react`, with `@ui-sdk/core`), unstyled, under a declared `ui-sdk` layer for the CSS their behaviours add. `@shadcn/lint` checks the Tailwind classes in everything outside two folders: `src/components/ui`, shadcn's own source as its CLI writes it (decision 89), and `src/app/prototypes`, throwaway pages that try motion and layout before the design system has tokens for them. Its rules `no-raw-colors`, `no-arbitrary-values`, `no-inline-styles`, `no-unknown-classes` and `require-static-classes` are on from the start, while the site is a clean slate and nothing fails them. `no-restyle` waits until there are components to write its contracts for. `settings.shadcn.componentImports` names `@ui-sdk/react`, so its components count as the design system's; `test/lint-design.test.ts` checks each rule and that `src/components/ui` is left out. This answers the open question "Styling approach (e.g. Tailwind or plain CSS)" from `docs/architecture.md`.

**Why:** Ronny chose Tailwind on Nov 19, 2026, when setting up ui-sdk and `@shadcn/lint`. `@shadcn/lint` reads Tailwind classes and a Tailwind 4 theme, so without Tailwind it has nothing to check, and design-system rules an agent can verify by running lint were the reason for adding it. `docs/research/design-tools.md` found Tailwind free, documented by Next.js as its first styling option, and installable on this server from prebuilt files, with no compiler.

**Considered options:**

- Rejected: plain CSS with ui-sdk's stylesheet imported in `layout.tsx`. It works, but leaves `@shadcn/lint` with nothing to check.
- Not chosen: shadcn/ui's copied-in components. ui-sdk was picked for components; `@shadcn/lint` does not need shadcn/ui.

The costs:

- ui-sdk is a beta (0.1.0-beta.13, published the day it was added); its API can change between versions.

**Changes:**

- Nov 19, 2026, decision 89: shadcn/ui's components join ui-sdk's, with shadcn's first, and one shadcn theme drives both. The option "Not chosen: shadcn/ui's copied-in components" no longer holds.
- Nov 20, 2026, decision 89: ui-sdk's default look is no longer imported into `globals.css`; it restyled shadcn's components.
- Nov 23, 2026, corrected which folders the lint leaves out: `src/components/ui` (decision 89, Nov 19, 2026) and `src/app/prototypes` (#499, Nov 21, 2026). The `src/dev` exception went with that folder, which #522 removed with the motion inspector on Nov 21, 2026, and `test/lint-design.test.ts` checks the `src/components/ui` one in its place.
