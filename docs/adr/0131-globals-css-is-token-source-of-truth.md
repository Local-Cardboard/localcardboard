---
status: accepted
date: Nov 25, 2026
---

# src/app/globals.css is the single source of truth for executable design tokens

`src/app/globals.css` is canonical for executable design tokens, `DESIGN.md` is the status and rules record, and Paper file `01M7VPWFBX6VAVTZSGFEAP44JT` is the visual workshop. When a colour, spacing, radius, or typography token changes in `src/app/globals.css`, the same PR updates `DESIGN.md` and mirrors the token name and sRGB value or px equivalent into Paper so future sketches match code. When Paper and code disagree on an executable token, `src/app/globals.css` wins.

**Why:**

- Ronny chose this split on Nov 25, 2026 while settling the design-system pilot plan.
- Paper cannot represent every token the site executes (`docs/agents/design.md`, "Paper's limits"). Its tokens are px-only, so rem and unitless line heights must be written in words. It has no saved text styles, so typography roles split into separate tokens. Its fonts come from Google Fonts builds, so Commissioner lacks tabular figures on boards. It has no Display P3 overrides or `prefers-contrast: more` cascade blocks, which already live in `src/app/globals.css` (decision 128).
- Automated checks run against `src/app/globals.css`, not Paper. `test/color-tokens.test.ts` parses `src/app/globals.css` directly to enforce WCAG 2.1 AA, APCA floors, border ordering, and Display P3 precedence, and `oxlint.config.ts` validates classes against the theme in `src/app/globals.css` (decision 130).
- Naming `src/app/globals.css` as canonical removes the split authority where `DESIGN.md` said Paper won every disagreement even though code already held tokens Paper cannot store.

**Considered options:**

- Rejected: keeping Paper as the canonical source of truth. Paper cannot store Display P3 values, `prefers-contrast: more` overrides, rem units, bundled text styles, or self-hosted font files, so code had to diverge from Paper anyway.
- Rejected: retiring Paper completely. Visual exploration and screen sketches still happen faster in Paper, and mirroring spacing, radius, and typography scalar tokens into `01M7VPWFBX6VAVTZSGFEAP44JT` keeps sketches aligned with code without making Paper the executable authority.
- Rejected: storing tokens in a separate JSON file and generating CSS from it. Adding a build step and a new token format adds indirection when Tailwind CSS 4, `test/color-tokens.test.ts`, and outtrue already read `src/app/globals.css` directly.

The costs:

- Token updates require syncing two mirrors after editing `src/app/globals.css`: status and rules in `DESIGN.md`, and sRGB or px equivalents in Paper `01M7VPWFBX6VAVTZSGFEAP44JT`.
- Paper sketches still show Google Fonts' Commissioner build without tabular digits and approximate rem values in px, so browser verification remains the proof for typography and layout behaviour.
