---
status: accepted
date: Nov 19, 2026
---

# shadcn/ui's components join ui-sdk, and one shadcn theme drives both

shadcn/ui is set up with its CLI's defaults (`shadcn init --defaults`, version 4.23.0, style `base-nova` on Base UI): `components.json`, its theme in `src/app/globals.css`, `cn` in `src/lib/utils.ts`, and its components copied into `src/components/ui/` with `npx shadcn add`. A page takes a component from shadcn first, and from ui-sdk only for one shadcn doesn't ship. ui-sdk's default look reads its own `--ui-*` colours and follows the device's mode with `light-dark()`; `globals.css` points those variables at shadcn's (`--ui-background: var(--background)` and the rest), so the `.dark` class and one theme drive both kits. `@shadcn/lint` counts `@/components/ui/` as the design system's and leaves `src/components/ui/` itself alone, since the CLI writes arbitrary values there (`rounded-[min(var(--radius-md),10px)]`) that the pages using it may not. Knip counts each file in `src/components/ui/` as an entry, so a component no page uses yet stays.

**Why:** Ronny scrapped the first fresh start's design system on Nov 19, 2026, after browsing shadcn: building from its components suits him better than drawing each component from scratch. He kept ui-sdk because shadcn makes it too. The new Paper file, "Local Cardboard – Fresh start v2", keeps only the fonts.

**Considered options:**

- Rejected: removing ui-sdk. Ronny wanted it kept, and nothing conflicts once its variables point at shadcn's.
- Rejected: holding shadcn's own component source to `@shadcn/lint`. Every edit to pass it would drift from the CLI's copy, and `npx shadcn add` would overwrite it.
- Not chosen: the Radix base. The CLI's default is Base UI, and nothing on the site needs Radix.

The costs:

- Two kits ship the same parts (a Button in each). The rule above, shadcn first, decides which one a page uses.
- A component copied in is ours to update: `npx shadcn add <name> --overwrite` replaces local edits.
