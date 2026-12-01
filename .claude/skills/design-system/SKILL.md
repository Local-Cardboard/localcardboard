---
name: design-system
description: How Local Cardboard's design system is built and the rules for using it. Covers where primitives, composites and prototypes live, how variants, className and colour tokens work, and the mistakes lint refuses. Use before building or changing UI in src/app or src/components, choosing a component, or adding one with npx shadcn add.
---

# Design system

The code is the design system: the components in `src/components/ui/` and the tokens in `src/app/globals.css`. Paper boards and `DESIGN.md` describe it, and the code wins where they disagree (decision 131). `DESIGN.md` says what is Decided, In Paper or Not decided. Read a thing's status there before you choose its look.

## Structure

- Primitives are shadcn's components (`base-nova`, on Base UI), one file each in `src/components/ui/`, added with `npx shadcn add <name>` (decision 89). A component shadcn doesn't ship comes from ui-sdk (`@ui-sdk/react/<name>`) and counts as a primitive too.
- Composites are built from primitives for one part of the product, in `src/components/<surface>/`. None exist yet.
- Pages are in `src/app/`. A prototype is a page in `src/app/prototypes/<name>/`.
- Imports go one way. `src/app` imports from `src/components`, and `src/components` imports from `src/components/ui`. Lint (`design-system/one-way-imports`) refuses the reverse.

## Choosing and adding a component

- `src/components/INDEX.md` lists every component, what it is for and when to use its neighbour instead. Read it before you decide that a component doesn't exist.
- One complete assembly of each primitive is its entry in `COMPONENTS` in `test/server-render.test.tsx`. Copy the parts from there.
- When you add a primitive, give it a line in `src/components/INDEX.md` and an entry in `COMPONENTS` in the same change. Lint and `npm test` fail without them.

## Conventions

- A primitive's file is named for what it is, in kebab case (`input-group.tsx`). Its parts carry its name in PascalCase (`InputGroupAddon`) and a matching `data-slot` (`input-group-addon`).
- Each look a primitive allows is a `cva` variant typed with `VariantProps`, so `variant` and `size` take a closed set of values. A new look is a new value in the primitive's file.
- `className` on a primitive places it: margin, width and height, position, flex or grid placement, and the gaps between its children.
- Colours are the Tier 2 tokens in `src/app/globals.css`, used as Tailwind classes such as `bg-card`, `text-muted-foreground` and `border-border-strong`. Each token holds its own light, dark and increased-contrast values. Their roles are in `DESIGN.md`, under "Colour".
- Card names and headings use `font-heading` (Texturina). All other text uses `font-sans` (Commissioner), which `src/app/layout.tsx` sets on `<html>`.
- Radius, sizes, spacing, type sizes and motion are Not decided. Use Tailwind's default steps (`gap-4`, `px-5`) and the radius classes the primitives use, and say in your report that they are placeholders.

## Rules

- No `ButtonBase`, `CommandRoot`, `CommandField`, `CommandItems`, `CommandSection`, `CommandRow`, `DialogBackdrop`, `DialogPopup`, `PopoverPortal`, `PopoverPositioner` or `PopoverPopup` outside `src/app/prototypes/`. Use the styled part that `src/components/INDEX.md` names beside each.
- No look set through `className` on a primitive (`<Button className="rounded-none" />`). Add a `variant` or `size` value in the primitive's file. Lint: `design-system/layout-only-classname`.
- No edit to a primitive's file for one screen. Change that screen's props, placement or children. Edit the file only when every use should change.
- No Radix step (`--sand-11`) or Tailwind palette class (`text-gray-900`) outside `src/app/globals.css`. Use the Tier 2 token for the role. Lint: `design-system/semantic-tokens-only`.
- No `dark:` colour at a call site (`dark:bg-card`). Use a token that changes with the theme, or add one to `src/app/globals.css`. Lint: `design-system/no-theme-overrides`.
- No import from Base UI (`@base-ui/react`), Radix or `cmdk` outside `src/components/ui/`. Use the primitive that wraps it, or add one with `npx shadcn add`. Lint: `design-system/wrapped-libraries`.
- No raw `<button>`, `<input>` or `<textarea>`. Use `Button`, `Input` or `Textarea`. Lint: `design-system/no-rebuilt-primitives`.
- No arbitrary value such as `w-[200px]` or `leading-[1.3]`. Use a step of the theme's scale, or add a token to `src/app/globals.css`. Lint: `design-system/no-raw-values` and `design-gaps/no-arbitrary-values`.
- No `cn` from `@/lib/utils`. Use `import { cn } from "cn"`, as the primitives do.
- No token declared outside `src/app/globals.css`. The exception is `src/app/prototypes/prototype.css`, whose custom properties only the prototypes read.

## Where things live

- The index: `src/components/INDEX.md`.
- Tokens: `src/app/globals.css`. Their status and colour roles: `DESIGN.md`.
- Lint: `oxlint.config.ts`, with outtrue as `design-system` and `oxlint-design-rules.mjs` as `design-gaps` (decision 130). `npm run lint` runs it, and `test/lint-rules.test.ts` holds samples each rule refuses and allows.
- Paper boards: `docs/agents/design.md`.

A change to a component, a token or a rule changes its line here and in `src/components/INDEX.md` in the same change.
