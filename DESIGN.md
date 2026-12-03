---
version: alpha
name: "Local Cardboard"
website: "Not live yet"
description: "Second fresh start (Nov 19, 2026). Components come from shadcn/ui, with ui-sdk for what shadcn doesn't ship. Texturina carries card names and headings; Commissioner carries everything else. Colour (In Paper, decision 128) comes from Radix Colors (sand, green, amber, red, black-alpha) and a custom Broadwater Blue scale. The search palette is Decided (preview pane printing picker and stock row In Paper). Everything else is Not decided."
lastUpdated: "2026-12-03"

# Front matter holds only what is decided. A key that is empty is not decided:
# leave it empty until Ronny decides it, and never fill it from a habit or from
# another design system.

typography:
  heading:
    fontFamily: "Texturina"
  text:
    fontFamily: "Commissioner"
  # Search palette type roles (Decided, Ronny, Dec 3, 2026): text-palette-<role>.
  palette-title:
    fontSize: "20px"
    lineHeight: "28px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  palette-input:
    fontSize: "17px"
    lineHeight: "24px"
    fontWeight: 400
    letterSpacing: "0em"
  palette-row:
    fontSize: "17px"
    lineHeight: "24px"
    fontWeight: 400
    letterSpacing: "0em"
  palette-card-title:
    fontSize: "15px"
    lineHeight: "20px"
    fontWeight: 600
    letterSpacing: "-0.01em"
  palette-label:
    fontSize: "15px"
    lineHeight: "20px"
    fontWeight: 500
    letterSpacing: "0em"
  palette-body:
    fontSize: "15px"
    lineHeight: "20px"
    fontWeight: 400
    letterSpacing: "0em"
  palette-label-sm:
    fontSize: "13px"
    lineHeight: "16px"
    fontWeight: 500
    letterSpacing: "0.01em"
  palette-caption:
    fontSize: "13px"
    lineHeight: "16px"
    fontWeight: 400
    letterSpacing: "0em"
  palette-stat:
    fontSize: "24px"
    lineHeight: "32px"
    fontWeight: 600
    letterSpacing: "-0.02em"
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

**Decided (Ronny, Nov 30, 2026): the search palette.** The palette that opens over the screen from the search pill in `/prototypes/landing` is set in stone. Its two steps are refined **In Paper** on page `p-5-0` as **Search Palette** and **Search Palette Printings** (`720 × 576 px` shell, `48 px` header, `396 px` main pane, `324 px` detail pane, `36 px` keyboard-hint footer; resized Dec 3, 2026 so every pane gets `--space-4` padding and every component `--space-2` inside) and brought into `/prototypes/landing`: Step 1 pairs the Cards, Sets and Shops sliding tabs and search list with the printing header and card preview, and selecting a card drills into Step 2's 3-column printing art grid (`In stock` / `No stock` tabs, set/artist filter) beside the local shop stock cards and printing actions. Everything else on the home screen (nav bar, card row, shop cards, footer) is drawn on "Landing · resting" as a starting point and is **Not decided**.

**In Paper, codified in `src/app/globals.css`:** spacing (`--space-0-5` through `--space-12`, 4 px base), corner radii (`--radius-xs` through `--radius-5xl`, 2 px ladder from 2 px to 20 px), search palette container geometry (`--search-palette-width`, `--search-palette-height`, `--search-palette-header-height`, `--search-palette-footer-height`, `--search-palette-main-width`, `--search-palette-detail-width`, `--search-palette-tabs-width`, `--search-palette-tabs-height`, `--search-palette-card-image-width`, `--search-palette-card-image-height`), the card image shape (`--card-aspect-ratio`, 488 / 680, Scryfall's image size; Tailwind `aspect-card`), the search palette's type roles (`--text-palette-*`, `## Typography`), surface elevation and outlines (`--shadow-popover`, split into its edge `--popover-ring` and its drops `--shadow-popover-drop`, `--shadow-card`, `--shadow-card-hover`, `--shadow-primary-action`, `--shadow-kbd`, `--shadow-tab-active`, `--shadow-selected-card` and its drop alone, `--shadow-selected-card-drop`, and `--image-outline`, with measured ring strengths and dark-mode drops), the selected printing's rise and the other tiles' settle (`--selected-card-lift`, `--unselected-card-scale`), a keycap label's letter spacing (`--tracking-kbd`), and the skeleton's wait and pulse (`--skeleton-show-delay`, `--duration-skeleton-pulse`, `--skeleton-pulse-opacity`, `## Motion`). Component restyling outside the search palette and `Kbd` / primary `Button` shadows is still **Not decided**.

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

**Decided (Ronny, Dec 3, 2026): the search palette's type roles.** Inside the search palette, text takes one of nine roles, each a `text-palette-<role>` utility from `src/app/globals.css` that sets size, line height, weight and letter spacing together. Paper has the same tokens, with a single dash before each suffix (`--text-palette-row-line-height`).

| Role | Size / line height | Weight | Letter spacing | For |
| --- | --- | --- | --- | --- |
| `title` | 20 / 28 px | 600 | −0.01em | Preview pane title: printing set, set or shop |
| `input` | 17 / 24 px | 400 | 0 | Search and filter text |
| `row` | 17 / 24 px | 400 | 0 | Result names: card in Texturina, set and shop in Commissioner |
| `card-title` | 15 / 20 px | 600 | −0.01em | Name and price inside a card; prices add `tabular-nums` |
| `label` | 15 / 20 px | 500 | 0 | Buttons, links, the back control |
| `body` | 15 / 20 px | 400 | 0 | Pane metadata, address lines, messages, a row's trailing details, Texturina names in a stock list |
| `label-sm` | 13 / 16 px | 500 | 0.01em | Segmented tabs, group headings, keycaps, stock status |
| `caption` | 13 / 16 px | 400 | 0 | Glance metadata: shop-card details, hint labels, freshness, distance. Never a sentence |
| `stat` | 24 / 32 px | 600 | −0.02em | One headline number; adds `tabular-nums` |

Why these sizes: Commissioner's x-height is 0.496 of its size (Roboto 0.528, Inter 0.546, measured from the font files), so it looks smaller than common UI fonts at the same pixel size. 13, 15 and 17 px give it the same apparent size as Material 3's 12, 14 and 16 px scale in Roboto. Anything read as a sentence is 15 px or larger. Reading slows as the x-height drops below about 0.2° of visual angle (Legge and Bigelow 2011). At a typical desktop viewing distance, 12 px Commissioner is about 0.13° and 15 px about 0.16°. Reaching 0.2° would take about 19 px, more than a dense 396 px palette column carries, so the research sets the direction rather than the number: sentences never go below 15 px. Input text stays above 16 px so iOS Safari doesn't zoom into the field. Line heights stay on the 4 px grid. Commissioner has no optical-size axis, so letter spacing tightens at 20 px and up and opens slightly on small medium-weight labels. Texturina sizes itself through `opsz` and takes none.

The prototype's search palette is set in these roles (Dec 3, 2026), as the **Search Palette Flow** board draws them: a `text-palette-<role>` class on its own elements, the same four tokens in `src/app/prototypes/prototype.css` for the parts that file draws, and `size="palette"` on a `Kbd`, which takes its `label-sm` role through that variant because a page's `className` only places a primitive. Lint (`design-gaps/palette-type-roles`) refuses a size, line-height, letter-spacing or weight class from Tailwind's scale in `src/app/prototypes/search-palette/`. A result row is `--space-10` (40 px) tall: the `row` role's 24 px line inside `--space-2` padding. The preview pane's title is in Commissioner for a set or a shop too.

**Not decided:** sizes, weights, line heights and letter spacing outside the search palette.

## Rules from outside the design

Every screen obeys these:

- Scryfall's images are never cropped, altered, blurred or watermarked, and keep artist and copyright visible ([data sources](docs/agents/data-sources.md)). The one exception is the foil shimmer painted over foil printings in the search palette (decision 156, `## Motion`).
- The site visibly credits MTGJSON and TCGplayer as a condition of using MTGJSON's prices (decision 5). Use [MTGJSON's brand assets](https://mtgjson.com/brand-assets/) unaltered, without implying endorsement.
- Every page's footer carries Wizards' Fan Content notice, word for word: "Local Cardboard is unofficial Fan Content permitted under the Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC." The policy's terms are quoted in the [Scryfall research note](docs/research/scryfall-card-data.md#5-rules-and-etiquette).
- Set and card symbols come from our own copy, never hotlinked from Scryfall ([data sources](docs/agents/data-sources.md)).

## Spacing, Radii, Containers and Surfaces

**In Paper (Dec 1, 2026).** Codified into `src/app/globals.css` from the **Search Palette** and **Search Palette Printings** boards so Paper and code share one token set:

- **Spacing (`--space-0-5` to `--space-12`):** 4 px base (`2, 4, 8, 12, 16, 20, 24, 28, 32, 36, 40, 44, 48 px`), aligned 1:1 with Tailwind's spacing steps (`0.5` through `12`).
- **Radii (`--radius-xs` to `--radius-5xl`):** `2, 4, 6, 8, 10, 12, 14, 16, 20 px` (`rounded-xs` through `rounded-5xl`), with `--radius` set to `0.5rem` (8 px). Keycaps use `rounded-sm` (4 px); compact buttons, shop cards and grid card thumbnails use `rounded-md` (6 px); list rows use `rounded-lg` (8 px); large card previews use `rounded-2xl` (12 px, a real card's corner is about 4.8% of its width); the search palette shell uses `rounded-5xl` (20 px).
- **Search palette containers:** `--search-palette-width` (`45rem`, 720 px), `--search-palette-height` (`36rem`, 576 px), `--search-palette-header-height` (`--space-12`, 48 px), `--search-palette-footer-height` (`--space-9`, 36 px), `--search-palette-main-width` (`24.75rem`, 396 px), `--search-palette-detail-width` (`20.25rem`, 324 px), `--search-palette-tabs-width` × `--search-palette-tabs-height` (`14rem` × `--space-7`, 224 × 28 px), and the preview card `--search-palette-card-image-width` × `--search-palette-card-image-height` (`16.5rem` × `23rem`, 264 × 368 px; Paper's `--card-detail-image-*`).
- **Elevation and outlines:** `--shadow-popover` (composed from its edge, `--popover-ring`, and its drops, `--shadow-popover-drop`, which the search palette draws on separate layers), `--shadow-card`, `--shadow-card-hover`, `--shadow-primary-action`, `--shadow-kbd`, `--shadow-tab-active`, `--shadow-selected-card` (all exposed as Tailwind `shadow-*` utilities) and `--image-outline` (1 px inset `10%` pure black in light mode, `10%` pure white in dark mode). Ring strengths are measured (Ronny, Dec 3, 2026: the first values were near invisible). Each raised surface's 1 px ring must render at least as visibly as the border it replaces, measured as CIELAB lightness difference (ΔL*) against the surface behind it: light `--shadow-card` and `--shadow-popover` rings are 15% black (ΔL* 13.3 on `--popover`, at least `--border`'s 12.6), the hover ring 19% (16.9, at least `--border-default`'s 16.5). Dark mode does not collapse to a faint white ring: 9% white measured ΔL* 10.2, about half of dark `--border-default` (17.4). As in GitHub's Primer and Radix Themes, dark rings are 16-17% white (22% on hover, Primer's floating ring is ΔL* 23.6) and black drops stay at 50-70%. In dark mode a raised surface must also be lighter than what it sits on, so the search palette's detail pane uses `--surface-sunken` (identical to `--muted` in light mode, near-black in dark), never `--muted`, which turns lighter than the cards on it. Raised surfaces draw their edge with the shadow's translucent 1 px ring, never a solid border. Keyboard focus (`:focus-visible`) is an outline, not a shadow: `outline-2 outline-offset-2 outline-ring` (2 px `--ring`, 2 px clear gap). An outline stays visible in Windows high-contrast mode, which removes box shadows, and its gap is transparent on any surface. Every control in the search palette draws it. A selected printing has no gap ring (Ronny, Dec 3, 2026; in dark mode its shadow's own 18% white edge is the ring above, listed before the drop so the drop never covers it): it rises by `--selected-card-lift` (4 px) with `--shadow-selected-card`, and every other card scales to `--unselected-card-scale` (94%). A click moves it over `--duration-fast` with `--ease-smooth-out`; arrow keys and reduced motion change it instantly, because keyboard browsing must never lag behind the key. Hovering never selects a printing: on a pointer that can hover it only shows `--shadow-selected-card-drop`, the selected shadow's drop without its edge, the rise or the settle, so a pointer crossing the grid never sets every tile moving and never marks a second tile with the selection's edge. A click selects and animates; keyboard focus selects instantly. Under `prefers-contrast: more` the rings take the stronger `--border`, `--border-default` and `--border-strong` colours (solid there, since visibility beats blending), and the selected printing gains a `--border-strong` ring. Forced colours (Windows high contrast) remove every box shadow, so `src/app/globals.css` gives the `shadow-popover`, `shadow-card`, `shadow-card-hover` and `shadow-kbd` utilities a 1 px `CanvasText` outline and `shadow-tab-active` and `shadow-selected-card` a 2 px `Highlight` outline, inset. It skips a focused element, so a keyboard focus outline still shows. It matches the bare utility only: a surface that reads a shadow token through `var()` or behind a variant (`hover:shadow-card-hover`) adds the same outline itself, as the search palette's surfaces do in `src/app/prototypes/prototype.css`. Forced colours repaint backgrounds too, so the selected result row, marked by its `--accent` fill, takes the `Highlight` outline there as well.

## Motion

**Not decided outside the search palette.** Ronny asked (Dec 1, 2026) for the search palette's animations to be tokenized on transitions.dev's motion-token scale. The scale lives in `src/app/globals.css`. Paper has no motion tokens, so it is not mirrored there.

- **Durations:** `--duration-stagger` (40 ms), `--duration-micro` (80), `--duration-quick` (150), `--duration-fast` (250), `--duration-medium` (350), `--duration-slow` (400), `--duration-very-slow` (500).
- **Easings:** `--ease-smooth-out` (surface open and close, slide, resize), `--ease-in-out`, `--ease-out`, `--ease-linear`, `--ease-bounce`, `--ease-bounce-strong`.
- **Distances, scales, blur:** `--distance-micro` to `--distance-large` (4, 6, 8, 12, 30 px), `--scale-large` to `--scale-tiny` (0.96, 0.97, 0.98, 0.99), and `--blur-small` to `--blur-large` (2, 3, 8 px).

Pick a token by what the motion does, never by the nearest number. A close is quicker than its open: a modal or dropdown opens in `--duration-fast` and closes in `--duration-quick`. The entrance carries the distance and the exit drops it. Overshoot is for entrances only. Stagger steps by `--duration-stagger`. The search takeover's own beats (`--search-takeover-*` in `src/app/prototypes/prototype.css`) alias the scale or, where no scale token fits, name the value for its job. The takeover's WAAPI clock reads them, so retiming a token retimes the CSS and the clock together. The resting bar is 40 px tall on a wide screen and the palette's header `--search-palette-header-height` (48 px): closed, the header's content and the Advanced button sit centred in the bar, half the difference up (`--search-takeover-header-rise`), and they settle into the header's centre on the body's drop. Reduced motion skips the settle.

**Skeletons (Paper board "Printings step · states and loading", Dec 3, 2026).** A skeleton is the real component's box with its content left out: tiles at `--card-aspect-ratio`, and bars sized to the line-height box of the text they stand for, so nothing shifts when the content arrives. Show one only after `--skeleton-show-delay` (400 ms). Its children pulse from 1 to `--skeleton-pulse-opacity` (0.5) and back, each way over `--duration-skeleton-pulse` (1000 ms) with `--ease-in-out`, repeating until the content arrives, and the content crossfades in over `--duration-slow` with `--ease-in-out` and `--blur-small`. Reduced motion drops the pulse and the blur. A list that refilters keeps its previous results until the new ones arrive, with no skeleton. The printing grid's loading tiles wait and pulse this way (`[data-takeover="printing-skeleton"]` in `src/app/prototypes/prototype.css`); the content's crossfade is not built yet.

**Foil shimmer (Decided, Ronny, Dec 2, 2026).** A printing that comes only in foil or etched finishes wears transitions-pro's organic shimmer, painted over its image in the printing grid and the Step 1 card preview (decision 156). A warped colour band sweeps diagonally across the card on a 3 s ease-out loop and colour-dodges the art beneath (`--shimmer-band-blend`), and an edge beam lights the card's edge where the band passes. `FoilShimmer` and `ShimmerWarpFilter` in `src/app/prototypes/search-palette/printings-view.tsx` render it, and its knobs are the `--shimmer-*` tokens in `src/app/prototypes/prototype.css`, at the recipe's values except the band's strength. The recipe tunes its band for a plain grey tile, and over card art Ronny could barely see it (Dec 2, 2026), so the band's colours are four times the recipe's and `--shimmer-opacity` (0.75) brings them to three. No scale duration runs a loop, so `--shimmer-dur` (3000 ms) names its own. The sweep keeps the recipe's `--ease-out`, although the scale lists `--ease-linear` for a shimmer. Each card sets `--shimmer-radius` to its own corner radius and `--shimmer-scale` to its width over the recipe's 142 px tile. Under reduced motion the sweep holds still at `--shimmer-still-position`, with the band across the card's middle, so a foil card keeps its cue.

## Known gaps

Colour (Radix Colors with the Broadwater Blue scale: light, dark and increased-contrast tokens; decision 128), plus the spacing, radius, search-palette container and surface tokens above, are **In Paper** and wired into `src/app/globals.css`, not **Decided**. The search palette is **Decided** (`## Components`), with its two-step printing picker and stock pane **In Paper**. Everything else is **Not decided**: dark-mode illustrated logo marks, type sizes and weights outside the search palette, icons, motion outside the search palette (`## Motion`), general component restyling, the rest of the home screen and every other screen.
