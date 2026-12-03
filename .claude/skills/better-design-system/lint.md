# Lint rules

The rules are in the `outtrue` package, an Oxlint JS plugin with twenty-four rules named `design-system/*`. It needs Oxlint 1.92 or later. The class rules read Tailwind class names.

| Rule | Fails on |
| --- | --- |
| `no-raw-values` | px and rem lengths and colours hardcoded in classes, plus colours in JSX attributes and inline `style` |
| `layout-only-classname` | A class on a primitive that is not placement: margin, width and height, position, translate, flex or grid placement, `hidden` and `block`. Classes that arrange its children pass too: `flex`, `gap-*`, `items-*` and `justify-*` |
| `one-way-imports` | An import from a higher level |
| `no-rebuilt-primitives` | A raw `<button>`, `<input>` or `<textarea>` outside the design system, and a hand-built `fixed inset-0` overlay |
| `no-duplicate-primitives` | A component file named like a primitive outside the design system, such as `billing/button.tsx` |
| `wrapped-libraries` | A library the design system wraps, such as Base UI or Radix, imported outside it. A type import passes |
| `index-in-sync` | A primitive file the index does not mention, and an index line whose file is gone |
| `complete-composition` | A composable component used without one of its required parts |
| `closed-variants` | A `variant` or `size` prop on a primitive typed `string` or `number` |
| `semantic-tokens-only` | A raw palette class such as `text-gray-900` outside the design system |
| `no-deprecated` | A component, prop or import path listed in a rename map |
| `primitive-naming` | A primitive file named after a page or a variant, such as `pricing-card-pro` |
| `no-boolean-variants` | A primitive prop such as `isPrimary` or `large` where a `variant` or `size` value belongs |
| `no-theme-overrides` | A colour set for one theme at the call site, such as `dark:bg-gray-900` |
| `prefer-shorthand` | `w-4 h-4`, `h-screen` and a numeric `z-[n]` |
| `no-template-classname` | A `className` built with a template literal |
| `icon-button-label` | A `Button` holding only an icon with no `aria-label` |
| `no-cross-surface-imports` | A composite in one surface folder importing a composite from another |
| `no-reach-in-selectors` | A class on a primitive that styles its insides, such as `[&_svg]:size-4` or `*:rounded-none` |
| `known-tokens` | A colour class with a step the theme does not define, such as `bg-gray-150` |
| `classname-passthrough` | A primitive that takes `className` from its props and never uses it |
| `no-important` | A class with the `!` modifier |
| `no-inline-style` | A fixed string or number in a `style` object. Custom properties, computed values, Motion elements and `next/og` files pass |
| `single-export-default` | A file whose only export is a component not written as `export default function` |

Start with the first three. Turn on each of the others once the project has what it checks: an index, composable components, semantic variables or a rename in progress.

outtrue ships three configs: `base` has the three rules to start with, `recommended` adds twelve more and `all` turns on all twenty-four.

## This project's additions

outtrue leaves four mistakes through that @shadcn/lint caught. Local Cardboard closes them with the `design-gaps` plugin in `oxlint-design-rules.mjs` (decision 130), which also holds the search palette's text to its type roles:

| Rule | Fails on |
| --- | --- |
| `no-arbitrary-values` | Any other arbitrary value or property: `w-[calc(100%-1rem)]`, `leading-[1.3]`, `w-[var(--panel)]`, `[mask-type:luminance]`, a modifier (`bg-card/[0.37]`), a custom property set in place (`[--x:#ff0000]`), and Tailwind 4's shorthand for a CSS variable, with or without a fallback: `w-(--panel)`, `text-(--sand-11)` or `bg-card/(--alpha)`. Any other px or rem length and colour are `no-raw-values`'s |
| `no-unknown-classes` | A class Tailwind can't generate from `src/app/globals.css`, such as `rounded-huge`. `group`, `peer`, their named forms and `dark` pass |
| `no-style-elements` | A `<style>` element |
| `require-static-classes` | A `className` on a design-system component built at runtime: `{tone}`, `{"mt-" + tone}`, `cn("mt-4", tone)`. String literals, conditions between them and the caller's own `className` pass |
| `palette-type-roles` | In `src/app/prototypes/search-palette/`, one part of a type style from Tailwind's scale (`text-sm`, `leading-4`, `tracking-tight`, `font-medium`), a `/leading` modifier on a role (`text-palette-body/6`), an arbitrary weight (`font-[450]`) or an arbitrary font property. A `text-palette-<role>` class, a colour, `font-heading` and `tabular-nums` pass |

`no-arbitrary-values`, `no-unknown-classes` and `palette-type-roles` read classes in a `className` and in `cn()`, `clsx()`, `twMerge()` and `cva()`: in a string, a template literal or a `+` with nothing filled in, a `const` or a const object's property that holds one, and the keys of an object passed to `cn()`, `clsx()` or `twMerge()`.

## Set up

1. Install it with the project's package manager, for example `npm i -D oxlint outtrue`.
2. Register it in the Oxlint config and turn the rules on with the project's paths:

```json
{
  "jsPlugins": [{ "name": "design-system", "specifier": "outtrue" }],
  "rules": {
    "design-system/no-raw-values": "error",
    "design-system/layout-only-classname": [
      "error",
      { "primitives": ["@/design-system/components/"] }
    ],
    "design-system/one-way-imports": [
      "error",
      { "layers": ["src/design-system", "src/components", "src/app"] }
    ]
  }
}
```

3. Run the linter. Done when it either passes or every remaining violation is in the baseline below.

## Options

| Rule | Option | Default |
| --- | --- | --- |
| `no-raw-values` | `functions`: calls whose string arguments are classes | `cn`, `cva`, `clsx`, `twMerge` |
| `no-raw-values` | `spacing`: pixels per step of the spacing scale | `4` |
| `no-raw-values` | `text`: attributes that hold content, where a colour value is not styling | `placeholder`, `alt`, `title`, `aria-label`, `aria-description`, `label`, `value`, `defaultValue` |
| `layout-only-classname` | `primitives`: import path prefixes that mark a primitive | `@/design-system/components/` |
| `layout-only-classname` | `allow`: regular expressions for extra classes to permit | none |
| `one-way-imports` | `layers`: folders ordered lowest first | `src/design-system`, `src/components`, `src/app` |
| `one-way-imports` | `alias`: import prefixes mapped to folders | `@/` to `src/` |
| `no-rebuilt-primitives` | `elements`: tag mapped to the component to use. `tag[type=value]` narrows it and an empty string allows the tag | `button`, `input`, `textarea` and `input[type=checkbox]`, with hidden and file inputs allowed |
| `no-rebuilt-primitives` | `overlay`: the component a `fixed inset-0` layer should be | `Dialog` |
| `index-in-sync` | `index`: the file that lists every component | `src/design-system/INDEX.md` |
| `index-in-sync` | `ignore`: regular expressions for files the index leaves out | tests, stories and `index` files |
| `complete-composition` | `parts`: component mapped to its required parts | none |
| `closed-variants` | `props`: prop names that must be a closed union | `variant`, `size` |
| `semantic-tokens-only` | `scales`: raw palette names | the Tailwind palette |
| `semantic-tokens-only` | `suggest`: raw class mapped to its variable, named in the message | none |
| `no-deprecated` | `components`, `props` and `imports`: old name mapped to new. A prop is keyed `Component.prop` | none |
| `primitive-naming` | `banned`: words a primitive file name can't contain | page, tier and variant words such as `pricing`, `pro`, `large` |
| `no-template-classname` | `compose`: the function the message names for joining classes | `cn` |
| `icon-button-label` | `components`: buttons to check. `icons`: regular expression for icon element names | `Button`, names starting or ending in `Icon` |
| `no-cross-surface-imports` | `surfaces`: folders whose direct children are surfaces | `src/components` |
| `no-cross-surface-imports` | `shared`: surfaces any other may import, such as shared page chrome | none |
| `known-tokens` | `theme`: CSS files that define the `--color-*` tokens | `src/app/globals.css` |
| `known-tokens` | `defaults`: also accept the steps of Tailwind's default palette | `true` |
| `no-important` | `allow`: regular expressions for classes that may use `!`, such as one overriding a third-party inline style | none |
| `no-inline-style` | `allow`: style properties that may hold a fixed value | none |
| `no-inline-style` | `motion`: element roots whose `style` holds animation values. `exempt`: imports that mark a file with no CSS | `motion`, `m` and `next/og` |
| `prefer-shorthand` | `square`, `dvh` and `zIndex`: turn each check off with `false` | `true` |
| `wrapped-libraries` | `libraries`: packages only the design system may import | Base UI, Radix, Headless UI, Ark UI and React Aria Components |
| `no-duplicate-primitives` | `allow`: file names that may repeat a primitive's, lowercase with no dashes | none |
| `no-theme-overrides` | `variants`: theme variants to check | `dark` |
| `no-boolean-variants` | `names`: looks a boolean prop can't be named after, with or without `is` or `has` | variant and size words such as `primary`, `ghost`, `large` |
| rules that tell primitives apart | `primitives`: the folders or import prefixes that hold them | `src/design-system` |
| all twenty-four | `baseline`: violations allowed per file | none |

### Required and optional parts

`complete-composition` reads required parts from `parts`. A part that is not listed is optional. A nested list means any one of them is enough:

```json
{
  "parts": {
    "Accordion": ["AccordionItem", "AccordionTrigger", "AccordionPanel"],
    "Dialog": [["DialogContent", "DialogPopup"]]
  }
}
```

`DialogTitle` is left out, so a dialog without one passes. The rule only checks components imported from the primitives. It skips an element that spreads props, renders `{children}` or has another component as a direct child, since a part may come from there.

`index-in-sync` finds a missing component by looking for the file name, `button` or `Button`, as the label of a list item or inside a code span. A mention in running prose does not count. It finds a removed one only on lines shaped like the index template: `- Button: runs an action. \`ui/button\``.

## Adopt in an existing codebase

Fix what is quick, then grandfather what is left with a baseline so only new violations fail.

1. With the rules on and no baseline, write the current counts to a file:

```sh
npx oxlint -f json . | npx outtrue-baseline > lint/design-system-baseline.json
```

2. Pass each rule its part of that file as the `baseline` option.
3. Run the linter. It passes.

A file over its count fails. A file under its count also fails until the count is lowered, so the baseline only shrinks.

Turn a rule off with an override for folders where it does not apply, such as brand logos with fixed colours for `no-raw-values`.

## Read the results

A rule that flags hundreds of the same thing is describing the system. Many `text-[13px]` flags mean a missing token. Many colour classes on `Button` mean a missing prop or variant. Add the token or the prop and the flags go away together.
