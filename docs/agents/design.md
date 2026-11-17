# Designing with Ronny

Cleared on Nov 17, 2026, and being rebuilt with Ronny one rule at a time. A rule is here only once he has agreed to it.

## A Paper board states behaviour

Where the site must do something Paper can't show (how a long card name breaks, how a column of prices lines up), the board states two things:

- the behaviour the site must show, in words;
- the browser test that proves it: which samples, at which widths and text sizes, in which engines.

The CSS and markup are chosen when the component is built, where they can be run. The Typography board named three ways to keep a card name whole in three council rounds, and a reviewer broke each one in Chromium and WebKit (Nov 17, 2026).

## Paper's limits

What Paper does differently from a browser. A brief for a board's builder or reviewer names the ones that bear on it, so nobody finds them again by hitting them.

- **Tokens are px.** Sizes and line heights can't be rem or unitless; the board states the code units in words.
- **No saved text style.** Size, line height and letter spacing can't be bundled, so each style is a set of separate tokens.
- **Fonts are Google Fonts' builds.** Its Commissioner has no tabular figures, so a price column on a board doesn't truly line up.
- **`font-variant-numeric` isn't kept.** Paper turns `tabular-nums` back into the raw `"tnum"` feature tag; the board states the property in its table.
- **No `text-wrap: balance` or `pretty`, and no line clamp.** A break the board needs is set by hand.
- **A no-break space doesn't hold** in a frame that sets `overflow-wrap: anywhere`, as the Typography board's panels do. Set the line break by hand.

## Reading a board

`get_guide` takes only `topic`, and `list_resources`, which finds a file, takes none; a call that reads or changes a file takes its `fileId`. A brief that says "`fileId` on every call" makes the first call fail: Sol's did in four council rounds (Nov 17, 2026).

Start with the board's outline (`get_tree_summary`), then read one cell at a time (`get_jsx`, `get_computed_styles`, a screenshot of that cell). Two reads are far larger than what they are usually wanted for: `get_basic_info` returns every token in the file with the list of boards (about 55 KB with 436 colour tokens), and `get_jsx` on a whole board returned 130 KB for Typography.

## A council on a board

The council's own rules are the `council` skill; this is what a board adds.

- **Reviewers read the live board**, read-only, through their own Paper MCP: every provider's workers have it (`CLAUDE.local.md`, "Other agents").
- **They score the design.** A way to build it in code is a note for the build and never lowers a score.
- **Sample cards, sets and prices are placeholders.** Nobody checks them against the card database or Scryfall: being right there is for the built site (Ronny, Nov 17, 2026).
- **From round 2, the brief lists what the round before found and what changed**, and says what a must-change is: something false, self-contradictory, or sure to break on the site, with evidence. Fresh reviewers given neither find new small points every round: the Typography council went 10, then 9.5, from one reviewer on an unchanged scale.
- **Two rounds running whose findings are all things Paper can't test:** pause the council and take those findings to Ronny for a decision.
