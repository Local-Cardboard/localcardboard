---
version: alpha
name: "Local Cardboard"
website: "Not live yet"
description: "Phone first, in light and dark, designed dark first. Five brand colours from Sev, with a new red for errors, on a warm near-black or a warm off-white page. Texturina carries card names and headings; Commissioner carries everything else. Colour, type, spacing and corner radius are designed; the icon set and stroke are chosen. The button is In Paper and awaits approval. Other components, screens, wide-screen layout, elevation and motion are Not decided."
lastUpdated: "2026-11-19"

# Front matter holds only what is decided. A key that is empty is not decided:
# leave it empty until Ronny decides it, and never fill it from a habit or from
# another design system.

colors:
  # The palette. Swatches on the Paper board "Color / Shades"; these are not
  # Paper tokens. Sev's colours are marked.
  green-50: "#EDF8F1"
  green-100: "#A7F0C7"
  green-200: "#6FDEA6"
  green-300: "#47C78B"
  green-400: "#21B074"
  green-500: "#1A9562"
  green-600: "#027F51" # Sev
  green-700: "#186341"
  green-800: "#184B32"
  green-900: "#143424"
  green-950: "#0E1F16"
  amber-50: "#F8F4EF"
  amber-100: "#FDD5A2"
  amber-200: "#FBB040" # Sev
  amber-300: "#DF9E3F"
  amber-400: "#C7861C"
  amber-500: "#A97216"
  amber-600: "#8D5E10"
  amber-700: "#704B13"
  amber-800: "#543A14"
  amber-900: "#3A2911"
  amber-950: "#22190C"
  blue-50: "#F2F5F8"
  blue-100: "#CDDFEF"
  blue-200: "#9FCAEE"
  blue-300: "#65B4F2"
  blue-400: "#209DED"
  blue-500: "#1885CB"
  blue-600: "#136EA9"
  blue-700: "#165886"
  blue-800: "#03466F" # Sev
  blue-900: "#132F45"
  blue-950: "#0D1C28"
  red-50: "#F8F4F3" # Red is new, for errors
  red-100: "#EFD6D2"
  red-200: "#EEB3AC"
  red-300: "#F38B80"
  red-400: "#FA524A"
  red-500: "#E81E24"
  red-600: "#C2171C"
  red-700: "#9A1A1A"
  red-800: "#731B18"
  red-900: "#4F1613"
  red-950: "#2F0F0D"
  neutral-50: "#F7F5F1"
  neutral-100: "#DFDCD7"
  neutral-150: "#D3D0CB" # new, light mode's pressed surface
  neutral-200: "#C7C3BE"
  neutral-300: "#B0ACA5"
  neutral-400: "#99958F"
  neutral-500: "#827E78"
  neutral-600: "#6C6863"
  neutral-700: "#57534E"
  neutral-800: "#423F3B"
  neutral-900: "#2E2C29"
  neutral-950: "#1C1A18"
  neutral-1000: "#110F0D"
  white: "#FFFFFF" # new, light mode's raised surfaces
  cream-50: "#FFF5E7"
  cream-100: "#FFE8C5" # Sev
  cream-200: "#F4DAB2"
  cream-300: "#E9CCA1"
  brown-900: "#542404" # Sev
  # Roles: 364 Paper tokens, `--color-<light|dark>-<kind>-<family>-<level>`.
  # The ones every screen uses are in "Colors" below; Paper holds the rest.

typography:
  title:
    fontFamily: "Texturina"
    fontSize: "32px"
    fontWeight: "600"
    lineHeight: "36px"
    letterSpacing: "0"
  heading:
    fontFamily: "Texturina"
    fontSize: "24px"
    fontWeight: "600"
    lineHeight: "28px"
    letterSpacing: "0"
  card-name:
    fontFamily: "Texturina"
    fontSize: "20px"
    fontWeight: "600"
    lineHeight: "24px"
    letterSpacing: "0"
  card-name-small:
    fontFamily: "Texturina"
    fontSize: "16px"
    fontWeight: "600"
    lineHeight: "20px"
    letterSpacing: "0"
  body:
    fontFamily: "Commissioner"
    fontSize: "16px"
    fontWeight: "400"
    lineHeight: "24px"
    letterSpacing: "0"
  input:
    fontFamily: "Commissioner"
    fontSize: "16px"
    fontWeight: "400"
    lineHeight: "24px"
    letterSpacing: "0"
  price:
    fontFamily: "Commissioner"
    fontSize: "16px"
    fontWeight: "600"
    lineHeight: "24px"
    letterSpacing: "0"
  label:
    fontFamily: "Commissioner"
    fontSize: "14px"
    fontWeight: "500"
    lineHeight: "20px"
    letterSpacing: "0"
  caption:
    fontFamily: "Commissioner"
    fontSize: "13px"
    fontWeight: "400"
    lineHeight: "18px"
    letterSpacing: "0"
  tag:
    fontFamily: "Commissioner"
    fontSize: "12px"
    fontWeight: "600"
    lineHeight: "16px"
    letterSpacing: "0.06em"

spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "6": "24px"
  "8": "32px"
  "12": "48px"

containers:
  phone: "375px"
  text: "640px"

rounded:
  small: "4px"
  base: "8px"
  large: "16px"
  full: "9999px"

components: {} # The button is In Paper and awaits approval.
---

# Design

The look of Local Cardboard, as far as it is decided. Ronny designs it in Paper, one board at a time; this file records what the boards hold so a builder can use it without opening them. How a board is made and reviewed is `docs/agents/design.md`.

**Read the status of a thing before you use it.** Three words, used the same way throughout:

- **Decided:** Ronny agreed to it. Build with it.
- **In Paper:** it is on a board and in the file's tokens, and this file copies it faithfully. Ronny may still adjust it. Use it, and say in your report that you did.
- **Not decided:** nobody has chosen. Ask Ronny; never fill the gap from a habit, another design system, or the old code.

**The source is Paper** (the file and its boards: `docs/agents/design.md`, "The file"). A PR that records a changed board changes this file too; when the two disagree, the board is right. Where one of Emil Kowalski's skills (picked by the `design-router` skill) disagrees with this file, the skill wins and this file changes to match.

**None of this is in code yet.** The old look was removed from the code with the fresh start of Nov 16–17, 2026: its palette, its colour roles, its search bar and the `/preview` page. One piece of it is kept, the shuffle icon (see "Components").

## Overview

Local Cardboard is designed for a phone first.

The table records how far each part of the design has reached.

| Part                                          | Status                                         | Paper board                                    |
| --------------------------------------------- | ---------------------------------------------- | ---------------------------------------------- |
| Brand marks (wordmark, mascot)                | In Paper                                       | Logo's                                         |
| Colour: palette and roles, light and dark     | In Paper                                       | Color / Shades, Color / Light, Color / Dark    |
| Typography: two families, ten styles          | Decided (Nov 17, 2026)                         | Typography, Typography · Light |
| Spacing: seven steps; phone and reading width | The phone is decided; the steps are In Paper   | Spacing, Spacing · Light |
| Shapes: four corner radii; nested corners     | The nested rule is decided; the steps In Paper | Shapes, Shapes · Light |
| Elevation and shadows                         | Not decided                                    | none                                           |
| Icons: Lucide; size and stroke follow text    | Decided (Nov 18, 2026)                         | Icons                                          |
| Motion                                        | Not decided                                    | none                                           |
| Breakpoints and wide-screen layout            | Not decided                                    | none                                           |
| Button: seven kinds, six states, two sizes    | In Paper (second draft)                        | Button, Button · Light                         |
| Other components and screens                  | Not decided                                    | none                                           |

**Key characteristics:**

- **Everything is on a scale.** Ten type styles on seven sizes, seven spacing steps, four corner radii, one palette. A value that is not listed here is not used; if a design needs one, the scale changes on its board first. Two values are worked out instead: the inner corner of a nested pair ("Shapes"), and the width of an icon's box cropped to its drawing ("Icons"); its height stays on the icon sizes.
- **It lines up.** Shared edges, shared baselines, and the same gap for the same job.
- **Closer means related.** Spacing alone says what belongs together.
- **Texturina is for card names and headings only.** Everything else is Commissioner.
- **Colour never carries a state alone.** A status has an icon or a label too.
- **Nested corners share one centre.** The inner radius is the container's radius minus the padding between them ("Shapes").
- **Colour, spacing, typography and shapes are drawn.** The Icons board records sizes and strokes beside text. Elevation, motion and wide-screen layout are Not decided. The order they are settled in: `docs/agents/design.md`, "Order".

**Rules from outside the design** that every screen obeys: Scryfall's images are never cropped, altered, blurred or watermarked, and keep artist and copyright visible (`AGENTS.md`, "Hard rules"). The site must visibly credit MTGJSON and TCGplayer as a condition of using MTGJSON's prices (decision 5). Ronny chose a single footer credit for the whole site, with prices shown without inline credits on Nov 17, 2026. Use [MTGJSON's brand assets](https://mtgjson.com/brand-assets/) unaltered, without implying endorsement. The footer also carries the Fan Content notice (decision 51).

## Brand

**In Paper**, on the "Logo's" board: a hand-drawn "Local Cardboard" wordmark, a mascot (a card with a grin, held by a hand), and a lockup of the two. All three are drawn in black. Sev makes the brand marks and the brand colours.

**Not decided:** how the marks are used on the site (where, at what size, in which colours, with how much clear space).

## Colors

**In Paper.** The palette is on "Color / Shades"; what each colour is for is on "Color / Light" and "Color / Dark", and those roles are the file's 364 colour tokens.

**Decided (Ronny, Nov 17, 2026):** the site ships in both light and dark. It is designed one mode at a time, dark first: boards and components are drawn in dark, and light follows once dark is done.

**Decided (Ronny, Nov 18, 2026):** a first-time visitor sees the mode their device is set to. A two-way toggle on the site switches between light and dark, and the choice is remembered on that device.

**Not decided:** where the toggle sits.

### Palette

Sev's five colours are **Green `#027F51`**, **Amber `#FBB040`**, **Blue `#03466F`**, **Cream `#FFE8C5`** and **Brown `#542404`**. Each has lighter and darker shades on the same tint; the full list is in the front matter.

- A step number is the same brightness in every ramp: Green, Amber, Blue, Red and Neutral run 50 to 950.
- **Red is new, for errors.** It is not one of Sev's.
- **Neutral** is a warm gray with Cream's tint. It has two extra steps: 150 (`#D3D0CB`), light mode's pressed surface, and 1000 (`#110F0D`), the dark page.
- **White** (`#FFFFFF`) is light mode's raised surfaces.
- **Cream** has four steps, 50 to 300. It is Sev's brand colour and is not used by any role: the light page moved to Neutral 50 (Ronny, Nov 19, 2026).
- **Brown** is one colour, with no ramp.

### Roles

A component uses a role, never a palette step. A role token is named `--color-<mode>-<kind>-<family>-<level>`, with `-hover` or `-pressed` added for a state:

- **mode:** `light` or `dark`.
- **kind:** `background`, `text`, `icon`, `border`, `utility`.
- **family:** `base` (the page and its surfaces), `neutral`, `brand`, `success`, `warning`, `danger`, `info`, `disabled`; plus `elevated` and `selected` for backgrounds, `link` for text, `focus` and `selected` for borders.
- **level:** `default`, `secondary`, `tertiary`; for text and icons on a fill, `on`, `on-secondary`, `on-tertiary`.

Brand and Success are both Green; Warning is Amber; Danger is Red; Info is Blue. A family's Tertiary background is transparent until hovered or pressed; Base's is not.

**Decided (Ronny, Nov 19, 2026), from the "Success 9" boards:** Success is green and means something is done ("Link copied"). Info is blue and means waiting on someone ("Request sent", the shop hasn't replied); blue never means done or in stock. The main button stays Brand green. A fact about a shop's stock keeps neutral words and only its icon is green: In stock is `text-base-secondary` words with an `icon-success-default` check.

The roles every screen uses:

| Role                                    | Light     | Dark      |
| --------------------------------------- | --------- | --------- |
| `background-base-default` (the page)    | `#F7F5F1` | `#110F0D` |
| `background-base-secondary`             | `#FFFFFF` | `#1C1A18` |
| `background-base-tertiary`              | `#DFDCD7` | `#2E2C29` |
| `background-elevated-default`           | `#FFFFFF` | `#2E2C29` |
| `background-brand-default`              | `#027F51` | `#027F51` |
| `background-disabled-default`           | `#DFDCD7` | `#423F3B` |
| `text-base-default`                     | `#1C1A18` | `#F7F5F1` |
| `text-base-secondary`                   | `#423F3B` | `#DFDCD7` |
| `text-base-tertiary`                    | `#57534E` | `#C7C3BE` |
| `text-disabled-default`                 | `#827E78` | `#99958F` |
| `text-brand-on` (text on a brand fill)  | `#EDF8F1` | `#EDF8F1` |
| `text-link-default`                     | `#165886` | `#9FCAEE` |
| `text-link-hover`                       | `#03466F` | `#65B4F2` |
| `border-base-default`                   | `#B0ACA5` | `#423F3B` |
| `border-base-secondary`                 | `#6C6863` | `#99958F` |
| `border-base-tertiary`                  | `#423F3B` | `#C7C3BE` |
| `border-focus`                          | `#423F3B` | `#C7C3BE` |
| `utility-scrim`                         | `#110F0D80` | `#110F0DB3` |
| `utility-blanket`                       | `#110F0D33` | `#110F0D66` |
| `utility-overlay`                       | `#FFFFFFD9` | `#110F0DD9` |

For any other role, read the token from Paper: `get_tokens` with `types: ["color"]` and a `namePattern` such as `--color-dark-text-danger-*`. Copy the value; never work one out from a neighbour.

### Rules on the boards

- **Text contrast.** Default, Secondary and Tertiary text pass 4.5:1 on every Base background, except Disabled.
- **Icon contrast.** Brand, Success, Warning and Danger icons are 3:1 or more on every Base background. Base, Neutral, Disabled and every On icon match Text.
- **Border contrast.** Every border is 3:1 or more on every Base background, except three that are not held to it: Base Default, Disabled Default and each family's Tertiary.
- **Coloured text in dark** (Brand, Success, Warning, Danger) is one shade, 200, at every level.
- **Coloured text in light** (Brand, Success, Warning, Danger, Info) is one shade, 700, at Default, Secondary and Tertiary; the lowest it measures on a light Base background is 4.71:1. Its On roles keep their own shades.
- **On roles pair with their own fills.** `text-brand-on` goes on `background-brand-default`, `on-secondary` on the Secondary fill, and so on.
- **Status messages carry an icon or a label;** colour alone never carries the state.
- **Links are always underlined,** except a link drawn as a button ("Go to shop"), which looks like the button and has no underline (Ronny, Nov 19, 2026).
- **Focus ring:** `border-focus`, outside the control, with a gap of the surface colour between ring and control. It is grey, as Emil's `ui-polish` asks (grey, black or white, never a brand or link colour): the token points at `border-base-tertiary`, Neutral 800 in light and Neutral 200 in dark (Nov 19, 2026).
- **Selected:** Brand Secondary fill (its hover and pressed for those states), Brand Default border, Brand On-secondary text.
- **Elevated** is for dialogs, menus and popovers; its hover and pressed are for menu items.
- **A soft (Secondary) fill on a third-level surface** (`neutral-100`, `neutral-900`) takes a border: its family's Secondary border if it is not interactive, its Default border if it is, and any disabled button with a fill (Primary, Neutral and Danger alike) takes `border-disabled-default` there, since the light Disabled fill is the same Neutral 100 as the third surface.
- **No link or focusable control sits on a Neutral Secondary fill,** in either mode.
- **Pressed.** Where the next step is not available, pressed goes the other way from hover (pushed in): in dark, that is Base Tertiary, Neutral and Elevated. In light, Base Tertiary pressed keeps the hover fill and adds an inset `border-base-tertiary-pressed`.

## Typography

**Decided (Ronny, Nov 17, 2026).** The Typography board holds each style's sample and its full table of rules.

### Font family

1. **Texturina** (`--font-display`): card names and headings only: page titles and section headings. Always SemiBold (600), with no added letter spacing: its optical-size axis already adjusts the letters to each size.
2. **Commissioner** (`--font-text`): everything else, shop names included. Weights 400, 500 and 600.

There is no third font. Search syntax shows in Commissioner.

### Hierarchy

Ten styles on seven sizes. From 16 up: 20, 24, 32. Nothing on the site uses a size that is not listed here.

| Style            | Family       | Size / line | Weight           | Tracking | Used for                                                              |
| ---------------- | ------------ | ----------- | ---------------- | -------- | --------------------------------------------------------------------- |
| Title            | Texturina    | 32 / 36     | 600              | 0        | The one title of a page; a card's name on its own page                |
| Heading          | Texturina    | 24 / 28     | 600              | 0        | Section headings inside a page                                        |
| Card name        | Texturina    | 20 / 24     | 600              | 0        | The best match: the first search result                               |
| Card name, small | Texturina    | 16 / 20     | 600              | 0        | Other search results, autocomplete, a shop's stock; two lines at most |
| Body             | Commissioner | 16 / 24     | 400 (strong 600) | 0        | Reading text; shop names in strong; links underlined                  |
| Input            | Commissioner | 16 / 24     | 400              | 0        | Text people type; never below 16 on phones                            |
| Price            | Commissioner | 16 / 24     | 600              | 0        | Prices and stock counts; equal-width digits                           |
| Label            | Commissioner | 14 / 20     | 500              | 0        | Buttons, filter chips, tabs, menu items                               |
| Caption          | Commissioner | 13 / 18     | 400              | 0        | Set and number, type line, distance, updated, price credit            |
| Tag              | Commissioner | 12 / 16     | 600              | 0.06em   | Set code, condition, finish; capitals                                 |

Paper tokens, one set per style: `--text-<style>`, `--leading-<style>`, plus `--font-display`, `--font-text`, `--font-weight-regular|medium|semibold` and `--tracking-tag`.

### In code

- **Units.** Sizes are rem (px ÷ 16: 0.75, 0.8125, 0.875, 1, 1.25, 1.5, 2rem). Line heights are unitless ratios, e.g. `line-height: calc(28 / 24)`. The px values above are what those give at the default 16px root.
- **Font files.** Self-hosted woff2: Texturina, and Commissioner 1.012, the designer's own release, which has the equal-width digits prices need.
- **Set once for the whole site:** `font-synthesis: none`; `-webkit-font-smoothing: antialiased` and `-moz-osx-font-smoothing: grayscale` on the root; `font-optical-sizing: auto` (Texturina's size axis, 12–72).
- **Prices** use `font-variant-numeric: tabular-nums` and never wrap.

### What the board states as behaviour

How text wraps is stated on the board in words, with its browser test (`docs/agents/design.md`, "A Paper board states behaviour"). For card names: a name breaks after " // " first, then at spaces. The test runs four names (Fable of the Mirror-Breaker // Reflection of Kiki-Jiki; Kiki-Jiki, Mirror Breaker; Eight-and-a-Half-Tails; Asmoranomardicadaistinaculdacar) at 320, 360, 375 and 390px wide, at 100% and 200% text size, in Chromium and WebKit.

Each style's other rules (wrapping, clamping, placeholder, digits) are in its table on the Typography board. Read the cell before building with the style.

## Layout

### Spacing system

**In Paper (Nov 17, 2026).** Claude chose the steps and their roles; three review rounds and an alignment review checked them against the examples. Ronny has seen the board and directed how it is drawn; the steps may still be adjusted.

Seven steps. A token's name is its px ÷ 4. Every gap and padding on the site is one of these.

| Token          | px  | rem  | Used for                                                                                                                                                                                              |
| -------------- | --- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--spacing-1`  | 4   | 0.25 | A name and the caption under it; lines inside one row.                                                                                                                                                |
| `--spacing-2`  | 8   | 0.5  | Icon to label; tag to tag.                                                                                                                                                                            |
| `--spacing-3`  | 12  | 0.75 | A heading to its content; row to row in a list; padding inside a control.                                                                                                                             |
| `--spacing-4`  | 16  | 1    | The page gutter; padding inside a card or panel; between controls in a row; a field to the controls under it; the least space between the two ends of a row (a name and its price, a caption and its tags). |
| `--spacing-6`  | 24  | 1.5  | Between groups inside a section.                                                                                                                                                                      |
| `--spacing-8`  | 32  | 2    | Between sections of a page.                                                                                                                                                                           |
| `--spacing-12` | 48  | 3    | Above and below a page's main block.                                                                                                                                                                  |

- **Closer means related.** Lines of one row sit 4 apart; a heading 12 above its content; rows 12; groups 24; sections 32.
- **Units.** In code each step is rem, so spacing grows with the reader's text size. The one exception is the page gutter ("The phone").
- **A step exists only when a design uses it.** 2 and 64 were tried and dropped because nothing drawn used them. Larger steps join the scale when the first wide screen is designed.
- **A row holding a name and a price** is baseline-aligned and exactly as tall as the name's line height; the price must not stretch it.

### The phone

**Decided (Ronny, Nov 17, 2026).** Boards are drawn on a phone 375 wide with 16 a side, so content is 343 wide.

- `--container-phone` is 375px. It is the width boards are drawn at and **not a max-width**: the site fills any phone, with 16 a side.
- **The gutter stays 16 at every text size (Ronny, Nov 18, 2026).** It is the one spacing use fixed in px: at 200% text a rem gutter would be 32 a side and take 32 of width from the content just when the words are largest. Every other gap grows with the text.
- The phone example is 375 × 812: 56 at the top and 32 at the bottom belong to the device, leaving a screen of 375 × 724. The 56 and 32 are the device's own areas, not steps on the spacing scale.

### Reading column

`--container-text` is 640px (40rem): the widest a column of reading text gets.

### Touch targets

**Decided (Ronny, Nov 18, 2026).** The smallest tappable control is 44 tall and 44 wide. A Label reaches it with the control padding: 12 + 20 + 12.

### Short pages

**Decided (Ronny, Nov 18, 2026).** When a page's content is shorter than the screen, the footer sits at the bottom of the screen, as the Spacing board draws it.

### Not decided

- **Wide screens:** page width, columns, breakpoints. A layout gets a token when its first wide screen is designed.

## Elevation & Depth

**Not decided.** No shadow, blur or layering rule exists. It is decided when the first menu is drawn, from how it looks on the dark page (Ronny, Nov 18, 2026).

What colour already provides (**In Paper**): an `elevated` background for dialogs, menus and popovers, and three utilities, `scrim`, `blanket` and `overlay`. What each utility is for is not written on a board.

## Shapes

### Radius steps

**In Paper (Ronny, Nov 18, 2026).** Four steps, the ones on the reference Ronny brought in. He may still adjust them once buttons and cards are drawn.

| Token            | px   | rem  |
| ---------------- | ---- | ---- |
| `--radius-small` | 4    | 0.25 |
| `--radius-base`  | 8    | 0.5  |
| `--radius-large` | 16   | 1    |
| `--radius-full`  | 9999 | n/a  |

- **Full** is a circle or a pill: the corner is as round as the shape allows.
- **Units.** In code Small, Base and Large are rem, like spacing, so a corner grows with the reader's text size.
- **Which step a component takes** is decided when the component is drawn.

### Nested corners

**Decided (Ronny, Nov 18, 2026): nested radius is concentric.** When a rounded shape sits inside another, padded from its edge, the two corners share one centre:

**inner radius = outer radius − the padding between them.**

- **The container takes a step; the inner corner is worked out, never copied.** It is the one radius that need not be a step: inside a Large container padded by 4, the corner is 12. In code it is the difference of the two tokens, so it holds at every text size.
- **Never below zero.** Once the padding is as large as the container's radius, the inner corner is square.
- **Past a padding of 24 the rule stops.** The two shapes read as separate, and each takes a step of its own.
- **Full inside Full stays Full.**

Inside a Large container, as the board draws it:

| Padding | Inner corner              |
| ------- | ------------------------- |
| 4       | 12                        |
| 8       | 8                         |
| 12      | 4                         |
| 16, 24  | 0                         |
| 32, 48  | separate: its own step    |

The board also states the browser test that proves it.

### Not decided

- **Which step a container takes,** and the step of a shape that is not nested: with each component.

The radii of the boards' own chrome (panels, note cards, the phone frame) are the boards' drawing, not the site's, and are not held to the rule.

## Icons

**Decided (Ronny, Nov 18, 2026).** The Icons board (**In Paper**) shows each pairing on the dark page and the light page.

- **The set is [Lucide](https://lucide.dev).** Its licence (ISC) allows changing the icons, and an icon is redrawn where the site wants a different feel.
- **An icon is as tall as the line of text beside it,** on three sizes: 16, 20 and 24. Beside a Caption, whose line is 18, it is 16: the largest size that fits the line.
- **An icon's stroke is as heavy as the letters beside it:** the step (1, 1.5 or 2px) nearest the stroke of those letters. In code that is Lucide's `strokeWidth` with `absoluteStrokeWidth`.

| Beside             | Size, weight        | Letter stroke | Icon | Stroke |
| ------------------ | ------------------- | ------------- | ---- | ------ |
| Caption            | 13px, 400           | 1.07px        | 16   | 1      |
| Tag                | 12px, 600, capitals | 1.71px        | 16   | 1.5    |
| Label              | 14px, 500           | 1.50px        | 20   | 1.5    |
| Body               | 16px, 400           | 1.32px        | 24   | 1.5    |
| Body strong, Price | 16px, 600           | 2.03px        | 24   | 2      |

Letter strokes are measured in Chromium from the Commissioner variable font: the width of a vertical stroke as a share of the font size (0.0825 at 400, 0.107 at 500, 0.127 at 600; capitals at 600 are 0.143), times the style's size.

- **Emil Kowalski's icon rules decide what is not written here** (`design-foundations`, `icons-and-illustrations.md`; the `design-router` skill loads it): one icon library, round caps, whole-pixel positions, 6 to 8 between an icon and its label, one meaning per icon. The stroke rule above is his: match an icon's stroke to the weight of the text beside it. His rule that a small icon's stroke is thinner than a large one's is not followed to the letter, because here the smaller text is the bolder text and the two cannot both hold.
- **An icon beside a label is aligned by eye** (Emil's `ui-polish`, "Align by eye, not by math"; Ronny, Nov 19, 2026). Each Lucide glyph leaves a different empty margin in its square box, so the box is cropped to the drawing: 10 to 15% of the icon's size shows on each side (2 to 3px at 20), centred. The icon's side of the button is padded one spacing step less than the label's (12 beside 16). `npm run icon:balance` checks a button from Paper's `get_jsx`.
- **Everything else that is centred by eye follows Ronny's picks** (Nov 19, 2026): he has judged 37 cases, most on the "Optical alignment tests" page, one axis and 1px steps at a time. The picks and the rules they back are in `.claude/skills/optical-alignment/picks.json`, and the `optical-alignment` skill says how to apply one and how to ask him about a new case. In short: a thin mark shorter than its label drops 1px after the label; a pointed mark alone in a button moves 1px toward its point; a left-heavy mark alone in a button moves 1px away from its ink; text in a pill sits 1px right of the box's centre, but a label in a round-ended button stays at plain centring; a mark beside two lines of text centres on the first line; a button beside a two-line block sits 1px below the block's centre; a tall or solid mark, and a symmetric one, stay where plain centring puts them. A case with no rule is put to Ronny, never guessed.

**Not decided:**

- **Card and set symbols.** They come with the card data and are not part of this set.
- **An icon beside a card name or a heading** (Texturina). An icon with no text beside it has picks for its position (above), but its size and stroke are not decided.

## Motion

**Not decided:** durations, easing, and what animates.

**Decided (Ronny, Nov 18, 2026):** motion starts with the button. Its hover and press set the first duration and easing, proven on `/motion-test`; later components reuse them or add a step.

## Components

**The first component is the button (Ronny, Nov 18, 2026).** Each component starts from the frame Ronny brings into Paper from Simple Design System, as the Shapes board did. The pieces it lacks (a search result, a stock line, the search bar) get a starting point agreed when they come up.

**The button is In Paper** (second draft) on the "Button" board, with "Button · Light" beside it. It has seven kinds (Primary, Neutral, Outline, Subtle, Link, Danger, Danger subtle), six states, Medium (44) and Small (36, with a 44 tap area), icons before and after the label, a menu button, on and off, and four ways to lay buttons out on a phone. Decided on it so far:

- **The main button is Brand green** (Ronny, Nov 19, 2026, from the "Success 9" boards; see "Roles").
- **A link drawn as a button** ("Go to shop") has no underline ("Rules on the boards").
- **An icon beside a label is aligned by eye** ("Icons").
- **The focus ring is grey** ("Rules on the boards").

**Not decided.** Every other component and every screen, the search bar included: the one approved on Nov 14, 2026, predates the fresh start and is removed from the code.

**Kept from it (Ronny, Nov 17, 2026): the shuffle icon animation.** The deck-search icon, three cards that shuffle and then find one, is in `src/components/search-icon/` and shows on `/motion-test`. Where it goes on the site is not decided.

The phones on the Typography and Spacing boards are **examples, not designs.** They show the type styles and the spacing steps on plausible content (search results, a card's page). The board says so: "Type only, in one text colour: this is not a screen design." Take the styles and the gaps from them; do not build their layout as a screen.

How a component gets designed: `docs/agents/design.md`, "Order".

## Known gaps

Everything marked **Not decided** above, gathered so a builder can see what to ask before starting:

- **Mode:** where the toggle sits. Typography, Spacing, Shapes and Button have light copies ("· Light" boards, Nov 19, 2026); later boards need theirs.
- **Brand marks:** how the wordmark and mascot are used on the site.
- **Shapes:** which step each component takes.
- **Elevation:** shadows, and what the three utility colours are for.
- **Icons:** card and set symbols, and an icon with no text beside it or beside Texturina.
- **Motion:** durations, easing, what animates.
- **Layout:** wide screens and breakpoints.
- **Components and screens:** the button is In Paper and awaits approval. Every other component and every screen is Not decided.
- **May still be adjusted:** the parts of each board marked In Paper. The individual rules Ronny has approved are marked Decided.
- **Code:** none of these tokens is in the site's code.
