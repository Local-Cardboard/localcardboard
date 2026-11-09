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
- The file is "Local Cardboard – Site". Pages, top to bottom: `00 Read me`, `01 Moodboard`, a divider, `10 Components`, a divider, `98 Flow map (retired)`, `99 Archive`. `20 Screens` is added, under `10 Components`, when the first screen is put together. No tool deletes a page; that's Ronny's.
- **House rules ("Paper workspace house rules", #226, revised Nov 8).** The page is the view Ronny works in, so its layout is part of the design:
  - **Components page.** One section per screen, in the player's path (Search, Results, Card view, Shop page), each under a full-width `Section / <Screen>` heading. A component sits in the section of the screen where it first appears; its label says where else it's used.
    The page now holds an example layout (tagged *Example layout · placeholders only*); the session that starts the first real component archives it first.
  - **A row per component**, left to right: label card (name, one line on what it does, status: *Not started*, *In progress* or *Approved*), Ronny's sketch or marked-up reference, `v1`, `v2` …, the approved version named `v<n> · approved`, then a notes card naming its parts and the states it was tried with. A caption under every version says what changed and carries Ronny's note; the approved one starts with **APPROVED**. New versions go at the right end of their row. Rejected versions stay until the component is approved, then move to `99 Archive`.
  - **Real phone size.** Every version is a 375px-wide dark artboard showing the component as it sits on the phone, margins included, so it drops into a screen unchanged.
  - **Labels never look like the site.** Headings, label cards, captions and notes sit outside the design artboards on light-gray cards, in IBM Plex Sans, which the designs never use. Grays only.
  - **Screens page** works the same way: one row per screen in flow order, label card first, captions under versions. Screens are built from copies of approved components; Paper has no live components yet, so when an approved component changes, every screen using it is rebuilt as a new version and the old one archived.
  - **Names.** `<Component> / Label`, `/ Sketch`, `/ v<n>`, `/ v<n> · approved`, `/ v<n> / Caption`, `/ Notes`; `Section / <Screen>`. Layers inside a version are named after the code's parts.
  - **Columns.** Label 280px at x 0, versions 375px from x 360 with 80px gaps, notes 240px. Paper places new artboards anywhere, so move each with `update_styles` `left`/`top` straight after creating it.
  - Work only on the page your task names. `01 Moodboard` gets references only when Ronny asks.
  - Never delete an artboard; archive it with the date in its name (`YYYY-MM-DD · <name>`).
  - Before changing anything you didn't make in this task, read its children and check it and its parents for locks (a lock doesn't stop the MCP); work on a copy if in doubt.
  - Read `get_basic_info` first, pass `pageId` explicitly, and end with `finish_working_on_nodes`. Paper can't screenshot a whole page, so check each artboard and the positions `get_basic_info` reports.
  - Tokens come from "Type, spacing and gray systems" (#229) once its values are settled, not before.
  - When the rules change, update this section and the `00 Read me` artboard in the same task.
- **Paper's built-in style guide** (light mode, mood words, Swiss type) loses to `DESIGN.md`. Keep its working habits: build piece by piece and screenshot to check.
- **Big SVGs** (Sev's logo files are 60–100 KB) are reused with `<x-paper-clone node-id="...">`, not pasted; recolour a clone's paths with `update_styles` `{fill: ...}`.
- **Layout gotchas:**
  - Paper ignores `position` and `zIndex` on a flex child that isn't absolutely positioned. To overlap two blocks, give the lower one a negative top margin and the upper one `overflow: hidden`.
  - Card images placed by URL are stretched to their box, so keep the box at Scryfall's 488×680.
