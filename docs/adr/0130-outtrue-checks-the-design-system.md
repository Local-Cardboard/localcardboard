---
status: accepted
date: Nov 25, 2026
---

# outtrue checks the design system in @shadcn/lint's place

outtrue 0.2.0, Jakub Krehel's Oxlint plugin, checks the site's Tailwind classes and its use of components, in `@shadcn/lint`'s place. It runs as the `design-system` JS plugin in `oxlint.config.ts`, with its `recommended` rules listed by name plus `semantic-tokens-only`, `no-inline-style` and `no-theme-overrides`, over everything outside `src/components/ui` (shadcn's own source, decision 89). `wrapped-libraries` lists `cmdk`, which `src/components/ui/command.tsx` wraps, beside outtrue's own list. Inside `src/components/ui`, only `index-in-sync` runs: each file there is named in the component index, `src/components/INDEX.md`, and each row there still has its file. `settings["design-system"].primitives` names `src/components/ui` and `@ui-sdk/react/`, so a page's `className` on a shadcn or ui-sdk component only places it, and `one-way-imports` orders `src/components/ui` below `src/components` below `src/app`. What `@shadcn/lint` caught and outtrue doesn't is caught by four rules of our own, the `design-gaps` plugin in `oxlint-design-rules.mjs`: `no-arbitrary-values` (an arbitrary value or property that isn't a px or rem length or a colour, which `no-raw-values` reports), `no-unknown-classes` (a class Tailwind can't generate from `src/app/globals.css`, asked of Tailwind's own design system), `no-style-elements` and `require-static-classes` (a `className` on a design-system component built at runtime). Every error names its fix. `test/lint-rules.test.ts` holds samples of the rules, refused and allowed, and checks that `src/components/ui` is left out. It has no sample of `index-in-sync`. That rule counts a file named anywhere in the index and checks only the last part of a row's path, so `test/server-render.test.tsx` holds the stricter check: each file has one row of its own, ending with its full import path. The two skills written for outtrue, `better-design-system` and `setup-design-system`, are in `.claude/skills/`, and `setup-design-system` wrote this project's own, `design-system`; `better-design-system`'s rule list covers outtrue 0.2.0's twenty-four rules and the four `design-gaps` ones.

**Why:**

- Ronny chose it on Nov 25, 2026, after reading Krehel's "Building an agent-first design system": its rules and its two skills follow one structure (primitives, composites, an index, one-way imports) that he wants the design system built in.
- Linting the same samples with both, outtrue let through arbitrary values other than px, rem and colours (`w-[calc(100%-1rem)]`, `leading-[1.3]`, `w-[var(--panel)]`), unknown classes (`rounded-huge`), `<style>` elements and a runtime-built `className` on a component (`cn("mt-4", tone)`). The `design-gaps` rules close each, and leave to outtrue what it already reports, so no class is reported twice.
- outtrue adds `layout-only-classname` from the start, the job `@shadcn/lint`'s `no-restyle` was waiting to do, and `no-rebuilt-primitives`, which turns a raw `<button>` into "Use Button".

**Considered options:**

- Rejected: keeping `@shadcn/lint`. It works, but its `no-restyle` needed a contract written per component before it checked anything, and the skills Ronny wants to work from are written for outtrue.
- Rejected: running both. Two linters reporting the same raw value twice, in two wordings, is noise for an agent fixing it.
- Rejected: refusing every `style` prop, as `@shadcn/lint`'s `no-inline-styles` did. outtrue's `no-inline-style` refuses a fixed value and keeps `style` for one computed at runtime, such as a width that follows a drag.

The costs:

- `no-unknown-classes` calls Tailwind's `__unstable__loadDesignSystem` (`@tailwindcss/node`, added at the installed Tailwind's 4.3.5), which Tailwind can change in any release. It loads `src/app/globals.css` once per run, in about 50 ms.
- outtrue and `oxlint-design-rules.mjs` read the primitives folder and the theme from the run's working folder, so `test/lint.ts` links both at the root of its temporary folder.
- A forwarded `className` (the caller's own prop) passes `require-static-classes`; `@shadcn/lint` refused it. The caller's classes are checked where the caller is used.
- outtrue 0.2.0 was published the day it was added. The skills as Interfaces published them listed twenty rules; their lists were brought up to the package's twenty-four and this project's four by hand, so an outtrue upgrade needs them checked again.

**Changes:**

- Nov 25, 2026: deleted `src/app/prototypes` and removed its lint exclusion; `src/components/ui` is the only excluded folder.
- Nov 30, 2026: turned on `index-in-sync` over `src/components/ui` against the new `src/components/INDEX.md`, and `no-theme-overrides`, which outtrue's `recommended` leaves off; added `cmdk` to `wrapped-libraries`. Checked by deleting an index row and adding a row for a missing file: Oxlint refused both. `test/server-render.test.tsx` checks each file's own row, since `index-in-sync` passes a row deleted while the file is still named elsewhere in the index (the independent review of PR #827). `.claude/skills/design-system/SKILL.md` holds the rules these check.
