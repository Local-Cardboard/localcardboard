# Designing with Ronny

How a board is made, read, changed and reviewed. What the boards hold, and what is and isn't decided, is `DESIGN.md`: read it before any design work.

Cleared on Nov 17, 2026, and being rebuilt with Ronny one rule at a time.

## The file

Paper file "Local Cardboard – Fresh start", fileId `01M7M0ZZZG5YC3XRDTZ9DZA0SN`, page "Design System" (`p-J-0`). Its boards, so nobody calls `get_basic_info` to find one:

| Board             | Node    |
| ----------------- | ------- |
| Logo's            | `NDA-0` |
| Sevs Brand Colors | `LM1-1` |
| Color / Shades    | `LML-0` |
| Color / Light     | `L5R-1` |
| Color / Dark      | `LXH-0` |
| Typography        | `N17-0` |
| Spacing           | `Q39-0` |
| Shapes            | `R08-0` |
| Icons             | `RCI-1` |
| Color / Words     | `Y67-1` |
| Color / Light page | `YOD-1` |
| Button            | `XI5-1` |
| Typography · Light | `Z75-1` |
| Spacing · Light   | `ZP1-1` |
| Shapes · Light    | `1019-1` |
| Button · Light    | `109E-1` |

The "Optical alignment tests" page (`p-L-1`, board `1180-1`) holds the rows Ronny judges by eye; the `optical-alignment` skill says how a row is laid out and how his pick is read and recorded.

## Order

Foundations come before components, and spacing before typography: Typography was drawn before spacing existed, and its examples had to be redone on the scale (Nov 17, 2026). Components are designed one at a time, in Paper first, starting from the frame Ronny brings in (`DESIGN.md`, "Components"). A board's examples use only what earlier boards settled. `DESIGN.md`, "Overview", lists the foundations not yet drawn.

Which mode a board is drawn in first: `DESIGN.md`, "Colors".

Take every size from `DESIGN.md`, the phone's included ("The phone"), and none from a note on another board: a Typography note said 390, and the Spacing board was first built to it.

What is settled next, in order (Ronny, Nov 18, 2026). An item waits until the first thing that needs it is drawn:

1. The button, then the other components one at a time. Each settles its radius step and its states.
2. Motion, with the button's press, in code on `/motion-test`.
3. Elevation, with the first menu, dialog or sheet.
4. The brand marks on the site and where the mode toggle sits, with the header and footer.
5. Screens, phone first; then the light versions.
6. Wide screens and breakpoints.

Before the first board is built in code, its tokens go into Tailwind's theme, ui-sdk's default look comes out and the board's component rules go into `@shadcn/lint`: issue #495 (decision 88).

## Who does what

- **Ronny leads.** Each component starts from the frame he brings into Paper, and he picks and approves.
- **Several builders can share a board, one node each.** Tested Nov 19, 2026: two agents each wrote eight rows into one frame at the same moment, and all sixteen landed, none lost or doubled, each builder's rows in its own order; their edits to different nodes both held. When two builders change the same node, the later write wins with no warning. Give each builder its own cards or frames, and never two builders the same node.
- **Three reviewers, one per vendor.** Before a board goes to Ronny the builder runs the `council` skill (`.claude/skills/council/SKILL.md`): Claude Opus, GPT Sol and Gemini Neon each read the board, back every finding with a read from Paper, and score it out of 10. All three reach Paper and the repo's skills (checked Nov 18, 2026).
- **Which of Emil Kowalski's skills applies** to the step in hand: the `design-router` skill (`.claude/skills/design-router/SKILL.md`). Builder and reviewers load the same row.
- **Versions side by side** are drawn only when Ronny asks, each on a board of its own.

## A Paper board states behaviour

Where the site must do something Paper can't show (how a long card name breaks, how a column of prices lines up), the board states two things:

- the behaviour the site must show, in words;
- the browser test that proves it: which samples, at which widths and text sizes, in which engines.

The CSS and markup are chosen when the component is built, where they can be run. The Typography board named three ways to keep a card name whole, and each one broke in Chromium and WebKit (Nov 17, 2026).

## Paper's limits

What Paper does differently from a browser.

- **Tokens are px.** Sizes and line heights can't be rem or unitless; the board states the code units in words.
- **No saved text style.** Size, line height and letter spacing can't be bundled, so each style is a set of separate tokens.
- **Fonts are Google Fonts' builds.** Its Commissioner has no tabular figures, so a price column on a board doesn't truly line up.
- **`font-variant-numeric` isn't kept.** Paper turns `tabular-nums` back into the raw `"tnum"` feature tag; the board states the property in its table.
- **No `text-wrap: balance` or `pretty`, and no line clamp.** A break the board needs is set by hand.
- **A no-break space doesn't hold** in a frame that sets `overflow-wrap: anywhere`, as the Typography board's panels do. Set the line break by hand.
- **A radius can be worked out from two tokens.** Paper keeps `calc(var(--radius-large) - var(--spacing-1))` and `max(0px, calc(…))`, so the worked-out corner of a nested pair is bound, not raw px.
- **A border adds to the padding.** Where the distance to the inner shape must be exactly a step, draw the border as a 1px `outline` with `outline-offset: -1px`.
- **Hiding and re-showing a layer can unpin its children.** Absolutely placed children lose their fixed positions and slide. After toggling a layer, re-measure its children and set them back.
- **Two paddings set to a token in one call can stay raw px.** Set the left and the right padding in separate calls, then read them back.
- **`find_nodes` doesn't see a colour set on an SVG's paths,** and the path's colour wins over any style on the `<svg>`. To recolour or reshape an icon, replace the `<svg>` with `write_html` in `replace` mode; its `viewBox` and `width` are kept as written, which is how an icon's box is cropped to its drawing.
- **`set_tokens` deletes a token** as well as changing one. Deleting a token leaves any style bound to it holding the raw value, so search for uses first.

## Changing a board

- **Read a node's children before replacing or deleting it.** A slot that looks empty can hold Ronny's work: his logo was wiped from one (Nov 7, 2026).
- **Change a node in place.** Replace one only when its structure differs too much to change.

## Reading a board

Call `get_guide` once, with `topic: "paper-mcp-instructions"`, before any other Paper call. `get_guide` takes only `topic`, and `list_resources`, which finds a file, takes none; a call that reads or changes a file takes its `fileId`. Passing `fileId` to either of those two makes the call fail.

Start with the board's outline (`get_tree_summary`), then read one cell at a time (`get_jsx`, `get_computed_styles`, a screenshot of that cell). Two reads are far larger than what they are usually wanted for: `get_basic_info` returns every token in the file with the list of boards (about 55 KB with 364 colour tokens), and `get_jsx` on a whole board returned 130 KB for Typography. Read the tokens with `get_tokens` and a board cell by cell instead.

## Showing measurements

A board that teaches sizes shows them the way Ronny's reference does (Nov 17, 2026); thin ticks, and labels written on the design, were both unreadable.

- **A gap is a band:** a see-through fill exactly the gap's size, the full width of the example, with a dashed outline. Padding around a rounded shape is banded along its straight edges only, so the corners stay in view (the Shapes board).
- **Numbers sit outside the example,** in the margin beside an I-shaped tick exactly as tall as the gap, at the same distance from the example on every side and every example. Only a gap inside a row carries its number on the example, on a patch of the surface colour, clear of the text.
- **One mark colour that isn't in the design** (the Spacing board's is `#C7368F`, lighter on dark). It means one thing: this is a step on the scale. Anything else measured (a device's own areas) is neutral gray. Its numbers are text and pass 4.5:1: on a light board they are a darker `#B42F80` (5.27:1 on the light page), since `#C7368F` is 4.43:1 there.
- **Marks live in one layer named "Measures"** above each example, so the plain example is one click away.
- **Show a roomy example first,** each step once, then the real rows.

## Auditing a board by measurement

A board is sound when all six hold, read from `get_jsx` and `get_node_info`, never from a screenshot:

- every gap, padding and size inside an example is bound to a token, except an icon's cropped width, which `npm run icon:balance` checks instead;
- every label on the board equals the value it labels;
- every role the board states is shown in an example, and no example contradicts one;
- a token no example uses is dropped, or the board says why it stays;
- every rounded shape drawn inside another is concentric with it (`DESIGN.md`, "Nested corners"): read both radii and the padding, and inner = outer − padding, or 0; past a padding of 24 each shape has a step of its own.
- every button with an icon and a label passes `npm run icon:balance -- --all <file>`, given the `get_jsx` of each card saved to a file (`DESIGN.md`, "Icons").

It also lines up: shared left edges and baselines, table columns at the same x across tables, marks at equal distances on both sides, the same job given the same gap, and the same chrome values as the sibling boards.

**Sample cards, sets and prices are placeholders.** Nobody checks them against the card database or Scryfall: being right there is for the built site (Ronny, Nov 17, 2026).
