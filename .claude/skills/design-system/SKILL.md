---
name: design-system
description: How to choose and change Local Cardboard's UI components and tokens, and the design judgment lint can't check. Use before building or changing UI or its motion in src/app or src/components, choosing a component, or adding one with npx shadcn add.
---

# Design system

The code is the design system: the primitives in `src/components/ui/` and the tokens in `src/app/globals.css`. When they disagree, the code wins over `DESIGN.md`, and `DESIGN.md` wins over Paper (decision 131). Lint (`npm run lint`) refuses the mechanical mistakes and its messages name the fix. This skill holds the judgment lint can't make.

## Before you choose a look

- Read the thing's status in `DESIGN.md`. Build with **Decided**, use **In Paper** and say so in your report, and ask Ronny about **Not decided**. Never fill a gap from a habit, another design system or the old code.
- Read `src/components/INDEX.md` before you decide a component doesn't exist. Copy a primitive's parts from its entry in `COMPONENTS` in `test/server-render.test.tsx`.
- Outside the search palette, keep the placeholder look the primitives carry until Ronny decides one.

## Judgment lint can't make

- **Stock status.** Use the success tokens for in stock and the warning tokens for low stock or caution. Out of stock uses the neutral outlined `out-of-stock-*` tokens, never red, so a player with red-green colour-vision deficiency still tells the two apart. Red is for errors and destructive actions only. A status hue never decorates.
- **Surfaces in dark mode.** A pane that holds raised cards uses `bg-surface-sunken`, never `bg-muted`, because `--muted` turns lighter than `--card` in dark mode.
- **Fonts.** Texturina (`font-heading`) is for card names and headings. Commissioner (`font-sans`) is for shop names, search syntax and everything else.
- **Selection.** A pointer click animates a selection. Arrow keys, keyboard focus and reduced motion change it instantly, because keyboard browsing must never lag behind the key. Hover never selects.
- **Motion.** Pick a motion token by what the motion does, never by the nearest number. A close is quicker than its open.
- **Scryfall images.** Never crop, alter or watermark one. The foil shimmer on foil-only printings is the one exception (decision 156).

## Changing a primitive

- A look for one screen is a new `variant` or `size` value that leaves the default unchanged, or a change of props, placement or children at the call site.
- Change an existing look in `src/components/ui/` only when every use on every screen should change. Check each caller first.
- A new primitive comes from `npx shadcn add <name>` (decision 89). Add its row in `src/components/INDEX.md` and its entry in `COMPONENTS` in the same change.
- A new token goes in `src/app/globals.css`. Record its status in `DESIGN.md` and mirror it in Paper in the same change.
