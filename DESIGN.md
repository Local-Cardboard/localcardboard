---
version: alpha
name: "Local Cardboard"
website: "Not live yet"
description: "Second fresh start (Nov 19, 2026). Components come from shadcn/ui, with ui-sdk for what shadcn doesn't ship. Texturina carries card names and headings; Commissioner carries everything else. Everything else is Not decided."
lastUpdated: "2026-11-19"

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

**In Paper, not yet restyled:** the Search bar board holds shadcn's default search bar (`combobox` in an `input-group`, the list anchored to the whole bar) in three states: idle, typing with the list open, and no results. Card names in the list are in Texturina. The file's colour and radius tokens are shadcn's defaults.

**Not decided:** the theme. `globals.css` holds shadcn's default neutral theme until Paper sets one. Every colour, radius, size and gap in it is a placeholder, not a design.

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

## Not design

The shuffle icon in `src/components/search-icon/` stays in the code as the motion inspector's sample on `/motion-test`. It is not part of the design.

## Known gaps

Everything but the fonts and the component source is **Not decided**: colour, light and dark, type sizes, spacing, layout, corners, elevation, icons, motion, brand marks on the site, every component's look and every screen.
