---
version: alpha
name: Local Cardboard
description: A hand-cut wordmark, sturdy condensed card names and thin outlines on neutral gray. Anything from a shop sits on a warm area.
omitted:
  - section: spacing
    reason: Tailwind's default spacing scale.
colors:
  ink:
    "0": "#ffffff"
    "50": "#fafafa"
    "100": "#eeeeee"
    "200": "#dbdbdb"
    "300": "#c4c4c4"
    "400": "#b1b1b1"
    "500": "#a6a6a6"
    "600": "#5f5f5f"
    "700": "#454545"
    "750": "#3a3a3a"
    "800": "#252525"
    "850": "#121212"
    "900": "#0c0c0c"
  cream: "#ffe8c5"
  umber: "#40352e"
  amber: "#fbb040"
  scrim: "#0c0c0c99"
  red:
    "300": "#f6897c"
    "600": "#af2b25"
  light:
    surface: "{colors.ink.50}"
    surface-raised: "{colors.ink.0}"
    surface-raised-hover: "{colors.ink.100}"
    surface-sunken: "{colors.ink.100}"
    surface-shops: "{colors.cream}"
    surface-inverse: "{colors.ink.900}"
    surface-inverse-hover: "{colors.ink.700}"
    content-primary: "{colors.ink.900}"
    content-secondary: "{colors.ink.700}"
    content-tertiary: "{colors.ink.600}"
    content-inverse: "{colors.ink.50}"
    content-on-shops: "{colors.ink.900}"
    content-on-shops-secondary: "{colors.ink.700}"
    content-on-accent: "{colors.ink.900}"
    border: "{colors.ink.200}"
    border-strong: "{colors.ink.900}"
    accent: "{colors.amber}"
    backdrop: "{colors.scrim}"
    danger: "{colors.red.600}"
  dark:
    surface: "{colors.ink.850}"
    surface-raised: "{colors.ink.800}"
    surface-raised-hover: "{colors.ink.750}"
    surface-sunken: "{colors.ink.900}"
    surface-shops: "{colors.umber}"
    surface-inverse: "{colors.ink.100}"
    surface-inverse-hover: "{colors.ink.300}"
    content-primary: "{colors.ink.100}"
    content-secondary: "{colors.ink.300}"
    content-tertiary: "{colors.ink.500}"
    content-inverse: "{colors.ink.900}"
    content-on-shops: "{colors.ink.100}"
    content-on-shops-secondary: "{colors.ink.300}"
    content-on-accent: "{colors.ink.900}"
    border: "{colors.ink.750}"
    border-strong: "{colors.ink.400}"
    accent: "{colors.amber}"
    backdrop: "{colors.scrim}"
    danger: "{colors.red.300}"
typography:
  title:
    fontFamily: Barlow Condensed
    fontSize: 27px
    fontWeight: 600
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
rounded:
  inner: 4px
  control: 8px
  panel: 12px
  card-image: 4.75% / 3.4%
shadows:
  menu: 0 4px 16px rgb(12 12 12 / 0.14)
  modal: 0 8px 24px rgb(12 12 12 / 0.24)
motion:
  feedback:
    duration: 150ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
  modal:
    duration: 250ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
---

# Local Cardboard design system

This file is the source of truth for how the site looks. `app/theme.css` is generated from the block above. To change a token, edit this file and run `npm run web:theme` from the repository root. To see every token on one page, run `npm run web:dev` and open `/kitchen-sink`. Add new tokens and components to that page.

## Overview

Players use the site to find Magic cards at nearby shops and compare prices, often on a phone. Keep search and navigation calm, and make prices compact and easy to compare.

The hand-cut wordmark is the one loud thing on the page. Card names are plain, sturdy and condensed, so long ones fit narrow result tiles. Outlines are thin and most surfaces are flat. Each kind of information keeps its own color area. Card images bring the color, so everything else is neutral gray apart from a warm area for shops and amber for highlights.

The wordmark is `components/ui/logo.tsx`. It takes the color of the text around it.

## Colors

`ink`, `cream`, `umber`, `amber`, `red` and `scrim` are primitives. Components use only the roles below. Roles switch between light and dark on their own with the device's setting, so components never need `dark:`.

### Surfaces

- **surface**: The page background.
  - Use: The page behind everything else.
- **surface-raised**: Anything that sits above the page or takes typing.
  - Use: Result tiles, fields, menus and the card modal.
- **surface-raised-hover**: `surface-raised` under the pointer.
  - Use: Hovered secondary and quiet buttons.
- **surface-sunken**: An empty space, or a control that can't be used yet.
  - Use: Card image placeholders and disabled buttons.
- **surface-shops**: Anything a shop reports. Cream in light mode and a warm gray in dark mode, so it never competes with card images.
  - Use: Shop names, shop prices and stock.
- **surface-inverse**: The strongest contrast with the page.
  - Use: Main buttons and art panels.
- **surface-inverse-hover**: `surface-inverse` under the pointer.
  - Use: Hovered main buttons.
- **backdrop**: See-through black over the page.
  - Use: Behind the card modal.

### Content

`content-primary`, `content-secondary`, `content-tertiary` and `danger` go on `surface`, `surface-raised` and `surface-sunken`. The other roles go only on the surface they name. Every pair reaches at least 4.5:1 in both modes.

- **content-primary**: Main text.
  - Use: Card names, body text and underlined links.
- **content-secondary**: Supporting text.
  - Use: Explanations.
- **content-tertiary**: Short labels.
  - Use: Set codes, result numbers, notes, placeholder text and disabled button labels.
- **content-inverse**: Text on `surface-inverse` and `surface-inverse-hover`.
  - Use: Main button labels.
- **content-on-shops**: Text on `surface-shops`.
  - Use: Shop names and shop prices.
- **content-on-shops-secondary**: Supporting text on `surface-shops`.
  - Use: Unknown prices and listing details, such as condition.
- **content-on-accent**: Text on `accent`.
  - Use: Highlighted text and selected text.
- **danger**: Errors.
  - Use: Error messages and the outline of a field with an error.

### Borders and accent

- **border**: Decorative outlines.
  - Use: Result tiles and dividers that carry no meaning.
- **border-strong**: Outlines a player needs to see. It reaches 3:1 on `surface`, `surface-raised` and `surface-sunken`.
  - Use: Fields, secondary buttons, art panels, the focus ring and a hovered result tile.
- **accent**: Amber highlight, as a fill only. As text on white it reaches just 1.84:1.
  - Use: Highlights and selection.

## Typography

`text-title` goes with `font-title`. The other three use `font-sans`, which is already the default.

- **title**: Barlow Condensed at weight 600.
  - Use: Card names.
- **heading**: Host Grotesk at weight 600.
  - Use: Section headings.
- **body**: Host Grotesk.
  - Use: Text, fields and prices. Prices use `tabular-nums` so digits line up.
- **label**: Host Grotesk.
  - Use: Set codes and notes.

Use `<i>` for artist credits and flavor text only. It has its own Host Grotesk Italic file, which loads when a card first needs it.

Weights are `font-normal` (400) and `font-semibold` (600). Only Host Grotesk has both. Barlow Condensed is always 600.

## Layout

Use Tailwind's default spacing scale. Search results sit in a grid with the card image at the top of each result tile: two columns on phones, up to five on wide windows.

## Elevation & Depth

Everything is flat except two layers.

- **menu**: `shadow-menu`.
  - Use: Autocomplete and other menus.
- **modal**: `shadow-modal`.
  - Use: The card modal.

## Shapes

- **inner**: `rounded-inner`, 4px.
  - Use: A button inside a field, and a choice in the list of printings.
- **control**: `rounded-control`, 8px.
  - Use: Fields, buttons and shop areas.
- **panel**: `rounded-panel`, 12px.
  - Use: Result tiles, art panels and the card modal.
- **card-image**: `rounded-card-image`, the corner of a printed card at any size. It hides the white corners in some card images.
  - Use: Card images and their placeholders.

## Motion

Both tokens start fast and settle gently. Players who ask for reduced motion get no movement.

- **feedback**: `duration-feedback ease-feedback`, 150ms.
  - Use: Hover, press and focus changes.
- **modal**: `duration-modal ease-modal`, 250ms.
  - Use: The card modal opening and closing.

## Components

Reusable components live in `components/ui`. Each has a `.meta.ts` file beside it that says when to use something else. Read it before using the component.

The oldest browsers the site supports are Chrome, Edge and Firefox 111 and Safari 16.4, which is Next.js's default.

Pages can pass a component layout classes only, such as margin and width. `npm run web:lint` checks this, along with raw colors, one-off values, inline styles and classes that do nothing.

It also checks this file and the `.meta.ts` files against the site: tokens that don't exist, `dark:`, plain elements a component replaces, component limits, an out-of-date theme and components missing from the kitchen sink. Claude Code runs the same checks after each edit.

Button and the card modal start from shadcn/ui and use Base UI for behavior. After `npx shadcn add`, swap its colors, sizes and `dark:` classes for the roles above. Import `cn` from `lib/utils.ts` instead of the `cn` package. The package doesn't know our names, so it takes `text-title` for a color and drops it. Add new type, radius, shadow and motion names to `lib/utils.ts`. `cn` adds 27 KB to a page, so use it only where a caller's class must replace one of the component's own. Button takes layout classes only and joins them without it.

### Button

- **primary**: The page's main action, once per view.
- **secondary**: Outlined. Any other action.
- **quiet**: No outline, and no fill until it is hovered or pressed. For the card modal, where many buttons share the space with the card and its prices.

### Card modal

In `CardModal`, one card leads at every width.

- **Printings.** A control next to **Close** shows the selected printing: a small card image, its set's name and how many printings there are. It has a soft fill and no outline. It opens a sheet of card images, five across or three on phones, with those in shops first. Set codes and collector numbers aren't shown, as they're hard to scan, but the search finds both. A card with one printing shows it without a control.
- **Naming a printing.** The images have no captions. A strong outline marks the highlighted printing, and a check mark the selected one. One line under them names the highlighted printing, with its year and shops. A finger can't point first, so the first tap names a printing, and a second tap or **Choose** picks it.
- **Finding a printing.** Lists of more than eight have a search. Typing on the control searches too. The arrow keys move through the images by row and column. The rest of a long list loads once the player reaches for the control. Printings that load while the list is open go after those already there, so no image moves under a pointer, and a set can appear in more than one place until the list is opened again. If some of it fails, the list says so and offers **Try again**.
- **Card.** The selected printing's card image, with its credit, **Turn over** and the Scryfall and EDHREC links below. The links are about the card, so they stay away from the price and shops.
- **Details.** The name, set and market price come next. Then the tabs **Shops**, **Notes & Rules** and **Format legality**, opening on shops. The tabs stay in view while the details scroll.
- **Notes & Rules.** The card's rulings, oldest first, under who wrote them and the date, then the card's text. About a third of cards have no rulings, and the API can't tell none from not loaded. Those show only the card's text, and nothing says that a card has no rulings.
- **Buttons.** They are quiet. One copy icon beside the card's name opens **Copy name** and **Copy link**. The line below the filters says how the shops are sorted. A message's own button, such as **Try again**, is outlined.

The width decides only where these go:

- **From 64rem.** The card fills the left side at 340px wide, with 20px around it. The printings head the right side, in line with the details below. Their list is as wide as the control and up to 580px tall. The sort icon shares the filters' line. The window is 1040 by 720px, so it doesn't resize between printings.
- **Below 64rem.** Everything is in one column. The printings and **Close** stay at the top while it scrolls, and the tabs stop under them. The card is 200px wide on phones and 260px from 48rem. The window is as tall as the screen and at most 640px wide. On phones, the sort icon sits beside the line that says how the shops are sorted, because the filters fill theirs.

At every width:

- **Loading.** The result tile's card image shows where the card will be until the large one is there, and stays if that one fails.
- **Missing prices.** Result tiles and the card modal show a muted `$—` where the price would be. Screen readers hear “Price unknown”. If neither the printing nor any shop has the chosen finish, the card modal says the printing doesn’t come in it.

The first layout, chosen on December 22, 2026, was a row of large card images to swipe through, with a list of printings behind a switch on narrow windows. The maintainer replaced it on December 27, first on wide windows and then on the rest, so both now share one design. These were turned down along the way:

- **Prices in a table with the card beside them,** and **a panel at the side of the results.**
- **Three open pages for card, printings and shops.** The middle one looked empty for cards with few printings.
- **Details that unfold under the chosen printing's row.** The page moved with every choice.
- **A strip of small cards above the details.** It was tall, and half the printings had no shops.
- **A strip of only the printings in shops.** It hid the rest.
- **The lowest price under each card.** The player API gives one only for the selected printing.

The maintainer chose the wide layout on December 27, 2026, also from working prototypes. These were turned down:

- **Printings in a list on the left.** The card should lead, not sit in the middle.
- **A strip across the whole window,** **under the card** or **below the name.**
- **Small card images without labels.** They didn't say which printing or how many shops.
- **The links beside the card's name.**
- **Hiding Notes & Rules, or saying there are none,** for a card without rulings.

The maintainer chose the sheet of printings the same day, for cards with hundreds of them, and set its size on a live prototype. The first design was a row of tiles with arrows, which cut off the tile at its edge and named printings by set code and number. The second was a list of set names, with small card images under each set that had several and a large one beside the list. Its text had no clear order, and the small images under the names were hard to read. These were also turned down:

- **Arrows beside the list.** The list does their job.
- **A gallery of large pictures over the details.**
- **One printing per row.** Sol Ring's 32 Secret Lair printings took 32 rows.
- **Sets on the left and their card images on the right.**
- **A caption under every card image.** It repeated the set's name and left room for only eight.
- **Three large card images across.** Barely one row fit.
- **One card image per set, as a stack that opens.** It hid the other art.
- **Sets to open one by one,** and **a timeline of years.**

The maintainer chose the buttons the same day, also from working prototypes. These were turned down:

- **Outlines on every button.** They all had the same weight, so none stood out.
- **Soft gray pills,** and **related buttons joined in one outline.**
- **Every filter as a chip.** They pushed shops down.
- **Everything in one Filter and sort menu.**
- **Buttons that stay gray until the pointer comes near.** Gray can look disabled.
- **Filters as a sentence to edit,** and **as full-width rows.** The sentence moved with every choice, and the rows were tall.
- **Two copy icons side by side,** in the corner with Close, or each on what it copies.
