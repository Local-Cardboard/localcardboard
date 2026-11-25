---
status: accepted
date: Nov 25, 2026
---

# Colour tokens come from Radix Colors and a custom Broadwater Blue scale

The site's colour primitives come from `@radix-ui/colors` 3.0.0 (`sand`, `green`, `amber`, `red` and `black-alpha`, imported light-before-dark in `src/app/globals.css`) plus one custom 12-step Broadwater Blue scale (`--broadwater-1` to `--broadwater-12`, generated with WorkOS's `generateRadixColors` for light seed `#086EA6` on `#FFFFFF` and dark seed `#08486E` on `#111110`), each with an sRGB fallback first and a Display P3 override inside `@supports (color: color(display-p3 1 1 1))` and `@media (color-gamut: p3)`. Components read only the Tier 2 semantic tokens mapped in `:root`, `.dark` and `@media (prefers-contrast: more)` and bridged through `@theme inline`, so no component file references a scale step directly. Sev's five brand colours (`#FFE7C5`, `#007F51`, `#FBB040`, `#08486E`, `#542403`) guide the choice of scales and steps rather than pinning exact hex values. Paper holds the sRGB Light and `--dark-*` Dark primitives and semantic tokens that are in use (`DESIGN.md`, "Colour"); Display P3 and increased-contrast overrides live in `src/app/globals.css`.

**Why:**

- Compared side by side with Ronny on Nov 25, 2026, against the earlier 46 hand-tuned OKLCH primitives, a pure stock Radix palette and a fully custom Radix palette. Radix's calibrated 12-step perceptual curves, step-role contracts and Display P3 overrides gave cleaner surfaces and more vibrant accents while keeping Local Cardboard's Broadwater Blue identity.
- Treating Sev's five brand colours as a visual guide rather than fixed hex pins lets every interactive and status pairing stay cohesive and pass contrast checks across light, dark and increased-contrast modes.
- `test/color-tokens.test.ts` parses `src/app/globals.css` and its imported Radix CSS files directly and guards import order, dark P3 precedence, 12-step sRGB/P3 completeness, `@theme inline` resolution, 24 WCAG 2.1 AA pairs and 23 APCA floors across all four modes, border hierarchy ordering and 15° OKLCH hue separation between `--primary` and status fills.

**Considered options:**

- Rejected: keeping the 46 hand-tuned OKLCH primitives. They lacked Display P3 overrides and a shared 12-step role scale, requiring manual re-tuning whenever a new surface, border or hover state was needed.
- Rejected: stock Radix scales only (`sand` with Radix `blue`, `green`, `amber` and `red` on canonical step 9). Radix `blue` (`#0090FF`) lost Broadwater Blue's petrol-navy character, and canonical step-9 fills failed 17 of 48 WCAG 2.1 AA checks across light and dark modes.
- Rejected: generating custom Radix scales for every neutral and status hue. Radix's palette composition guidance pairs stock neutral and status scales with custom brand scales; maintaining custom neutral and status ramps added churn without improving on Radix's `sand`, `green`, `amber` and `red`.

The costs:

- `@radix-ui/colors` is added as a CSS-only dependency in `package.json`, and the custom `--broadwater-1` to `--broadwater-12` block is maintained by hand in `src/app/globals.css` whenever its seeds change.
- Dark `--broadwater-9` is `#8ED6FF` rather than the dark seed `#08486E`, because `generateRadixColors` keeps a seed as step 9 only when its OKLab distance × 100 from step 1 (`#111110`) is at least 25.
- Dark `--muted-foreground` on `--muted` (`--sand-11` on `--sand-4`) clears WCAG 2.1 AA at 6.86:1 but measures APCA Lc -57.4 (Radix guarantees step-11 Lc 60 only on step 2), so that single pair is held to WCAG only in `test/color-tokens.test.ts`.
