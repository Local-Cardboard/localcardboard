---
version: alpha
name: Local Cardboard
description: A hand-cut wordmark, sturdy condensed card names and thin outlines on neutral gray. Shops are warm in the results, and their prices are amber in the card modal.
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
  emerald:
    "300": "#5dc28f"
    "600": "#007f51"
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
    content-open: "{colors.emerald.600}"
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
    content-open: "{colors.emerald.300}"
    border: "{colors.ink.750}"
    border-strong: "{colors.ink.400}"
    accent: "{colors.amber}"
    backdrop: "{colors.scrim}"
    danger: "{colors.red.300}"
typography:
  name:
    fontFamily: Barlow Condensed
    fontSize: 35px
    fontWeight: 600
    lineHeight: 1.05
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
  flip:
    duration: 400ms
    timingFunction: cubic-bezier(0.23, 1, 0.32, 1)
---

# Local Cardboard design system

This file is the source of truth for how the site looks. `app/theme.css` is generated from the block above. To change a token, edit this file and run `npm run web:theme` from the repository root. To see every token on one page, run `npm run web:dev` and open `/kitchen-sink`. Add new tokens and components to that page.

## Overview

Players use the site to find Magic cards at nearby shops and compare prices, often on a phone. Keep search and navigation calm, and make prices compact and easy to compare.

The hand-cut wordmark is the one loud thing on the page. Card names are plain, sturdy and condensed, so long ones fit narrow result tiles. Outlines are thin and most surfaces are flat. Each kind of information keeps its own color area. Card images bring the color, so everything else is neutral gray apart from a warm area for shops in the results, amber for highlights and shop prices, and green for a shop that is open.

The wordmark is `components/ui/logo.tsx`. It takes the color of the text around it.

## Colors

`ink`, `cream`, `umber`, `amber`, `emerald`, `red` and `scrim` are primitives. Components use only the roles below. Roles switch between light and dark on their own with the device's setting, so components never need `dark:`.

### Surfaces

- **surface**: The page background.
  - Use: The page behind everything else.
- **surface-raised**: Anything that sits above the page or takes typing.
  - Use: Result tiles, fields, menus and the card modal.
- **surface-raised-hover**: `surface-raised` under the pointer.
  - Use: Hovered secondary and quiet buttons.
- **surface-sunken**: An empty space, or a control that can't be used yet.
  - Use: Card image placeholders and disabled buttons.
- **surface-shops**: What shops report, in the results. Cream in light mode and a warm gray in dark mode, so it never competes with card images.
  - Use: Shop names and prices in result tiles, and the number of shops in the list of printings.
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
  - Use: Shop names and shop prices in result tiles.
- **content-on-shops-secondary**: Supporting text on `surface-shops`.
  - Use: Unknown prices in result tiles.
- **content-on-accent**: Text on `accent`.
  - Use: Highlighted text, selected text and shop prices in the card modal.
- **content-open**: Green, for a shop that is open. It goes only on `surface-raised`, and always with the words.
  - Use: “Open now” in the card modal.
- **danger**: Errors.
  - Use: Error messages and the outline of a field with an error.

### Borders and accent

- **border**: Decorative outlines.
  - Use: Result tiles and dividers that carry no meaning.
- **border-strong**: Outlines a player needs to see. It reaches 3:1 on `surface`, `surface-raised` and `surface-sunken`.
  - Use: Fields, secondary buttons, art panels, the focus ring and a hovered result tile.
- **accent**: Amber highlight, as a fill only. As text on white it reaches just 1.84:1.
  - Use: Highlights, selection and shop prices in the card modal.

## Typography

`text-name` and `text-title` go with `font-title`. The other three use `font-sans`, which is already the default.

- **name**: Barlow Condensed at weight 600, at the largest size that keeps “Asmoranomardicadaistinaculdacar” on one line.
  - Use: The card's name in the card modal, from 64rem.
- **title**: Barlow Condensed at weight 600.
  - Use: Other card names, and shop prices in the card modal.
- **heading**: Host Grotesk at weight 600.
  - Use: Section headings.
- **body**: Host Grotesk.
  - Use: Text, fields and prices elsewhere. Prices use `tabular-nums` so digits line up.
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
- **full**: `rounded-full`, Tailwind's own.
  - Use: Radio buttons, check marks and other small round marks.

A fill that touches the inside of a 1px outline takes the outline's corner less 1px, such as `rounded-t-[calc(var(--radius-control)-1px)]`.

## Motion

Every token starts fast and settles gently. Players who ask for reduced motion get no movement.

- **feedback**: `duration-feedback ease-feedback`, 150ms.
  - Use: Hover, press and focus changes.
- **modal**: `duration-modal ease-modal`, 250ms.
  - Use: The card modal opening and closing.
- **flip**: `duration-flip ease-flip`, 400ms.
  - Use: Turning over a two-sided card.

`motion-safe:animate-pulse`, Tailwind's own, is the only looping animation.

- Use: Placeholders for something still loading.

## Components

Reusable components live in `components/ui`. Each has a `.meta.ts` file beside it that says when to use something else. Read it before using the component.

The oldest browsers the site supports are Chrome, Edge and Firefox 111 and Safari 16.4, which is Next.js's default.

Pages can pass a component layout classes only, such as margin and width. `npm run web:lint` checks this, along with raw colors, one-off values, inline styles and classes that do nothing.

Pages can't use a plain `input`, `select` or `textarea`, apart from a hidden input. Use a component. If none fits, add one to `components/ui` with its `.meta.ts` and a kitchen sink example.

It also checks this file and the `.meta.ts` files against the site: tokens that don't exist, `dark:`, plain elements a component replaces, component limits, an out-of-date theme and components missing from the kitchen sink. Claude Code runs the same checks after each edit, including edits made by shell commands. What a background command writes is checked after the next shell command. In another worktree, it says to run `npm run web:lint` there instead, as that branch's checks are code nobody may have reviewed.

Button and the card modal start from shadcn/ui and use Base UI for behavior. After `npx shadcn add`, swap its colors, sizes and `dark:` classes for the roles above. Import `cn` from `lib/utils.ts` instead of the `cn` package. The package doesn't know our names, so it takes `text-title` for a color and drops it. Add new type, radius, shadow and motion names to `lib/utils.ts`. `cn` adds 27 KB to a page, so use it only where a caller's class must replace one of the component's own. Button takes layout classes only and joins them without it.

### Button

- **primary**: The page's main action, once per view.
- **secondary**: Outlined. Any other action.
- **quiet**: No outline, regular weight, and no fill until it is hovered or pressed. For the card modal, where many buttons share the space with the card and its prices.

### Card modal

In `CardModal`, one card leads at every width.

- **Name.** The card's name leads the window, with the copy icon and **Close** in the corner. Nothing goes above it. The mana cost follows the name in card symbols. A two-sided card keeps its front's cost when it is turned over, so nothing moves.
- **Printings.** A line under the name gives the selected printing's set symbol, set and number, its language unless it's English, and how many printings there are. It is the only place that names the set. It has no outline and no small card image, because the large one is right there. It opens a sheet of card images, five across or three on phones, with those in shops first. The sheet doesn't show set codes and collector numbers, as they're hard to scan, but its search finds both. A card with one printing shows it without a control.
- **Naming a printing.** The images have no captions. A strong outline marks the highlighted printing, and a check mark the selected one. One line under them names the highlighted printing, with its year and shops. A finger can't point first, so the first tap names a printing, and a second tap or **Choose** picks it.
- **Finding a printing.** Lists of more than eight have a search. Typing on the control searches too. The arrow keys move through the images by row and column. The rest of a long list loads once the player reaches for the control. Printings that load while the list is open go after those already there, so no image moves under a pointer, and a set can appear in more than one place until the list is opened again. If some of it fails, the list says so and offers **Try again**.
- **Card.** The selected printing's card image, then its credit, centered, and under that **Turn over** and small Scryfall and EDHREC links. The links are about the card, so they stay away from the price and shops. The card image already carries the copyright line, so it isn't repeated.
- **Details.** The tabs **Shops**, **Notes & Rules** and **Format legality**, opening on shops. The tabs stay in view while the details scroll.
- **Shops.** The market price comes first, with each finish on its own line and its price in the same column as the shops' prices, so players can compare them. Then the shops, with a thin line under each. Amber sits behind each shop price and nowhere else in the details. Those prices use the card names' type, as the largest text after the name. The amber hangs into the margin, so the digits line up with the other prices. A shop with several prices shows its lowest after “from”. “Open now” is green. Directions and the phone number are plain links in each row. English copies don't name their language.
- **Card symbols.** Mana costs and card text show Scryfall's symbols, in their own colors, from our copies in `public/card-symbols`. A symbol we have no picture for shows as its letters. To add one, save it there with `npm run scryfall:get` and list it in `components/ui/card-modal/symbols.tsx`.
- **Made-up stock.** When all the stock is made up, one line above the shops says so. Otherwise each made-up listing does.
- **Only what helps.** A filter shows when it has at least two choices, and sorting when there are at least two shops. A single listing has neither. The line about stock coverage shows only when some shops' stock is unknown. Facts are joined with commas, not dots.
- **Notes & Rules.** The card's rulings, oldest first, under who wrote them and the date, then the card's text. About a third of cards have no rulings, and the API can't tell none from not loaded. Those show only the card's text, and nothing says that a card has no rulings.
- **Buttons.** They are quiet. One copy icon beside **Close** opens **Copy name** and **Copy link**, so it stays put however long the name is. The sort button says how the shops are sorted. The tabs are semibold and the filters regular, so the tabs lead. A message's own button, such as **Try again**, is outlined.

The width decides only where these go:

- **From 64rem.** The card image is 400px wide on the left, with 24px around it. Its top lines up with the name's on the right. Nothing but space divides the two sides. The list of printings is as wide as its control and up to 580px tall. The sort button shares the filters' line. The window is 1040 by 684px, just enough for the card and its links, so it doesn't resize between printings.
- **Below 64rem.** Everything is in one column. The name, copy icon and **Close** stay at the top while it scrolls, and the tabs stop under them. The card is 200px wide on phones and 260px from 48rem. The window is as tall as the screen and at most 640px wide. On phones, the sort button goes under the filters when they fill their line.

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

The maintainer chose how the modal uses color on December 30, 2026, from two rounds of working prototypes. The design before it put the shops on one warm area to the window's edges. With one shop, that was a large empty brown slab, and the brightest thing in the window. These were turned down:

- **Blue behind the card, with blue links.**
- **Each shop as an ivory and amber price tag.**
- **Only the lowest price in amber,** large, above the other shops.
- **One amber column down the side** that holds every price.
- **Shops grouped by whether they are open,** under a green band.
