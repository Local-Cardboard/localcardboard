---
name: design-system
description: How Local Cardboard's design system is built and the rules for using it. Covers where primitives, composites and prototypes live, how variants, className, colour and motion tokens work, and the mistakes lint refuses. Use before building or changing UI or its motion in src/app or src/components, choosing a component, or adding one with npx shadcn add.
---

# Design system

The code is the design system: the components in `src/components/ui/` and the tokens in `src/app/globals.css`. `DESIGN.md` records what is Decided, In Paper or Not decided, and Paper holds the boards. Where Paper and the code disagree on a token, `src/app/globals.css` wins (decision 131). Read a thing's status in `DESIGN.md` before you choose its look.

## Structure

- Primitives are shadcn's components (`base-nova`, on Base UI), one file each in `src/components/ui/`, added with `npx shadcn add <name>` (decision 89). A component shadcn doesn't ship comes from ui-sdk (`@ui-sdk/react/<name>`) and counts as a primitive too.
- Composites are built from primitives for one part of the product, in `src/components/<surface>/`. None exist yet.
- Pages are in `src/app/`. A prototype is a page in `src/app/prototypes/<name>/`.
- Imports go one way. `src/app` imports from `src/components`, and `src/components` imports from `src/components/ui`. A primitive never imports a composite or a page. Lint (`design-system/one-way-imports`) refuses the reverse in `src/components` and `src/app`, but doesn't read `src/components/ui/`.

## Choosing and adding a component

- `src/components/INDEX.md` lists every component, what it is for and when to use its neighbour instead. Read it before you decide that a component doesn't exist.
- One complete assembly of each primitive is its entry in `COMPONENTS` in `test/server-render.test.tsx`. Copy the parts from there.
- When you add a primitive, give it a row in `src/components/INDEX.md` and an entry in `COMPONENTS` in the same change. `npm test` fails without them.

## Conventions

- A primitive's file is named for what it is, in kebab case (`input-group.tsx`). Its parts carry its name in PascalCase (`InputGroupAddon`), and most carry a matching `data-slot` (`input-group-addon`).
- Each look a primitive allows is a `cva` variant typed with `VariantProps`, so `variant` and `size` take a closed set of values.
- `className` on a primitive places it: margin, width and height, position, flex or grid placement, and the gaps between its children.
- Colours are the Tier 2 tokens in `src/app/globals.css`, used as Tailwind classes such as `bg-card`, `text-muted-foreground` and `border-border-strong`. Each token holds its own light, dark and increased-contrast values. Their roles are in `DESIGN.md`, under "Colour".
- Spacing, radii, search-palette containers and surface elevation are codified in `src/app/globals.css` (status **In Paper** in `DESIGN.md`): `--space-0-5` to `--space-12` (4 px base, matching Tailwind `0.5`..`12`), `--radius-xs` to `--radius-5xl` (`rounded-xs` 2 px through `rounded-5xl` 20 px), `--search-palette-*` container dimensions, `--card-aspect-ratio` (`aspect-card`; every box that holds a card image, never `63 / 88` or a typed-in ratio), the search palette's `--text-palette-*` type roles, `--shadow-popover` (its edge `--popover-ring` and drops `--shadow-popover-drop`, for a surface that draws them on separate layers) / `--shadow-card` / `--shadow-card-hover` / `--shadow-primary-action` / `--shadow-kbd` / `--shadow-tab-active` / `--shadow-selected-card` (`shadow-*` utilities), `--selected-card-lift` and `--unselected-card-scale` (a selected printing rises and the others settle; it animates on click only, never on arrow keys), `--tracking-kbd` (`tracking-kbd`, a keycap's label) and `--image-outline`. Use these tokens rather than arbitrary lengths or ad-hoc shadows. In the search palette, keyboard focus is `focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`, never a shadow: Windows high-contrast mode removes shadows. The shadcn primitives still draw focus as a `ring-3` shadow and haven't moved yet. In forced colours, `globals.css` gives the bare `shadow-popover`, `shadow-card`, `shadow-card-hover`, `shadow-kbd`, `shadow-tab-active` and `shadow-selected-card` utilities a system-colour outline, skipping a focused element. A surface that reads one of those tokens through `var()` or behind a variant (`hover:shadow-card-hover`) adds the same outline itself in a `@media (forced-colors: active)` block, as `src/app/prototypes/prototype.css` does.
- Motion values are the transitions.dev scale in `src/app/globals.css` (`--duration-*`, `--ease-*`, `--distance-*`, `--scale-*`, `--blur-*`), and each token's comment names the motions it is for. Choose the token whose comment names the motion you are building. `DESIGN.md`, "Motion", holds the open, close, entrance and stagger rules. A skeleton waits `--skeleton-show-delay` before it shows, pulses with `--duration-skeleton-pulse` and `--skeleton-pulse-opacity`, and is the real component's box with its content left out (`DESIGN.md`, "Skeletons").
- The search palette's own beats are `--search-takeover-*` tokens in `src/app/prototypes/prototype.css` that alias the scale (`--search-takeover-open-dur: var(--duration-fast)`). A value no scale token is for gets a token there, named for its job (`--search-takeover-spring`, `--search-takeover-press-scale`). The foil shimmer's knobs are the `--shimmer-*` tokens there, from transitions-pro's organic shimmer recipe (`DESIGN.md`, "Motion").
- JavaScript motion reads its timing from those tokens as each run starts. `readTakeoverMotion` in `src/app/prototypes/search-palette/palette.tsx` does this for the takeover's WAAPI clock, through `readCssNum` and `readBezierVar`. Point it at a token that holds a value or a `var()`: `getComputedStyle` returns a `calc()` token unevaluated, so add base tokens up in JavaScript.
- Card names and headings use `font-heading` (Texturina). All other text uses `font-sans` (Commissioner), which `src/app/layout.tsx` sets on `<html>`.
- Text inside the search palette takes a `text-palette-<role>` utility (`title`, `input`, `row`, `card-title`, `label`, `body`, `label-sm`, `caption`, `stat`), which sets size, line height, weight and letter spacing together. Each role's use is in `DESIGN.md`, "Typography".
- Type sizes, general component restyling and motion outside the search palette are Not decided in `DESIGN.md`. Keep the placeholders the primitives already carry, and ask Ronny before you choose one for a screen.

## Rules

- No `ButtonBase`, `CommandRoot`, `CommandField`, `CommandItems`, `CommandSection`, `CommandRow`, `DialogBackdrop`, `DialogPopup`, `PopoverPortal`, `PopoverPositioner` or `PopoverPopup` outside `src/app/prototypes/`. Use the styled part that its row in `src/components/INDEX.md` names: `Button`, the `Command` parts, one `DialogContent` or one `PopoverContent`.
- No look set through `className` on a primitive (`<Button className="rounded-none" />`). Use a `variant` or `size` value. Lint: `design-system/layout-only-classname`.
- No change to an existing look of a primitive for one screen. Add a `variant` or `size` value that leaves the default as it is, or change that screen's props, placement or children. Change an existing look only when every use should change.
- No Radix step (`--sand-11`) or Tailwind palette class (`text-gray-900`) outside `src/app/globals.css`. Use the Tier 2 token for the role. Lint: `design-system/semantic-tokens-only` refuses a palette class, and `design-gaps/no-arbitrary-values` a class such as `text-[var(--sand-11)]`.
- No `dark:` colour at a call site (`dark:bg-card`). Use a token that changes with the theme, or add one to `src/app/globals.css`. Lint: `design-system/no-theme-overrides`.
- No import from Base UI (`@base-ui/react`), Radix or `cmdk` outside `src/components/ui/`. Use the primitive that wraps it, or add one with `npx shadcn add`. A type-only import is allowed. Lint: `design-system/wrapped-libraries`.
- No raw `<button>`, `<input>` or `<textarea>`. Use `Button`, `Input` or `Textarea`. An `<input>` of type `hidden` or `file` is allowed. Lint: `design-system/no-rebuilt-primitives`.
- No `text-xs`, `text-sm`, `text-base`, `leading-*`, `tracking-*` or literal `font-size` on search palette text. Use its `text-palette-<role>` utility. Colour classes and `font-heading` (card names) and `tabular-nums` (prices and counts) may sit beside it; no other type class. No lint checks this yet.
- No arbitrary value such as `w-[200px]` or `leading-[1.3]`. Use a step of the theme's scale, or add a token to `src/app/globals.css`. Lint: `design-system/no-raw-values` and `design-gaps/no-arbitrary-values`.
- No literal duration, easing curve, travel distance, pre-scale or blur in the search palette's `transition`, `animation`, `@keyframes` or `element.animate()` timing. Use a motion token, a `--search-takeover-*` token or a `--shimmer-*` token. Resting and placement values are allowed: `0ms`, `scale(1)`, `translateY(0)`, `blur(0)` and a centring `translate(-50%, -50%)`. No lint checks this; the Motion score workflow (`.github/workflows/transitions-agent.yml`) comments a motion score on each PR.
- No `cn` from `@/lib/utils` (which no longer exists) or straight from the `cn` package. Use `import { cn } from "@/lib/cn"`, which knows the `text-palette-*` roles are font sizes: the package's own `cn` reads them as colours and drops the colour class beside them. `components.json` points `npx shadcn add` there. A new `--text-palette-*` role goes in `PALETTE_TYPE_ROLES` there too (`test/cn.test.ts` checks).
- No token declared outside `src/app/globals.css`. The exception is `src/app/prototypes/prototype.css`, whose custom properties only the prototypes read, until LCB-270 settles them.

## Where things live

- The index: `src/components/INDEX.md`.
- Tokens: `src/app/globals.css`. Their status, colour roles and motion rules: `DESIGN.md`.
- Lint: `oxlint.config.ts`, with outtrue as `design-system` and `oxlint-design-rules.mjs` as `design-gaps` (decision 130). `npm run lint` runs it, and `test/lint-rules.test.ts` holds samples each rule refuses and allows.
- Paper boards: `docs/agents/design.md`.

A change to a component, a token or a rule changes its line here and in `src/components/INDEX.md` in the same change.
