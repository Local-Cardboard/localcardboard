# Designing screens

How sessions work on the site's look with Ronny. Ronny leads the look: start from his sketch or his marks, take one small step at a time, and show each step in Paper before the next.

## Read first

- `DESIGN.md`: Ronny's brief, the spec every screen is judged against. Never let a tool overwrite it.
- `PRODUCT.md`: Impeccable's product record, built from `DESIGN.md`.
- `.impeccable/surfaces/src-app-page-tsx.md`: the landing page's brief and direction contract.
- Issues: #228 (style exploration; its latest comments hold the current working rules), #226 (Paper house rules), #213 (how we design the screens), #229 (type, spacing and gray systems, written up after the look is settled).

## Who decides

- **Ronny** designs the screens and decides the look. Put choices to him, each with a recommendation.
- **Sev** does the logo, mascot, wordmark and colour. Design in **grayscale** until Ronny says otherwise, and never ask Ronny about colour. Choose gray values yourself.
- **The logo is never textured.** Showing Sev's black artwork in light gray on the dark ground is allowed; it isn't a colour change.

## Where we are (Nov 7, 2026)

- **One feature at a time:** the landing page, meaning what a player sees on opening the site, before a search. Other states (typing, no location, no stock), other screens and flow maps wait until Ronny calls for them.
- **The working draft** sits on Paper's `10 Search`. The direction is Display Case (glass case at a shop counter):
  - Sev's wordmark in the header.
  - Sev's grinning-card mascot as dim gray ASCII, turned mid-spin, in the background at the top. The search bar overlaps its lower part with a translucent fill.
  - A trending shelf of cards with off-white price-tag stickers.
  - The draft is not a final screen; Ronny and Claude refine it until the look is right.
- **Versions:** each agreed change is a new copy, `Search / Sketch: Display Case / v<n+1>`. The old one moves to `99 Archive`, renamed `YYYY-MM-DD · Search / Display Case / v<n>` and placed at the right end of the archive's newest row. `10 Search` only ever holds the current draft.
- **Card images are gray "Card image" boxes** (488×680 ratio) until the layout is right. Real Scryfall images come back after (Ronny's call; it pauses #226's real-images rule for this stage).
- **The spin** is judged in code, not in Paper; one still frame is enough.
- **Once Ronny says the look is right:**
  1. Build the landing page in code on `design`, with the spinning mascot, at true phone size.
  2. Ronny checks it on his phone.
  3. Write up #229 from the result.

## Paper

- Paper runs on Ronny's Mac. The MCP reaches it through an SSH tunnel: "connection refused" means the tunnel is down, and a timeout means Paper isn't answering. Wait for Ronny to bring it back.
- The file is "Local Cardboard – Site". Pages:
  - `00 Read me`, `01 Moodboard`, `02 Flow map`
  - `10 Search`, `11 Results`, `12 Card view`, `13 Shop page`
  - `99 Archive`
  - Pages 00, 02 and 11–13 stay empty until Ronny asks. The "Taste-skill search test" page is empty and is Ronny's to delete; no tool can delete pages.
- **House rules (#226):**
  - Work only on the page your task names.
  - Never delete an artboard; archive it with the date.
  - Before changing anything you didn't make in this task, read its children and check for locks; work on a copy if in doubt.
  - Name artboards `<Screen> / <Stage> / v<n>`, and name layers after the code's parts (`SearchBar`, `PriceTag`).
  - Read `get_basic_info` first, pass `pageId` explicitly, and end with `finish_working_on_nodes`.
- **Paper's built-in style guide** (light mode, mood words, Swiss type) loses to `DESIGN.md`. Keep its working habits: build piece by piece and screenshot to check.
- **Sev's logo SVGs** are on `01 Moodboard`, in the "Logo (working, from Sev)" artboard:
  - The horizontal wordmark.
  - The card with the wordmark on it.
  - The grinning card (the mascot).

  To use one, clone it with `<x-paper-clone node-id="...">` rather than pasting its markup (each is 60–100 KB). Recolour the clone's paths with `update_styles` `{fill: ...}`.
- **Layout gotchas:**
  - Paper ignores `position` and `zIndex` on a flex child that isn't absolutely positioned. To overlap two blocks, give the lower one a negative top margin and the upper one `overflow: hidden`.
  - Card images placed by URL are stretched to their box, so keep the box at 488×680.

## The ASCII mascot

`docs/agents/design-ascii-mascot.mjs` turns Sev's grinning-card SVG into ASCII, turned on its vertical axis. Its usage comment explains the steps. In the draft, the output is set in Spline Sans Mono, 8px on 8px lines, #62676C.

## Impeccable

Impeccable 4.8.0 is installed at user scope.

- **`DESIGN.md`:** Impeccable never writes, refreshes or merges into it. At its finish step, answer "keep DESIGN.md, sidecar only", so anything it records goes to `.impeccable/design.json` or a surface brief.
- **Questions:** its question page needs a browser, which this machine lacks, so ask its rounds with AskUserQuestion instead.
- **Telemetry** is off (Ronny's call). Skip its choice ping.
