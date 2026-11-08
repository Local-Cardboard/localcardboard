# Designing screens

How sessions work on the site's look with Ronny. Ronny leads the look: start from his sketch or his marks, take one small step at a time, and show each step before the next.

## Where we are (Nov 8, 2026)

Every decision about the look was rolled back. The look is now designed **one component at a time**, not as a whole screen. "Component-first design" (#233) settles:

- which components, and in what order;
- what "done" means for one;
- where each is designed;
- how components come together into screens.

Do no look work until it's resolved. The rolled-back work is in git history and on "Style exploration: the site's look" (#228).

## Read first

- `DESIGN.md`: Ronny's brief (users, tasks, principles, ethics, phone floor, failure checklist, known hard content), and the working rules for the look.
- Issues:
  - #233: component-first design.
  - #213: how we design the screens.
  - #226: Paper house rules.
  - #229: type, spacing and gray systems.

## Who decides

- **Ronny** designs the screens and decides the look. Put choices to him, each with a recommendation.
- **Sev** does the logo, mascot, wordmark and colour. Design in **grayscale** until Ronny says otherwise, and never ask Ronny about colour. Choose gray values yourself.
- **Sev's logo is never textured.** Showing Sev's black artwork in light gray on the dark ground is allowed; it isn't a colour change.

## Paper

- Paper runs on Ronny's Mac. The MCP reaches it through an SSH tunnel: "connection refused" means the tunnel is down, and a timeout means Paper isn't answering. Wait for Ronny to bring it back.
- The file is "Local Cardboard – Site". Pages:
  - `00 Read me`, `01 Moodboard`, `02 Flow map`
  - `10 Search`, `11 Results`, `12 Card view`, `13 Shop page`
  - `99 Archive`

  All earlier work, the moodboard and Sev's logo files included, is on `99 Archive` (Nov 8). The other pages are empty until Ronny asks. No tool can delete a page, so that's Ronny's.
- **House rules (#226):**
  - Work only on the page your task names.
  - Never delete an artboard; archive it with the date in its name (`YYYY-MM-DD · <name>`).
  - Before changing anything you didn't make in this task, read its children and check for locks; work on a copy if in doubt.
  - Name artboards `<Screen> / <Stage> / v<n>`, and name layers after the code's parts.
  - Read `get_basic_info` first, pass `pageId` explicitly, and end with `finish_working_on_nodes`.
- **Paper's built-in style guide** (light mode, mood words, Swiss type) loses to `DESIGN.md`. Keep its working habits: build piece by piece and screenshot to check.
- **Big SVGs** (Sev's logo files are 60–100 KB) are reused with `<x-paper-clone node-id="...">`, not pasted; recolour a clone's paths with `update_styles` `{fill: ...}`.
- **Layout gotchas:**
  - Paper ignores `position` and `zIndex` on a flex child that isn't absolutely positioned. To overlap two blocks, give the lower one a negative top margin and the upper one `overflow: hidden`.
  - Card images placed by URL are stretched to their box, so keep the box at Scryfall's 488×680.
