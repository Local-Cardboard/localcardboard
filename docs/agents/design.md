# Designing with Ronny

How a Paper board is made, read, changed, and reviewed. `src/app/globals.css` is canonical for executable design tokens (decision 131), `DESIGN.md` is the status and rules record, and Paper file `01M7VPWFBX6VAVTZSGFEAP44JT` is the visual workshop where tokens are mirrored for sketches. Read `DESIGN.md` before any design work.

Cleared again on Nov 19, 2026, for the second fresh start (`DESIGN.md`, "The second fresh start").

## The file

Paper file "Local Cardboard – Fresh start v2", fileId `01M7VPWFBX6VAVTZSGFEAP44JT`. Its boards, so nobody calls `get_basic_info` to find one:

| Page | Board | Node  |
| ---- | ----- | ----- |
| Design System (`p-1-0`) | Fonts | `1-0` |
| Design System (`p-1-0`) | Search bar | `G-1` |
| Home screen (`p-5-0`) | Landing · resting | `SY-1` |
| Home screen (`p-5-0`) | Landing · search open | `WX-1` |
| Home screen (`p-5-0`) | Search Palette Flow | `54E-0` |
| Home screen (`p-5-0`) | Search Palette Flow · Dark | `75H-2` |
| Home screen (`p-5-0`) | Surfaces | `6TH-1` |
| Home screen (`p-5-0`) | Search Palette · Printings · States & loading | `731-2` |

The home screen boards on page `p-5-0` are the `/prototypes/landing` prototype at 1440 px wide, measured in Chromium on Nov 30, 2026: the resting screen, and the screen with the search palette open over the scrim. Desktop only; no phone board. Page `p-5-0` also holds the search palette's preview-pane exploration boards (the sketch board and the printing-picker, stock, set-picker, rows, and "Grouped picker" rounds).

The search palette is **Decided** (`DESIGN.md`, "Components"), and **Search Palette Flow** holds it at 720 × 576 px, one frame a step: Search Palette · Cards (`10P-1`), Search Palette · Printings Grid/Detail (`4IO-1`), Search Palette Printings · No stock Grid/Detail (`4VZ-1`), Search Palette · Sets (`4QZ-1`), Shops preview · 6 Stock card (`5ZI-1`) and the Cards step's states (`6R0-1`). `DESIGN.md` calls the first two the **Search Palette** and **Search Palette Printings** boards. Its text is bound to the `--text-palette-<role>` tokens, so read a part's type role from the board (`get_computed_styles`), not from a screenshot. Search Palette Flow · Dark is the same flow in the dark theme, Surfaces (`6TH-1`) holds the elevation and outline tokens, and Search Palette · Printings · States & loading is the board `DESIGN.md` names "Printings step · states and loading" ("Skeletons").

Its tokens mirror shadcn's theme names from `src/app/globals.css` (`--font-sans`, `--font-heading`, `--background`, `--primary`, `--radius`, and the spacing, radius, and typography tokens as they are added), so sketches stay aligned with code (decision 131; issue #495).

The type, spacing and container tokens (`--text-*`, `--text-*-line-height`, `--font-weight-*`, `--spacing-*`, `--container-6xl`) copy Tailwind's defaults, which the code uses without declaring them in `src/app/globals.css`. A spacing step with a dot is written with an underscore (`--spacing-1_5` is Tailwind's `1.5`). They are placeholders: outside the search palette, sizes and spacing are still **Not decided** (`DESIGN.md`). The search palette's own type roles (`--text-palette-*`, **Decided**) and the spacing, radius, container and surface tokens (`--space-*`, `--radius-*`, `--search-palette-*`, `--shadow-*`, **In Paper**) are mirrored from `src/app/globals.css` under the code's names, with a single dash before a type role's suffix (`--text-palette-row-line-height`).

The first fresh start's file, "Local Cardboard – Fresh start" (`01M7M0ZZZG5YC3XRDTZ9DZA0SN`), is left as it was. Take nothing from it but the fonts.

## Who does what

- **Ronny leads.** He decides what is drawn next, and picks and approves.
- **A component starts from shadcn's.** Draw the shadcn component in Paper and restyle it there; the code takes it with `npx shadcn add` and the tokens in `src/app/globals.css` (`DESIGN.md`, "Components"; decision 131).
- **Several builders can share a board, one node each.** Tested Nov 19, 2026: two agents each wrote eight rows into one frame at the same moment, and all sixteen landed, none lost or doubled, each builder's rows in its own order; their edits to different nodes both held. When two builders change the same node, the later write wins with no warning. Give each builder its own cards or frames, and never two builders the same node.
- **A three-vendor review** runs when Ronny says "council" (`.claude/skills/council/SKILL.md`).
- **Versions side by side** are drawn only when Ronny asks, each on a board of its own.

## A Paper board states behaviour

Where the site must do something Paper can't show (how a long card name breaks, how a column of prices lines up), the board states two things:

- the behaviour the site must show, in words;
- the browser test that proves it: which samples, at which widths and text sizes, in which engines (decision 129 says how each engine is driven, Safari included).

The CSS and markup are chosen when the component is built, where they can be run. The first file's Typography board named three ways to keep a card name whole, and each one broke in Chromium and WebKit (Nov 17, 2026).

## Paper's limits

What Paper does differently from a browser.

- **Tokens are px.** Sizes and line heights can't be rem or unitless; the board states the code units in words.
- **No saved text style.** Size, line height and letter spacing can't be bundled, so each style is a set of separate tokens.
- **Fonts are Google Fonts' builds.** Paper loads Google Fonts' Commissioner, which has no tabular figures, so a price column on a board doesn't truly line up even though the self-hosted font in code does.
- **`font-variant-numeric` isn't kept.** Paper turns `tabular-nums` back into the raw `"tnum"` feature tag; the board states the property in its table.
- **No `text-wrap: balance` or `pretty`, and no line clamp.** A break the board needs is set by hand.
- **A no-break space doesn't hold** in a frame that sets `overflow-wrap: anywhere`. Set the line break by hand.
- **A radius can be worked out from two tokens.** Paper keeps `calc(var(--radius-large) - var(--spacing-1))` and `max(0px, calc(…))`, so a worked-out value stays bound, not raw px.
- **A border adds to the padding.** Where the distance to the inner shape must be exactly a step, draw the border as a 1px `outline` with `outline-offset: -1px`.
- **Hiding and re-showing a layer can unpin its children.** Absolutely placed children lose their fixed positions and slide. After toggling a layer, re-measure its children and set them back.
- **Two paddings set to a token in one call can stay raw px.** Set the left and the right padding in separate calls, then read them back.
- **`find_nodes` doesn't see a colour set on an SVG's paths,** and the path's colour wins over any style on the `<svg>`. To recolour or reshape an icon, replace the `<svg>` with `write_html` in `replace` mode; its `viewBox` and `width` are kept as written, which is how an icon's box is cropped to its drawing.
- **A text node doesn't inherit its font.** Without its own `font-family` it falls back to Inter, whatever its frame sets. Give every text node `var(--font-sans)` or `var(--font-heading)`.
- **`color-mix()` takes one token and `transparent`.** `color-mix(in oklab, var(--foreground) 6%, var(--background))` is dropped; draw it as `color-mix(var(--foreground) 6%, transparent)` on a `--background` surface, which lands within about 1% of the code's colour.
- **A radius token can't multiply.** `calc(var(--radius) * 1.4)` draws as a pill, so `--radius-sm`, `--radius-md` and `--radius-xl` hold the worked px value, and each token's description gives the code's formula. Change them with `--radius`.
- **A double hyphen inside a token name collapses.** Tailwind's `--text-sm--line-height` is stored as `--text-sm-line-height`.
- **`set_tokens` deletes a token** as well as changing one. Deleting a token leaves any style bound to it holding the raw value, so search for uses first.

## Changing a board

- **Read a node's children before replacing or deleting it.** A slot that looks empty can hold Ronny's work: his logo was wiped from one (Nov 7, 2026).
- **Change a node in place.** Replace one only when its structure differs too much to change.

## Reading a board

Call `get_guide` once, with `topic: "paper-mcp-instructions"`, before any other Paper call. `get_guide` takes only `topic`, and `list_resources`, which finds a file, takes none; a call that reads or changes a file takes its `fileId`. Passing `fileId` to either of those two makes the call fail.

Start with the board's outline (`get_tree_summary`), then read one cell at a time (`get_jsx`, `get_computed_styles`, a screenshot of that cell). Two reads grow far larger than what they are usually wanted for: `get_basic_info` returns every token in the file with the list of boards (about 55 KB for the first file's 364 colour tokens), and `get_jsx` on a whole board returned 130 KB for its Typography board. Read the tokens with `get_tokens` and a board cell by cell instead.

## Showing measurements

A board that teaches sizes shows them the way Ronny's reference does (Nov 17, 2026); thin ticks, and labels written on the design, were both unreadable.

- **A gap is a band:** a see-through fill exactly the gap's size, the full width of the example, with a dashed outline. Padding around a rounded shape is banded along its straight edges only, so the corners stay in view.
- **Numbers sit outside the example,** in the margin beside an I-shaped tick exactly as tall as the gap, at the same distance from the example on every side and every example. Only a gap inside a row carries its number on the example, on a patch of the surface colour, clear of the text.
- **One mark colour that isn't in the design** (the first file's was `#C7368F`, lighter on dark). It means one thing: this is a step on the scale. Anything else measured (a device's own areas) is neutral gray. Its numbers are text and pass 4.5:1: on a light board they are a darker `#B42F80` (5.27:1 on the light page), since `#C7368F` is 4.43:1 there.
- **Marks live in one layer named "Measures"** above each example, so the plain example is one click away.
- **Show a roomy example first,** each step once, then the real rows.

## Auditing a board by measurement

A board is sound when all four hold, read from `get_jsx` and `get_node_info`, never from a screenshot:

- every gap, padding and size inside an example is bound to a token;
- every label on the board equals the value it labels;
- every role the board states is shown in an example, and no example contradicts one;
- a token no example uses is dropped, or the board says why it stays.

It also lines up: shared left edges and baselines, table columns at the same x across tables, marks at equal distances on both sides, the same job given the same gap, and the same chrome values as the sibling boards.

**Sample cards, sets and prices are placeholders.** Nobody checks them against the card database or Scryfall: being right there is for the built site (Ronny, Nov 17, 2026).
