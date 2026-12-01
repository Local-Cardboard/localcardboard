---
status: accepted
date: Nov 19, 2026
---

# shadcn/ui's components join ui-sdk, and one shadcn theme drives both

shadcn/ui is set up with its CLI's defaults (`shadcn init --defaults`, version 4.23.0, style `base-nova` on Base UI): `components.json`, its theme in `src/app/globals.css`, and its components copied into `src/components/ui/` with `npx shadcn add`, each importing `cn` from the `cn` package. A page takes a component from shadcn first, and from ui-sdk only for one shadcn doesn't ship. ui-sdk's default look (`@ui-sdk/core/web.css`) is not loaded: a ui-sdk component arrives unstyled and is styled with the same shadcn theme, so one theme and the `.dark` class drive both kits. The design-system lint (outtrue, decision 130) counts `src/components/ui/` as the design system's primitives and leaves the folder's classes alone, since the CLI writes arbitrary values there (`rounded-[min(var(--radius-md),10px)]`) that the pages using it may not. It checks only that each file there has its line in `src/components/INDEX.md`. Knip counts each file in `src/components/ui/` as an entry, so a component no page uses yet stays.

**Why:** Ronny scrapped the first fresh start's design system on Nov 19, 2026, after browsing shadcn: building from its components suits him better than drawing each component from scratch. He kept ui-sdk because shadcn makes it too. The new Paper file, "Local Cardboard – Fresh start v2", keeps only the fonts.

**Considered options:**

- Rejected: removing ui-sdk. Ronny wanted it kept.
- Rejected: loading ui-sdk's default look with its `--ui-*` variables pointed at shadcn's. It styles parts by `data-slot` name, and shadcn's components use the same names (`input-group`, `combobox-content`, `combobox-item`), so it fills in every property shadcn's classes leave unset.
- Rejected: holding shadcn's own component source to the design-system lint. Every edit to pass it would drift from the CLI's copy, and `npx shadcn add` would overwrite it.
- Not chosen: the Radix base. The CLI's default is Base UI, and nothing on the site needs Radix.

The costs:

- Two kits ship the same parts (a Button in each). The rule above, shadcn first, decides which one a page uses.
- A component copied in is ours to update: `npx shadcn add <name> --overwrite` replaces local edits.
- A ui-sdk component starts with no look at all; its first use styles it from the Paper board.

**Changes:**

- Nov 20, 2026, narrowed: ui-sdk's default look is no longer loaded. Measured in Chromium on shadcn's combobox with it loaded: the input group gained 10px side padding, the popup a border and 4px padding, each item grew from 28px to 30px, and typed text took the muted colour. Without it every size matched shadcn's classes.
- Nov 25, 2026, decision 130: outtrue is the design-system lint in `@shadcn/lint`'s place, and leaves `src/components/ui/` alone as `@shadcn/lint` did.
- Nov 30, 2026: `cn` comes from the `cn` package everywhere. `src/app/layout.tsx` was the last file to import the re-export in `src/lib/utils.ts` that `shadcn init` wrote, and that file is deleted. The lint now checks each file in `src/components/ui/` against the component index (decision 130).
