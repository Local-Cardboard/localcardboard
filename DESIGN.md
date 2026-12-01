---
version: alpha
name: "Local Cardboard"
website: "Not live yet"
description: "Second fresh start (Nov 19, 2026). Components come from shadcn/ui, with ui-sdk for what shadcn doesn't ship. Texturina carries card names and headings; Commissioner carries everything else. Colour (In Paper, decision 128) comes from Radix Colors (sand, green, amber, red, black-alpha) and a custom Broadwater Blue scale. The search palette is Decided (preview pane printing picker and stock row In Paper). Everything else is Not decided."
lastUpdated: "2026-12-01"

# Front matter holds only what is decided. A key that is empty is not decided:
# leave it empty until Ronny decides it, and never fill it from a habit or from
# another design system.

typography:
  heading:
    fontFamily: "Texturina"
  text:
    fontFamily: "Commissioner"
---

# Design

The look of Local Cardboard, as far as it is decided. This file records status and rules so a builder can check what is decided, what is still in Paper, and what is not decided. How a Paper board is made and reviewed is in `docs/agents/design.md`.

**Read the status of a thing before you use it.** Three words, used the same way throughout:

- **Decided:** Ronny agreed to it. Build with it.
- **In Paper:** it is on a board and in the file's tokens, and this file copies it faithfully. Ronny may still adjust it. Use it, and say in your report that you did.
- **Not decided:** nobody has chosen. Ask Ronny; never fill the gap from a habit, another design system, or the old code.

**Executable tokens live in `src/app/globals.css` (decision 131).** `src/app/globals.css` is canonical for executable design tokens, this file records status and rules, and Paper file "Local Cardboard – Fresh start v2" (`01M7VPWFBX6VAVTZSGFEAP44JT`; `docs/agents/design.md`, "The file") is the visual workshop where spacing, radius, and typography tokens are mirrored for sketches. A PR that changes tokens in `src/app/globals.css` updates this file and Paper too. When code and Paper disagree on an executable token, `src/app/globals.css` wins.

## The second fresh start

**Decided (Ronny, Nov 19, 2026).** The first fresh start's design system is scrapped: its palette and colour roles, type scale, spacing steps, corner radii, icon rules, the button and the optical-alignment picks. Only the fonts carry over. The old Paper file, "Local Cardboard – Fresh start", is left as it was; take nothing else from it. The scrapped `DESIGN.md` is in git at commit `90ae8df`, for history only.

## Components

**Decided (Ronny, Nov 19, 2026; decision 89).** A page takes a component from shadcn/ui first (`npx shadcn add <name>`, copied into `src/components/ui/`), and from ui-sdk (`@ui-sdk/react`) only for one shadcn doesn't ship. One shadcn theme in `src/app/globals.css` styles both kits. ui-sdk's own default look is not loaded, because it restyled shadcn's components; a ui-sdk component is styled from its board.

**In Paper, not yet restyled:** the Search bar board holds shadcn's default search bar (`combobox` in an `input-group`, the list anchored to the whole bar) in three states: idle, typing with the list open, and no results. Card names in the list are in Texturina. The file's colour tokens are synced to the Radix + Broadwater set (`## Colour`); its `--radius` token (`10px`) is still shadcn's default placeholder.

**Decided (Ronny, Nov 30, 2026): the search palette.** The 720 px palette that opens over the screen from the search pill in `/prototypes/landing` is set in stone. Paper's "Landing · search open" board draws it at 1440 px: the search text with a clear button and advanced search at its right, the Cards, Sets and Shops scope, the result list with the highlighted row, the card preview pane and the keyboard hints. Inside the card preview pane, the printing picker and stock row are still being refined **In Paper** on page `p-5-0` (carousel with dots, artist credit, grouped printing picker with search, and single-row stock count; three "Grouped picker" open-state directions await Ronny's pick). Everything else on the home screen (nav bar, card row, shop cards, footer) is drawn on "Landing · resting" as a starting point and is **Not decided**.

**Not decided:** component restyling, radius, sizes and spacing. `src/app/globals.css` carries the colour tokens (`## Colour`); every radius, size and gap in it and in `src/components/ui/` is still a placeholder, not a design.

## Colour

**In Paper (Nov 25, 2026; decision 128).** The colours come from Radix Colors (`@radix-ui/colors` 3.0.0): its stock `sand`, `green`, `amber`, `red` and `black-alpha` scales, plus one custom 12-step Broadwater Blue scale. `src/app/globals.css` imports the stock files and declares the custom scale; components read only the Tier 2 tokens below. Paper holds the 53 used sRGB primitives (with `-dark-` in dark primitive names, since Paper has one flat token list per file) and all 90 Tier 2 tokens (45 Light and 45 `--dark-*` Dark); Display P3 and `prefers-contrast: more` overrides live in `src/app/globals.css`. None of it is **Decided** yet.

### Sev's brand colours guide the palette

Sev's five brand colours choose the scales and steps; they are not pinned as exact hex values.

| Colour | Hex | What it guides |
| --- | --- | --- |
| Chess Ivory | `#FFE7C5` | The warm neutral: `sand`, Radix's yellow-tinted gray |
| Dark Emerald | `#007F51` | In stock: `green`, with `--green-11` (`#218358`) as the light solid fill |
| Mandarin Sorbet | `#FBB040` | Low stock and caution: `amber`, with `--amber-9` (`#FFC53D`) as the solid fill |
| Broadwater Blue | `#08486E` | The dark seed of the custom `broadwater` scale, the interactive blue |
| Conker Brown | `#542403` | Ink on amber: `--amber-12` (`#4F3422`) |

Radix pairs `sand` naturally with `amber`, and its natural gray for a blue accent is `slate` ("Composing a palette"). `sand` stays for Chess Ivory's warmth; the blue is kept apart from the status hues, at least 15° of OKLCH hue from each.

### Scales

- **Stock Radix scales:** each light file is imported before its `-dark` file, so `.dark` wins the cascade, and each ships its own Display P3 overrides. `black-alpha` has no dark file and gives the overlay scrim.
- **Broadwater Blue (`--broadwater-1` to `--broadwater-12`):** generated with WorkOS's `generateRadixColors`, the code behind Radix's custom palette tool ("Custom palettes"), against `@radix-ui/colors` 3.0.0. Light seed `#086EA6` on `#FFFFFF`; dark seed `#08486E` on `#111110` (`--sand-1` dark). The generator keeps a seed as step 9 only when it sits at least 25 (OKLab distance × 100) from the scale's step 1; the dark seed sits closer, so dark step 9 is the scale's own `#8ED6FF`. Light: `#FAFDFF`, `#F2FAFF`, `#E3F5FF`, `#D4EEFF`, `#C2E4FF`, `#ADD7F8`, `#92C6EF`, `#67B0E5`, `#086EA6`, `#006097`, `#0F71A9`, `#183E59`. Dark: `#06121B`, `#0B1B26`, `#052941`, `#003757`, `#02446A`, `#0C547E`, `#156597`, `#177AB6`, `#8ED6FF`, `#82CCFF`, `#79C3FB`, `#C8EEFF`.
- **Display P3:** every step of every scale has an sRGB hex first and a `color(display-p3 …)` override after it, inside `@supports (color: color(display-p3 1 1 1))` and `@media (color-gamut: p3)`. A browser or screen without P3 keeps the hex. The values below are the sRGB ones.

### Tier 2 semantic tokens (Light and Dark)

Each token is a Radix "mutable alias" ("Aliasing"): one name, mapped to a step per appearance, by the step's use in "Understanding the scale". `@theme inline` in `src/app/globals.css` exposes each as a Tailwind colour under the same name as before, so no file in `src/components/ui/` changed.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--background` | `--sand-2` (`#F9F9F8`) | `--sand-1` (`#111110`) | Page canvas |
| `--foreground` | `--sand-12` (`#21201C`) | `--sand-12` (`#EEEEEC`) | Primary ink |
| `--card` / `--card-foreground` | `--sand-1` (`#FDFDFC`) / `--sand-12` | `--sand-2` (`#191918`) / `--sand-12` | Raised card surface and ink |
| `--popover` / `--popover-foreground` | `--sand-1` (`#FDFDFC`) / `--sand-12` | `--sand-3` (`#222221`) / `--sand-12` | Popover, dialog and drawer surface and ink |
| `--secondary` / `--secondary-foreground` | `--sand-3` (`#F1F0EF`) / `--sand-12` | `--sand-4` (`#2A2A28`) / `--sand-12` | Secondary control fill and ink |
| `--muted` / `--muted-foreground` | `--sand-3` (`#F1F0EF`) / `--sand-11` (`#63635E`) | `--sand-4` (`#2A2A28`) / `--sand-11` (`#B5B3AD`) | Muted well and secondary text |
| `--surface-sunken` | `--sand-3` (`#F1F0EF`) | `#0B0B0A` | Recessed input and well surface |
| `--overlay-scrim` | `--black-a8` (60% black) | `--black-a11` (90% black) | Modal and drawer backdrop |
| `--logo-ink` | `var(--foreground)` | `var(--foreground)` | Monochrome title wordmark ink |
| `--border` / `--separator` | `--sand-6` (`#DAD9D6`) | `--sand-6` (`#3B3A37`) | Subtle container borders and hairlines (separate roles) |
| `--border-default` | `--sand-7` (`#CFCECA`) | `--sand-7` (`#494844`) | Standard component border |
| `--border-strong` / `--input` | `--sand-9` (`#8D8D86`) | `--sand-10` (`#7C7B74`) | Strong 3:1+ UI borders and input outlines |
| `--ring` | `--sand-12` (`#21201C`) | `--sand-12` (`#EEEEEC`) | Shared comic-ink keyboard focus ring |
| `--primary` / `--primary-foreground` | `--broadwater-9` (`#086EA6`) / `#FFFFFF` | `--broadwater-9` (`#8ED6FF`) / `#0F2433` | Primary action fill and ink |
| `--primary-hover` | `--broadwater-10` (`#006097`) | `--broadwater-10` (`#82CCFF`) | Primary action opaque hover fill |
| `--link` | `--broadwater-11` (`#0F71A9`) | `--broadwater-11` (`#79C3FB`) | Text link ink |
| `--accent` / `--accent-foreground` | `--broadwater-4` (`#D4EEFF`) / `--broadwater-12` (`#183E59`) | `--broadwater-5` (`#02446A`) / `--sand-12` | Highlighted list row fill and ink |
| `--accent-border` | `--broadwater-9` (`#086EA6`) | `--broadwater-11` (`#79C3FB`) | 3:1+ inset ring on keyboard-highlighted rows |
| `--destructive` | `--red-12` (`#641723`) | `--red-12` (`#FFD1D9`) | Destructive label ink and light `aria-invalid` border |
| `--destructive-subtle` / `-hover` | `--red-3` (`#FEEBEC`) / `--red-4` (`#FFDBDC`) | `--red-3` (`#3B1219`) / `--red-4` (`#500F1C`) | Opaque subtle destructive button and alert fills |
| `--danger-solid` / `-foreground` | `--red-11` (`#CE2C31`) / `#FFFFFF` | `--red-8` (`#B54548`) / `#FFFFFF` | Solid critical error and danger fill |
| `--danger-border` | `--red-8` (`#EB8E90`) | `--red-8` (`#B54548`) | Danger container border and dark `aria-invalid` border |
| `--success` / `--success-foreground` | `--green-11` (`#218358`) / `#FFFFFF` | `--green-8` (`#2F7C57`) / `#FFFFFF` | Solid in-stock badge fill and ink |
| `--success-subtle` / `-border` / `-text` | `--green-3` / `--green-8` / `--green-12` | `--green-3` / `--green-7` / `--green-11` | Subtle in-stock banner surface, border and text |
| `--warning` / `--warning-foreground` | `--amber-9` (`#FFC53D`) / `--amber-12` (`#4F3422`) | `--amber-9` (`#FFC53D`) / `--sand-1` (`#111110`) | Solid low-stock and warning fill and ink |
| `--warning-subtle` / `-border` / `-text` | `--amber-3` / `--amber-8` / `--amber-12` | `--amber-3` / `--amber-7` / `--amber-12` | Subtle low-stock and caution surface, border and text |
| `--out-of-stock-bg` / `-border` / `-text` | `--sand-2` / `--sand-7` / `--sand-11` | `--sand-2` / `--sand-7` / `--sand-11` | Neutral outlined out-of-stock pill |

### Increased contrast (`prefers-contrast: more`)

Each appearance keeps its border hierarchy strictly ordered by contrast against `--card` (`--border` = `--separator` < `--border-default` < `--border-strong` = `--input`), and every border clears 3:1:

- **Light:** `--primary` -> `--broadwater-10`, `--primary-hover` and `--link` -> `--broadwater-12`, `--muted-foreground` -> `--sand-12`, `--border` and `--separator` -> `--sand-9`, `--border-default` -> `--sand-10`, `--border-strong` and `--input` -> `--sand-11`.
- **Dark:** `--primary` and `--link` -> `--broadwater-12`, `--primary-hover` -> `#FFFFFF`, `--muted-foreground` -> `--sand-12`, `--border` and `--separator` -> `--sand-9`, `--border-default` -> `--sand-10`, `--border-strong` and `--input` -> `--sand-11`.

### What the test holds

`test/color-tokens.test.ts` reads `src/app/globals.css` and each Radix file it imports, follows every `var()` as the cascade does, and fails when:

- a light Radix file is imported after its dark one, or a dark step loses to a light one on a P3 screen;
- a scale lacks one of its twelve steps, or a step lacks its P3 override or sRGB fallback;
- a `--color-*` token in `@theme inline` doesn't resolve to an sRGB colour in light, dark and both increased-contrast modes;
- any of 24 text and control pairs falls below WCAG 2.1 AA (4.5:1 for text, 3:1 for a control's outline or focus ring) in any of those four modes;
- body text falls below APCA Lc 75, any other label, link, button, badge or banner below Lc 60 (aside from the dark `--muted-foreground` on `--muted` exception below), or a ring or outline below Lc 30;
- the border hierarchy loses its order;
- `--success`, `--warning` or `--danger-solid` comes within 15° of OKLCH hue of `--primary`.

**Known exception:** dark `--muted-foreground` on `--muted` (`--sand-11` on `--sand-4`) is 6.86:1 by WCAG but Lc -57.4 by APCA. Radix guarantees step 11 text Lc 60 only on step 2 of its scale, and `--muted` is step 4, so that pair is held to WCAG only.

### Rules for using colour

- **Status hues are never decorative.** Green means in stock, amber means low stock or caution, and red means errors or destructive actions only.
- **Out of stock stays neutral and outlined.** Never colour out-of-stock red; red stays reserved for errors, and neutral outlined styling separates in-stock from out-of-stock under red-green colour-vision deficiency.
- **Card symbols stay Scryfall's own colours.** Never tint card symbols to match the UI palette.
- **Opaque states and shared focus rings.** Buttons and inputs use opaque hover, disabled and destructive surfaces rather than alpha overlays over dark backgrounds. Invalid controls show a border-only red state (`--destructive` light, `--danger-border` dark) so the shared comic-ink `--ring` focus indicator stays visible on keyboard Tab. Keyboard-highlighted list rows in `combobox` and `command` carry an inset `1px` `--accent-border` ring.
- **Components read Tier 2 tokens only.** Never a scale step such as `--sand-11` or `--broadwater-9` in a component.
- **Logo artwork in dark mode is Not decided.** `--logo-ink` handles the monochrome title wordmark; dark-mode versions of the illustrated card and face marks wait on Sev.

## Typography

**Decided (Ronny, Nov 17, 2026; kept Nov 19, 2026).** Two families, no third:

1. **Texturina** (`--font-heading`): card names and headings only, meaning page titles and section headings. Leave optical sizing on (`font-optical-sizing: auto`): its size axis, 12 to 72, adjusts the letters to each size.
2. **Commissioner** (`--font-sans`): everything else, shop names and search syntax included.

The Paper file's two font tokens have the same names as shadcn's theme variables, so a board's font is the code's font.

**In code.** `src/app/layout.tsx` self-hosts Commissioner 1.012 with `next/font/local` from `src/app/fonts/commissioner-1.012-latin-ext.woff2`, rebuilt by `src/tools/build-commissioner-woff2.py`. The file carries `wght` 400 to 700, OpenType `tnum` tabular digits, and Latin and Latin-Ext glyphs, and `next/font/local` sets `adjustFontFallback: "Arial"`. Texturina loads from `next/font/google` with its `opsz` axis, and `src/app/layout.tsx` sets `--font-sans` and `--font-heading` on `<html>`. The page sets `font-synthesis: none` and antialiased smoothing once in `src/app/globals.css`.

**Not decided:** sizes, weights, line heights and letter spacing.

## Rules from outside the design

Every screen obeys these:

- Scryfall's images are never cropped, altered, blurred or watermarked, and keep artist and copyright visible ([data sources](docs/agents/data-sources.md)).
- The site visibly credits MTGJSON and TCGplayer as a condition of using MTGJSON's prices (decision 5). Use [MTGJSON's brand assets](https://mtgjson.com/brand-assets/) unaltered, without implying endorsement.
- Every page's footer carries Wizards' Fan Content notice, word for word: "Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC." The policy's terms are quoted in the [Scryfall research note](docs/research/scryfall-card-data.md#5-rules-and-etiquette).
- Set and card symbols come from our own copy, never hotlinked from Scryfall ([data sources](docs/agents/data-sources.md)).

## Known gaps

Colour (Radix Colors with the Broadwater Blue scale: light, dark and increased-contrast tokens; decision 128) is **In Paper** and wired into `src/app/globals.css`, not **Decided**. The search palette is **Decided** (`## Components`), with its preview pane's printing picker and stock row still **In Paper**. Everything else is **Not decided**: dark-mode illustrated logo marks, type sizes and weights, spacing, layout, corners (`--radius`), elevation, icons, motion, component restyling, the rest of the home screen and every other screen.
