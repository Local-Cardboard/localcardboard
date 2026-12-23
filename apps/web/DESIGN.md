---
version: alpha
name: Local Cardboard
description: Heavy condensed titles, a delicate serif and thin outlines on warm paper. Anything from a shop sits on cream.
omitted:
  - section: spacing
    reason: Tailwind's default spacing scale.
colors:
  ink:
    "0": "#ffffff"
    "50": "#fcfaf7"
    "100": "#f5ede4"
    "150": "#ece7e1"
    "200": "#dfdad2"
    "300": "#cbc3b8"
    "400": "#b9b0a3"
    "500": "#aea599"
    "600": "#685d54"
    "700": "#4d433a"
    "750": "#423831"
    "800": "#2b241d"
    "850": "#1c1611"
    "900": "#16100c"
    "950": "#0d0805"
  cream: "#ffe8c5"
  bark: "#3e2212"
  amber: "#fbb040"
  red:
    "300": "#f6897c"
    "600": "#af2b25"
  light:
    surface: "{colors.ink.50}"
    surface-raised: "{colors.ink.0}"
    surface-sunken: "{colors.ink.150}"
    surface-shops: "{colors.cream}"
    surface-inverse: "{colors.ink.850}"
    content-primary: "{colors.ink.850}"
    content-secondary: "{colors.ink.700}"
    content-tertiary: "{colors.ink.600}"
    content-inverse: "{colors.ink.50}"
    border: "{colors.ink.200}"
    border-strong: "{colors.ink.850}"
    accent: "{colors.amber}"
    content-on-accent: "{colors.ink.850}"
    danger: "{colors.red.600}"
  dark:
    surface: "{colors.ink.900}"
    surface-raised: "{colors.ink.800}"
    surface-sunken: "{colors.ink.950}"
    surface-shops: "{colors.bark}"
    surface-inverse: "{colors.cream}"
    content-primary: "{colors.ink.100}"
    content-secondary: "{colors.ink.300}"
    content-tertiary: "{colors.ink.500}"
    content-inverse: "{colors.ink.850}"
    border: "{colors.ink.750}"
    border-strong: "{colors.ink.400}"
    accent: "{colors.amber}"
    content-on-accent: "{colors.ink.850}"
    danger: "{colors.red.300}"
typography:
  display:
    fontFamily: Anton
    fontSize: 56px
    fontWeight: 400
    lineHeight: 1
    letterSpacing: -0.01em
  title:
    fontFamily: Goudy Bookletter 1911
    fontSize: 32px
    fontWeight: 400
    lineHeight: 1.1
  heading:
    fontFamily: Host Grotesk
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.35
  body:
    fontFamily: Host Grotesk
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: Host Grotesk
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
  xl:
    display:
      fontFamily: Anton
      fontSize: 160px
      fontWeight: 400
      lineHeight: 1
      letterSpacing: -0.01em
rounded:
  inner: 4px
  control: 6px
  panel: 12px
shadows:
  menu: 0 4px 16px rgb(28 22 17 / 0.14)
  modal: 0 24px 64px rgb(28 22 17 / 0.32)
motion:
  feedback:
    duration: 150ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  modal:
    duration: 250ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
---

# Local Cardboard design system

This file is the source of truth for how the site looks. `app/theme.css` is generated from the block above. To change a token, edit this file and run `npm run web:theme` from the repository root.

## Overview

Players use the site to find Magic cards at nearby shops and compare prices, often on a phone. Keep search and navigation calm, and make prices compact and easy to compare.

The look pairs one huge condensed title with a delicate serif for card names. Outlines are thin and most surfaces are flat. Each kind of information keeps its own color area. Card images bring the color, so the rest of the page stays quiet.

## Colors

`ink`, `cream`, `bark`, `amber` and `red` are primitives. Components use only the roles below. Roles switch between light and dark on their own with the device's setting, so components never need `dark:`.

### Surfaces

- **surface**: The page background.
  - Use: The page and result tiles.
- **surface-raised**: Anything that sits above the page or takes typing.
  - Use: Fields, menus and the card modal.
- **surface-sunken**: An empty space waiting for content.
  - Use: Card image placeholders.
- **surface-shops**: Anything a shop reports.
  - Use: Shop names, shop prices and stock.
- **surface-inverse**: The strongest contrast with the page.
  - Use: Main buttons and art panels.

### Content

Every text role reaches at least 4.5:1 on `surface`, `surface-raised`, `surface-sunken` and `surface-shops`, in both modes.

- **content-primary**: Main text.
  - Use: Card names, prices, body text and underlined links.
- **content-secondary**: Supporting text.
  - Use: Explanations and unknown prices.
- **content-tertiary**: Short labels.
  - Use: Set codes, result numbers and notes.
- **content-inverse**: Text on `surface-inverse`.
  - Use: Main button labels.
- **content-on-accent**: Text on `accent`.
  - Use: Highlighted text and selected text.
- **danger**: Errors.
  - Use: Error messages and the outline of a field with an error.

### Borders and accent

- **border**: Decorative outlines.
  - Use: Result tiles and dividers that carry no meaning.
- **border-strong**: Outlines a player needs to see. It reaches 3:1 on every surface.
  - Use: Fields, art panels and the focus ring.
- **accent**: Amber highlight, as a fill only. As text on white it reaches just 1.84:1.
  - Use: Highlights and selection.

## Typography

Each size goes with the font of the same job: `font-display text-display`, `font-title text-title`, and `font-sans` for the other three. `font-sans` is already the default.

- **display**: Anton. Grows from 56px on phones to 160px on wide windows.
  - Use: One huge title per page.
- **title**: Goudy Bookletter 1911.
  - Use: Card names.
- **heading**: Host Grotesk at weight 600.
  - Use: Section headings.
- **body**: Host Grotesk.
  - Use: Text, fields and prices. Prices use `tabular-nums` so digits line up.
- **label**: Host Grotesk.
  - Use: Set codes and notes.

Weights are `font-normal` (400) and `font-semibold` (600). Only Host Grotesk has both.

## Layout

Use Tailwind's default spacing scale.

## Elevation & Depth

Everything is flat except two layers.

- **menu**: `shadow-menu`.
  - Use: Autocomplete and other menus.
- **modal**: `shadow-modal`.
  - Use: The card modal.

## Shapes

- **inner**: `rounded-inner`, 4px.
  - Use: A button inside a field.
- **control**: `rounded-control`, 6px.
  - Use: Fields, buttons and shop areas.
- **panel**: `rounded-panel`, 12px.
  - Use: Result tiles, art panels and the card modal.

## Motion

Both tokens start fast and settle gently. Players who ask for reduced motion get no movement.

- **feedback**: `duration-feedback ease-feedback`, 150ms.
  - Use: Hover, press and focus changes.
- **modal**: `duration-modal ease-modal`, 250ms.
  - Use: The card modal opening and closing.
