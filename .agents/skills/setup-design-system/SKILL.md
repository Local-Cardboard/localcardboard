---
name: setup-design-system
description: Writes or updates the project's own design system skill, so agents build UI in this project's structure, conventions and rules. Use when a project has a design system with no skill for it, or the skill no longer matches the code.
---

# Set up a design system skill

A project's design system skill tells every later agent how this system works, so UI gets built in the project's conventions on the first try. This skill writes that file from the code.

## Read the system first

Read, in this order:

1. `AGENTS.md`, `CLAUDE.md` and any rules, docs or skill for the design system, including a component index if there is one.
2. The component folders: which levels exist, where each lives and how files are named.
3. Three or four components in full, including one simple primitive, one composable component and one composite, to see how props, variants and `className` are handled.
4. The tokens: where they are defined, which are raw values and which are semantic and how the styling library reads them.
5. The lint config and any design system rules already in it.
6. Two or three screens that use the components, to see how they are imported, composed and overridden in practice.

Done when you can state the levels, the naming pattern, the token setup, what is documented and what is enforced. If the project has no design system yet, say so and stop. The `better-design-system` skill builds one.

## Write the skill

Put it where the project's agent loads skills from, for example `.claude/skills/design-system/SKILL.md`. If the project already has one, update it in place.

It holds four things, each in the project's own paths and names:

1. Structure: the levels, the folder for each and the direction imports go.
2. Conventions: how components are named, how variants are typed, what `className` may carry and how tokens and variables are named. Show one complete assembly of each composable component.
3. Rules: one per line as "not X, use Y", with the exceptions listed.
4. Where the index, the tokens and the lint config live.

Every line describes a choice this project made. Keep the file short enough to read in full. The template is in [template.md](template.md).

## Point at it

Add one line to the design system section of `AGENTS.md`, naming the skill and when to read it: "Read the `design-system` skill before building any UI."

## Keep it current

A change to a component, a token or a rule updates the skill in the same change. When you are corrected on something the skill does not cover, add the rule and say in your reply which one you added.

## Before you finish

| Detection | Fix |
| --- | --- |
| A line that would be true of any design system | Rewrite it with this project's path or name, or delete it |
| A path, component or token the repository does not have | Correct it against the code |
| A rule phrased as "avoid" or "prefer" | "Not X, use Y" with exceptions |
| A composable component with no full example | Add one complete assembly |
| No line in `AGENTS.md` that names the skill | Add it |
