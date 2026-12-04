---
name: better-design-system
description: Builds and reviews a component library so agents use it correctly. Covers structure, naming, props, tokens, the index, rules and lint.
---

# Agent-first design system

This skill holds the rules that make a design system usable by an agent without guessing. Apply them when building a system, adding a component or auditing an existing one.

Keep the project's folders, names and tokens. A deliberate and consistent convention is a preference and not a finding. The same thing done two ways within the project is a finding.

## Read the system before touching it

Before changing or suggesting anything, learn how this project's system is built. Read, in this order:

1. `AGENTS.md`, `CLAUDE.md` and any rules, docs or skill for the design system, including a component index if there is one.
2. The component folders: which levels exist, where each lives and how files are named.
3. Three or four components in full, including one simple primitive, one composable component and one composite, to see how props, variants and `className` are handled.
4. The tokens: where they are defined, which are raw values and which are semantic and how the styling library reads them.
5. The lint config and any design system rules already in it.
6. Two or three screens that use the components, to see how they are imported, composed and overridden in practice.

Then say in a few lines what you found: the levels, the naming pattern, the token setup, what is documented and what is enforced. Every later suggestion follows the conventions found here. If the project has no system yet, say so and ask which of these it wants before creating any.

## Code is the source of truth

The component code is the system. Figma files, docs sites and screenshots are copies and every copy drifts. Where a copy disagrees with the code, the code wins and the copy gets fixed or deleted.

## Two levels, one direction

Primitives are generic building blocks such as `Button`, `Card` and `Input`, and they know nothing about the product. Composites are built from primitives for one part of the product, such as `PricingCard`. Each level has its own folder, so a file's location says what it is.

Imports go one way. A composite imports primitives and a primitive never imports a composite. A component moves down to the primitives once a second screen needs it.

## Name primitives for what they are

An agent asked for a card searches for a card. Name a primitive for what it is and keep the variant and the page out of the name: `Card`, not `PricingCardPro`. A specific name is fine on a composite built from the primitive.

## Variants are typed props

Every design decision a component allows is a prop with a closed set of values, such as `variant?: "primary" | "secondary" | "ghost"`. The types are the rules an agent reads first, so a decision missing from them gets improvised.

## className places, props restyle

On a primitive, `className` sets where it sits: margin, width and height, position and flex or grid placement. Anything that changes how the component looks is a prop or a new variant in the component file.

Where the styling library supports it, enforce this in the types by declaring which style properties a component accepts.

## Document every part of a composable component

A component assembled from parts, such as `Accordion` with `AccordionItem`, `AccordionTrigger` and `AccordionPanel`, exports every part and the project's skill shows one complete assembly. Agents leave parts out when the only example is partial.

## Raw tokens, semantic variables

Tokens hold values and say nothing about use: `gray-1` to `gray-12`. Variables point at tokens and say when to use them: `text-primary-foreground`, `text-secondary-foreground`. Components reference variables. Do the same for spacing, radius and shadow where the value is a design decision.

Leave some room. A system so strict that every exception needs a new variable gets bypassed.

## Three layers of documentation

Docs change in the same pull request as the code they describe. Use three layers:

1. A short index in `AGENTS.md`: where the system lives, the non-negotiable rules and one line per component.
2. The project's own design system skill: how the system is structured, its conventions and its rules. The `setup-design-system` skill writes it.
3. Lint for whatever keeps breaking.

A docs site that shows every component with each variant and state is an optional fourth layer.

Templates for the index are in [docs.md](docs.md).

Update the docs as part of every change to the system, without being asked. A change to a component, a token or a rule also updates its line in the index, the project's skill and every rule that names it. A rename or a removal updates each place the old name appears.

## One index lists every component

One file lists every component by category with a one-line description and its import path. Read it before deciding a component does not exist. Never decide that from memory.

## Say when not to use a component

Where two components overlap, the index line of each says when to pick its neighbour instead: "Use `Select` for a short fixed list, `Combobox` once the list needs search." This prevents more drift than a full props table.

## Rules name the mistake and the replacement

Write one rule per line as "not X, use Y" with the allowed exceptions listed. "Avoid custom styling" gets enforced literally and flags everything. "No `w-[200px]`, use the spacing scale, 200px is `w-50`" flags one thing and fixes it.

Add rules yourself, without being asked. When you are corrected on something the rules do not cover, or catch yourself making the same mistake a second time, write the rule in the project's skill as part of the same change. Say in your reply which rule you added.

## Lint what keeps breaking

A written rule is a suggestion and a lint rule is a gate. Move a rule into lint once it has been broken twice. Every lint message names the replacement so the fix lands in the same run.

The `outtrue` package has twenty-four Oxlint rules for this. Three are the base: hardcoded values, restyling through `className` and imports that go up a level. The rest cover rebuilt primitives, primitives duplicated outside the system, wrapped libraries imported directly, the index, composition, variant types, boolean variant props, raw tokens, per-theme colour overrides, deprecations, naming, shorthands, template-literal class names, icon button labels, imports between surfaces, reach-in selectors, unknown tokens, `className` that goes nowhere, `!important`, inline styles and export style. In this project, the `design-gaps` plugin adds five more: other arbitrary values, classes Tailwind can't generate, `<style>` elements, runtime-built `className` on a component and type-scale classes on search palette text. Setup, options and adoption in an existing codebase are in [lint.md](lint.md).

## Change the use, not the definition

For a change to one screen, use props, placement and composition. Edit a primitive's file only when every use of it should change.

When asking for or describing a change, name the component and its path, point at an existing use to copy and list what changes: "header padding to 24, keep the rest."

## Before you finish

| Detection | Fix |
| --- | --- |
| A primitive named after a page or a variant | Rename it for what it is and move the variant into a prop |
| A primitive importing from the composites or the pages | Pass the data through props or move the file up a level |
| Colour, padding, radius or type classes passed to a primitive's `className` | A prop or a new variant |
| A hex colour or an arbitrary length such as `w-[200px]` | The token or the step on the scale |
| A component missing from the index | Add its line |
| A changed component, token or rule whose docs still describe the old one | Update its index line, the project's skill and every rule that names it |
| Two overlapping components with no "when not to use" in the index | Add the neighbour and the cutoff to each line |
| No design system skill for the project, or one that describes the old system | Run the `setup-design-system` skill |
| A correction or a repeated mistake the rules do not cover | Add the rule in the same change and say so |
| A rule phrased as "avoid" or "prefer" | "Not X, use Y" with exceptions |
| A rule broken twice | A lint rule whose message names the fix |
