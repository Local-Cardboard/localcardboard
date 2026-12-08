# Skill template

Adapt every path, name and rule to the project. A line that is still true after swapping in another project's name has not been adapted yet.

```md
---
name: design-system
description: How this project's design system is structured, its conventions and its rules. Use when building or changing any UI.
---

# Design system

## Structure

Primitives live in `src/design-system/components`, one file each. Composites live in `src/components/<surface>`.
Imports go one way: pages import composites and composites import primitives.
A composite moves to the primitives once a second surface needs it.

## Conventions

- A primitive is named for what it is: `Card`, with the variant in a prop.
- Variants are typed props with a closed set of values. Add a variant in the component file.
- `className` on a primitive sets placement: margin, size, position and flex or grid placement.
- Tokens are `gray-1` to `gray-12`. Components use the variables made from them, such as `text-primary-foreground`.
- A composable component is used with all of its parts:

<Accordion>
  <AccordionItem>
    <AccordionTrigger>Billing</AccordionTrigger>
    <AccordionPanel>Invoices are sent monthly.</AccordionPanel>
  </AccordionItem>
</Accordion>

## Rules

- No `w-[200px]`. Use the spacing scale, 200px is `w-50`.
- Overlays use `ui/dialog`. No hand-built `fixed inset-0` layers.
- Exceptions: `bg-white` and `bg-black`.

## Where things live

- Index: `src/design-system/INDEX.md`
- Tokens and variables: `src/design-system/styles/tokens.css`
- Lint rules: the `outtrue` package, configured in the Oxlint config and run with `pnpm lint`
```
