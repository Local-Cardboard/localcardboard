---
version: alpha
name: "Local Cardboard"
website: "Not live yet"
description: "Second fresh start (Nov 19, 2026). Components come from shadcn/ui, with ui-sdk for what shadcn doesn't ship. Texturina carries card names and headings; Commissioner carries everything else. Broadwater Screenprint colour tokens are In Paper. Everything else is Not decided."
lastUpdated: "2026-11-24"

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

The look of Local Cardboard, as far as it is decided. Ronny designs it in Paper; this file records what the boards hold so a builder can use it without opening them. How a board is made and reviewed is `docs/agents/design.md`.

**Read the status of a thing before you use it.** Three words, used the same way throughout:

- **Decided:** Ronny agreed to it. Build with it.
- **In Paper:** it is on a board and in the file's tokens, and this file copies it faithfully. Ronny may still adjust it. Use it, and say in your report that you did.
- **Not decided:** nobody has chosen. Ask Ronny; never fill the gap from a habit, another design system, or the old code.

**The source is Paper**, the file "Local Cardboard – Fresh start v2" (`docs/agents/design.md`, "The file"). A PR that records a changed board changes this file too; when the two disagree, the board is right.

## The second fresh start

**Decided (Ronny, Nov 19, 2026).** The first fresh start's design system is scrapped: its palette and colour roles, type scale, spacing steps, corner radii, icon rules, the button and the optical-alignment picks. Only the fonts carry over. The old Paper file, "Local Cardboard – Fresh start", is left as it was; take nothing else from it. The scrapped `DESIGN.md` is in git at commit `90ae8df`, for history only.

## Components

**Decided (Ronny, Nov 19, 2026; decision 89).** A page takes a component from shadcn/ui first (`npx shadcn add <name>`, copied into `src/components/ui/`), and from ui-sdk (`@ui-sdk/react`) only for one shadcn doesn't ship. One shadcn theme in `src/app/globals.css` styles both kits. ui-sdk's own default look is not loaded, because it restyled shadcn's components; a ui-sdk component is styled from its board.

**In Paper, not yet restyled:** the Search bar board holds shadcn's default search bar (`combobox` in an `input-group`, the list anchored to the whole bar) in three states: idle, typing with the list open, and no results. Card names in the list are in Texturina. The file's colour tokens are now Broadwater Screenprint (`## Colour`); its `--radius` token (`10px`) is still shadcn's default placeholder.

**Not decided:** component restyling, radius, sizes and spacing. `src/app/globals.css` and `src/components/ui/` now carry Broadwater Screenprint's colour tokens (In Paper); every radius, size and gap in them is still a placeholder, not a design.

## Colour

**In Paper (Nov 24, 2026).** Broadwater Screenprint is a two-tier OKLCH colour system built from Sev's five brand colours and monochrome comic-ink logos. All 46 Tier 1 primitives sit inside sRGB with a constant OKLCH hue per ramp. The tokens live in Paper (light tokens under shadcn's CSS names, dark equivalents under `--dark-*`, and Tier 1 primitives below them) and are wired into `src/app/globals.css` and `src/components/ui/`.

### Brand colours (pinned from Sev)

| Colour | Hex | OKLCH | Primitive | Role |
| --- | --- | --- | --- | --- |
| Chess Ivory | `#FFE7C5` | `oklch(0.9389 0.0516 76.56)` | `--amber-100` | Subtle low-stock and warning surface (light); its hue (`76.56°`) tints the neutral ramp |
| Dark Emerald | `#007F51` | `oklch(0.526 0.1201 159.4)` | `--emerald-600` | Solid in-stock fill (light and dark); status only |
| Mandarin Sorbet | `#FBB040` | `oklch(0.8104 0.1499 72.99)` | `--amber-300` | Solid low-stock fill and warning border (light); status only |
| Broadwater Blue | `#08486E` | `oklch(0.3852 0.0873 242.27)` | `--navy-800` | Primary button hover, links and accent text (light); its hue (`242.27°`) seeds the interactive blue ramp |
| Conker Brown | `#542403` | `oklch(0.3235 0.0829 49.42)` | `--brand-conker` | Text ink on Mandarin Sorbet and Chess Ivory warning surfaces (light) |

### Tier 1 primitives

Components never reference Tier 1 primitives directly; they read Tier 2 semantic tokens only.

- **Warm-chalk neutral (`H = 76.56°`, 15 steps):** `--neutral-0` (`#FEFDFC`), `50` (`#F5F3F0`), `100` (`#EDEAE7`), `200` (`#DAD7D3`), `300` (`#BCB9B5`), `400` (`#9D9A96`), `500` (`#817E7A`), `600` (`#676460`), `700` (`#4E4B48`), `750` (`#3E3B38`), `800` (`#2F2D2B`), `850` (`#252421`), `900` (`#1B1917`), `950` (`#0F0E0C`), `975` (`#070605`).
- **Broadwater Blue (`H = 242.27°`, 8 steps):** `--navy-100` (`#DAECFB`), `200` (`#BCDEF9`), `300` (`#96C8EF`), `600` (`#086EA6`), `700` (`#1A5D89`), `800` (`#08486E`), `900` (`#082D45`), `950` (`#01101C`).
- **Dark Emerald (`H = 159.40°`, 7 steps):** `--emerald-100` (`#D5F5E2`), `300` (`#5DC28F`), `600` (`#007F51`), `750` (`#0D5839`), `--emerald-dark-subtle` (`#082718`), `--emerald-dark-border` (`#266446`), `--emerald-dark-text` (`#86E5B2`).
- **Mandarin Sorbet, Chess Ivory and Conker (`H = 72.99°–76.56°` and `49.42°`, 8 steps):** `--amber-100` (`#FFE7C5`), `300` (`#FBB040`), `--amber-dark-subtle` (`#312007`), `--amber-dark-border` (`#785421`), `--amber-dark-solid` (`#EAA94F`), `--amber-dark-text` (`#F8C98C`), `--brand-conker` (`#542403`), `--conker-dark-ink` (`#1F0C03`).
- **Crimson (`H = 24.00°`, 8 steps):** `--crimson-100` (`#FFE5E2`), `200` (`#FFCFCA`), `300` (`#EA8B85`), `600` (`#BC262F`), `750` (`#8D131D`), `--crimson-dark-subtle` (`#361615`), `--crimson-dark-subtle-hover` (`#481E1C`), `--crimson-dark-border` (`#CC5D59`).

### Tier 2 semantic tokens (Light and Dark)

Every semantic token is mapped in `@theme inline` in `src/app/globals.css`. Unused shadcn `--chart-*` and `--sidebar-*` placeholders are removed.

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--background` | `--neutral-50` (`#F5F3F0`) | `--neutral-950` (`#0F0E0C`) | Page canvas |
| `--foreground` | `--neutral-950` (`#0F0E0C`) | `--neutral-50` (`#F5F3F0`) | Primary ink |
| `--card` / `--card-foreground` | `--neutral-0` (`#FEFDFC`) / `--neutral-950` | `--neutral-900` (`#1B1917`) / `--neutral-50` | Raised card surface and ink |
| `--popover` / `--popover-foreground` | `--neutral-0` (`#FEFDFC`) / `--neutral-950` | `--neutral-850` (`#252421`) / `--neutral-50` | Popover, dialog and drawer surface and ink |
| `--secondary` / `--secondary-foreground` | `--neutral-100` (`#EDEAE7`) / `--neutral-950` | `--neutral-800` (`#2F2D2B`) / `--neutral-50` | Secondary control fill and ink |
| `--muted` / `--muted-foreground` | `--neutral-100` (`#EDEAE7`) / `--neutral-700` (`#4E4B48`) | `--neutral-800` (`#2F2D2B`) / `--neutral-300` (`#BCB9B5`) | Muted well (lifted above popover in dark) and secondary text |
| `--surface-sunken` | `--neutral-100` (`#EDEAE7`) | `--neutral-975` (`#070605`) | Recessed input and well surface |
| `--overlay-scrim` | `oklch(0.165 0.0042 76.56 / 0.55)` | `oklch(0.08 0.003 76.56 / 0.72)` | Modal and drawer backdrop |
| `--logo-ink` | `var(--foreground)` (`#0F0E0C`) | `var(--foreground)` (`#F5F3F0`) | Monochrome title wordmark ink |
| `--border` / `--separator` | `--neutral-200` (`#DAD7D3`) | `--neutral-750` (`#3E3B38`) | Subtle container borders and hairlines (separate roles) |
| `--border-default` | `--neutral-300` (`#BCB9B5`) | `--neutral-700` (`#4E4B48`) | Standard component border |
| `--border-strong` / `--input` | `--neutral-600` (`#676460`) | `--neutral-500` (`#817E7A`) | Strong 3:1+ UI borders and input outlines |
| `--ring` | `--neutral-950` (`#0F0E0C`) | `--neutral-50` (`#F5F3F0`) | Shared comic-ink keyboard focus ring |
| `--primary` / `--primary-foreground` | `--navy-600` (`#086EA6`) / `--neutral-0` | `--navy-300` (`#96C8EF`) / `--navy-950` (`#01101C`) | Primary action fill and ink |
| `--primary-hover` | `--navy-800` (`#08486E`) | `--navy-200` (`#BCDEF9`) | Primary action opaque hover fill |
| `--link` | `--navy-800` (`#08486E`) | `--navy-300` (`#96C8EF`) | Text link ink |
| `--accent` / `--accent-foreground` | `--navy-200` (`#BCDEF9`) / `--navy-800` (`#08486E`) | `--navy-700` (`#1A5D89`) / `--neutral-50` | Highlighted list row fill and ink |
| `--accent-border` | `--navy-600` (`#086EA6`) | `--navy-300` (`#96C8EF`) | 3:1+ inset ring on keyboard-highlighted rows |
| `--destructive` | `--crimson-750` (`#8D131D`) | `--crimson-200` (`#FFCFCA`) | Destructive label ink and light `aria-invalid` border |
| `--destructive-subtle` / `-hover` | `--crimson-100` (`#FFE5E2`) / `--crimson-200` (`#FFCFCA`) | `--crimson-dark-subtle` (`#361615`) / `-hover` (`#481E1C`) | Opaque subtle destructive button and alert fills |
| `--danger-solid` / `-foreground` | `--crimson-600` (`#BC262F`) / `--neutral-0` | `--crimson-600` (`#BC262F`) / `--neutral-0` | Solid critical error and danger fill |
| `--danger-border` | `--crimson-300` (`#EA8B85`) | `--crimson-dark-border` (`#CC5D59`) | Danger container border and dark `aria-invalid` border |
| `--success` / `--success-foreground` | `--emerald-600` (`#007F51`) / `--neutral-0` | `--emerald-600` (`#007F51`) / `--neutral-0` | Solid in-stock badge fill and ink |
| `--success-subtle` / `-border` / `-text` | `--emerald-100` / `--emerald-300` / `--emerald-750` | `--emerald-dark-subtle` / `-border` / `-text` | Subtle in-stock banner surface, border and text |
| `--warning` / `--warning-foreground` | `--amber-300` (`#FBB040`) / `--brand-conker` (`#542403`) | `--amber-dark-solid` (`#EAA94F`) / `--conker-dark-ink` (`#1F0C03`) | Solid low-stock and warning fill and ink |
| `--warning-subtle` / `-border` / `-text` | `--amber-100` (`#FFE7C5`) / `--amber-300` / `--brand-conker` | `--amber-dark-subtle` / `-border` / `-text` | Subtle low-stock and caution surface, border and text |
| `--out-of-stock-bg` / `-border` / `-text` | `--neutral-50` / `--neutral-300` / `--neutral-700` | `--neutral-900` / `--neutral-700` / `--neutral-300` | Neutral outlined out-of-stock pill |

### Increased contrast (`prefers-contrast: more`)

Each appearance keeps its border hierarchy ordered (`--border === --separator <= --border-default <= --border-strong === --input`):

- **Light:** `--primary` -> `--navy-800`, `--primary-hover` and `--link` -> `--navy-900`, `--muted-foreground` -> `--neutral-900`, `--border` and `--separator` -> `--neutral-600`, `--border-default` -> `--neutral-700`, `--border-strong` and `--input` -> `--neutral-800`.
- **Dark:** `--primary` and `--link` -> `--navy-200`, `--primary-hover` -> `--navy-100`, `--muted-foreground` -> `--neutral-100`, `--border` and `--separator` -> `--neutral-500`, `--border-default` -> `--neutral-400`, `--border-strong` and `--input` -> `--neutral-300`.

### Rules for using colour

- **Status hues are never decorative.** Dark Emerald means in stock, Mandarin Sorbet / Chess Ivory / Conker Brown mean low stock or caution, and Crimson means errors or destructive actions only.
- **Out of stock stays neutral and outlined.** Never colour out-of-stock red; red stays reserved for errors, and neutral outlined styling separates in-stock from out-of-stock under red-green colour-vision deficiency.
- **Card symbols stay Scryfall's own colours.** Never tint card symbols to match the UI palette.
- **Opaque states and shared focus rings.** Buttons and inputs use opaque hover, disabled and destructive surfaces rather than alpha overlays over dark backgrounds. Invalid controls show a border-only crimson state (`--destructive` light, `--danger-border` dark) so the shared comic-ink `--ring` focus indicator stays visible on keyboard Tab. Keyboard-highlighted list rows in `combobox` and `command` carry an inset `1px` `--accent-border` ring.
- **Logo artwork in dark mode is Not decided.** `--logo-ink` handles the monochrome title wordmark; dark-mode versions of the illustrated card and face marks wait on Sev.

## Typography

**Decided (Ronny, Nov 17, 2026; kept Nov 19, 2026).** Two families, no third:

1. **Texturina** (`--font-heading`): card names and headings only, meaning page titles and section headings. Leave optical sizing on (`font-optical-sizing: auto`): its size axis, 12 to 72, adjusts the letters to each size.
2. **Commissioner** (`--font-sans`): everything else, shop names and search syntax included.

The Paper file's two font tokens have the same names as shadcn's theme variables, so a board's font is the code's font.

**In code.** `src/app/layout.tsx` loads both with `next/font/google` (Texturina with its `opsz` axis) and sets `--font-sans` and `--font-heading` on `<html>`. The page sets `font-synthesis: none` and antialiased smoothing once, in `globals.css`.

**Known gap.** Google's Commissioner has no tabular digits, so a column of prices won't line up. Commissioner 1.012, the designer's own release, has them; it is not in the repo yet.

**Not decided:** sizes, weights, line heights and letter spacing.

## Rules from outside the design

Every screen obeys these:

- Scryfall's images are never cropped, altered, blurred or watermarked, and keep artist and copyright visible (`AGENTS.md`, "Hard rules").
- The site visibly credits MTGJSON and TCGplayer as a condition of using MTGJSON's prices (decision 5). Use [MTGJSON's brand assets](https://mtgjson.com/brand-assets/) unaltered, without implying endorsement.
- The site carries the Fan Content notice (decision 51).

## Known gaps

Colour (Broadwater Screenprint light, dark and increased-contrast tokens) is **In Paper** and wired into `src/app/globals.css`, not yet **Decided**. Everything else is **Not decided**: dark-mode illustrated logo marks, type sizes and weights, spacing, layout, corners (`--radius`), elevation, icons, motion, component restyling and every screen.
