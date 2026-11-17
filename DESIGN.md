# Design

The spec every screen is built and reviewed against. Written with Ronny in an interview, Nov 6, 2026 ("Design brief", #227). Process: "How we design the screens" (#213). The look itself was rolled back on Nov 8, 2026 and is being designed again one component at a time; see the log.

## Users and context

- **Any Magic player** (the pilot is Tulsa, the design isn't). Most type a card name; some type Scryfall syntax (`t:legendary c:g`).
- **On a phone.** Phone only until the whole phone flow is approved; laptop layouts come after.
- **Often in a hurry:** at a game night ("who has a Sol Ring?"), in the car, or already standing in a shop. One hand, short attention.
- **Sometimes building a deck at home** with a list in hand.

## Top tasks (ranked)

1. **Find a card and see who has it.** Search → results grid → the card view: which shops have it (counted shops, or the player's chosen shops), how far away, the shop's price. The market price is shown quietly, as a reference only.
2. **Go buy it.** Every stock line offers two ways out: our shop page, and "buy on their site" (that card on the shop's own website, where the shop's system gives a link).
3. **Read the card:** rules, legality, other printings, including which printings nearby shops have (full art, foil…) without going back and forth.
4. **Check a deck list** against the shops.
5. **Look at a shop:** hours, address, contact.
6. **Browse trending.** Later, once the site has traffic to measure it from (Ronny, Nov 14, 2026); it is not on the home screen at launch.

A one-card search goes straight to that card's view (players expect this from Scryfall).

## First feature to design

Find a card: home screen → results → card view → shop page, all the way through, before any other flow.

## Working rules for the look

The look itself is open and is built up one component at a time. These rules stand meanwhile:

- **Colour** is in from Nov 9, 2026, starting with the search bar. The palette is the five colours Ronny finalised with his designer on Nov 11 (§ Systems, Color). A component takes colour as it is designed. Every colour is a palette variable, never a new hex, inside the contrast limits listed there. Before Nov 9 the look was grayscale.
- **Dark only** at launch.
- **Sev's logo is never textured:** it stays as Sev made it.
- **Wording** is plain, short and friendly. On screen it's always "shop", never "store" or "LGS", and data never gets exclamation marks. Card words players use (NM, foil) need no explanation. The full voice comes from the "Voice and wording" ticket.

## Principles

1. **Answer first** (Hick's law: the more choices, the slower the decision). We will put who has the card nearby, and the price, at the top of every card view on a 375px-wide phone, without scrolling. We will not put art, rules or related cards above the stock.
2. **Motion that never costs speed** (Doherty threshold: people stay engaged when the site answers within about 0.4s). We will animate generously (sheets, presses, screen changes), using only transform, opacity and clip-path, and every animation can be interrupted by a tap. Results are usable within about 2s on a mid-range phone on 4G. Card images load at the size shown, with their space reserved. We will not let an effect delay results, stutter on a mid-range phone, or make the page jump. Decorative art loads last.
3. **Familiar patterns, our own finish** (Jakob's law: people expect a site to work like the sites they already use). We will use the search bar, card grid and card page that players know from Scryfall, and the distance / open now / Directions pattern from map apps, with standard controls. We will not invent gestures or controls for core tasks; our own character lives in the finish.
4. **Every state designed, every page the same** (Emil Kowalski: unseen details compound; Refactoring UI: don't design too much). We will:
   - ship every part with its press, loading, empty, error and huge states, and give every tap target at least 44px;
   - give every view that loads data a **Try again** in plain words, so a player never has to refresh;
   - confirm every action;
   - give every screen and sheet its own web address;
   - always show how old stock is;
   - show loading, empty and error the same way everywhere, through shared parts.

   Every screen passes the failure checklist below. We will not ship a half-done feature just to have more features.
5. **Honest over urgent** (Laws of UX, ethics chapter). We will show how old stock data is and give quantities as plain facts. Shops are ordered by distance or price only. We will not use paid ordering, invented scarcity, countdowns, infinite scroll, or opt-ins that are on by default.

## Ethics lines we will not cross

- **A shop's place in results is never for sale.** It changes only if Ronny rewrites this line.
- **No invented urgency:** no "Only 1 left!" in red, no countdowns. Quantity is a plain fact.
- **No infinite scroll and no pull-to-refresh lottery.** Results have an end.
- **Trending is a plain list,** not a slot machine.
- **Protective defaults:** restock alerts and any email are opt-in, and unsubscribing takes one tap.
- **Location is never saved** by us (decision 74). The search area a player sets is kept in their own browser.
- **Nothing is locked behind an account.** A player can make one, but it only adds keeping things (such as a list) across browsers and devices. We say so once, where it matters (next to a saved list), never in a popup or banner. The wording is decided with player accounts (its ticket, #212, was closed unanswered on Nov 14, 2026).
- **A searching player is never asked to sign in.**

## Site-wide patterns

- **Phone floor:**
  - no tap flash, and hover styles only on devices that can hover;
  - press feedback the moment a finger lands;
  - inputs at least 16px (never disable zoom);
  - `dvh`/`svh`, never `100vh`;
  - safe-area insets;
  - no page scroll behind sheets;
  - the right keyboard for each field;
  - native selects and pickers.

## Failure checklist

Principle 4's rules. Every screen passes these before Ronny reviews it. Lines marked *(later)* apply once accounts or forms that save exist.

**States and errors**
- Loading, empty and error designed for every view that loads data, and drawn the same way on every page.
- Errors written for players, saying what failed and what to do next, with a Try again. No error is visible only in the browser console.
- A stuck request times out with a message and a way out; it never spins forever.
- Losing the connection shows a message, and what's already on screen stays readable.
- Every action confirms it worked; destructive actions confirm first or can be undone.
- Data refreshes after a change; a stale view says how old it is.
- *(later)* An expired sign-in keeps the player's work and says plainly what happened.

**Navigation and the address bar**
- The search, filters, sort and page number live in the web address, so refreshing or sharing keeps the view.
- Back works everywhere and returns to the same scroll position in a list.
- Every shared or refreshed link opens the right thing, never a 404 or the home screen.
- Paging never loses its place or repeats results.
- The page survives the browser reloading the tab in the background and turning the phone.

**Input**
- Typing fast in search only ever shows results for the latest text.
- Buttons can't be pressed twice while their request runs.
- Typed text survives an error, a refresh and navigating away. *(later)* A warning appears before unsaved changes are lost.
- Each field is checked as it is filled in, and an error points to its field.
- Fields carry the right input type, `inputmode`, `autocomplete` and autocorrect settings.

**Layout and focus**
- No layout shift: images and data reserve their space.
- No horizontal scrolling at 375px.
- Sheets and popups close with Escape, a tap outside, and the back button; the page behind doesn't scroll; focus returns to what opened them.
- The keyboard never covers the field being typed in or its button.
- Fixed bars don't jump when the keyboard opens.
- Fixed elements never stack up to cover the screen. There is no cookie banner and no chat bubble.
- Tap targets are at least 44px and not crowded together; nothing works only on hover.
- Meets WCAG 2.2 AA: 4.5:1 contrast for body text, 3:1 for large text, controls and focus rings; every control reachable and visible by keyboard. Decorative art never lowers text contrast.
- Swipe-back and carousels don't fight page scrolling.

**Time**
- Times are shown in the player's own time zone. "Last updated" is relative ("2h ago"), with the exact time on request.

## Known hard content

The worst-case data every screen is tried with:

- **Longest card name:** 141 characters ("Our Market Research Shows That Players Like Really Long Card Names So We Made this Card to Have the Absolute Longest Card Name Ever Elemental").
- **Double-faced cards** have names like "Garruk, Veiled Butcher // Garruk, Curse Breaker".
- **Basic lands:** Forest has 877 printings, Mountain 854. The scenario: a player blinging out a deck hunts for one specific Forest. The card view must let them find a specific printing without scrolling through hundreds. "Only printings a nearby shop has" and filtering by look (full art, artist, set, frame, finish) are the starting ideas.
- **Longest shop names:** 29 characters ("Brick & Board Games and Cards"). There are 16 shops today.
- **Stock spread:** a card at every shop, or at none. One copy, or dozens.
- **Prices** from a few cents to thousands of dollars.
- **Stale stock:** "last updated" days or weeks old.
- **No shop link:** a shop whose system gives no link to the card.

## Components

The site is built from **components** (one part of a screen with one job, approved on its own) and **pieces** (small parts many components share: price, freshness such as "2h ago", distance, quantity, buttons). A piece is settled inside the first component that needs it, then reused as it is. How each one is designed: `docs/agents/design.md` ("Component-first design", #233).

Find a card's components, in the order they're designed (Ronny may move one ahead):

1. **Home screen:** search bar (search icon, advanced-search button) → autocomplete, with the shared **status panel** (loading, empty, error, Try again) → search area line → shops near you → recently viewed → top bar (the wordmark alone) → footer
2. **Results:** result card → grid size control → floating filter/sort (sort and filters live only here) → results header (the count) → page controls → "did you mean"
3. **Card view:** card summary → stock list header → stock line → market price → printing finder → card details
4. **Shop page:** shop header → hours → contact links → map

A component named later (such as the shop picker, or the list of all shops that "All shops" opens) is added to its screen's list the day Ronny names it.

**Icons** are made by Ronny and Claude together (from Nov 9, 2026; before that they were Ronny's alone, from Quiver); a labelled placeholder stands in until each is made. **Card symbols** are Scryfall's, shown unchanged and in their own colours, like card images.

Each approved component gets an entry below: its job, parts, states, sizes and type, the icons it uses, and where it lives in Paper.

### Home screen

What the screen holds, agreed with Ronny on Nov 14, 2026 (plan #439). Its components are designed one at a time; this is the list they fill. Top to bottom:

1. **Top bar:** the wordmark alone. No menu and no account slot.
2. **One line** saying what the site does: "See which local shops have the card you want." (placeholder wording).
3. **Search bar** (below). The keyboard waits for a tap; it never opens by itself when the screen loads.
4. **Search area line:** the search area, or "All shops" when none is set. A tap opens the setter. The area is remembered in the player's browser.
5. **Recently viewed**, shown once the player has opened a card:
   - a card joins when its card view opens, however the player got there (a tap in the results, a one-card search, a shared link);
   - the last 10, newest first; a card opened again moves to the front and is listed once; the printing the player looked at is remembered and reopened;
   - a sideways row of card images, each with one line: "At 3 shops", or "No shop has it", counting any printing at counted shops. Whether a price fits is tried in Paper. No stock age here: each stock line on the card view has its own;
   - one "Clear" for the whole row.
6. **Shops near you:**
   - with a search area, the 3 nearest counted shops, each with its name, distance, and open or closed with the next change ("Open · closes 9 pm"); a tap opens the shop page; "All shops" below them;
   - with no search area, no shop rows (any three we picked would be favoured): "All 16 shops" and a nudge to set an area.
7. **Footer:** Wizards' Fan Content notice (decision 51), a credit to Scryfall, a contact address, and "Own a shop? Get listed", which opens an email to us. Ronny may add to it.

Left off at launch: trending, example searches, events, the newest set, and an entry for checking a deck list. "New at shops" is the likely next addition once real stock is in (M4). A location that follows a player across devices is parked until player accounts are decided.

### Search bar

Approved by Ronny on Nov 14, 2026 (#436; the rounds are on #235 and in the decisions log from Nov 9).

- **Job:** where a player types a card name or Scryfall syntax, and where the filters picked in advanced search are shown and cleared.
- **Parts:**
  - **The bar** holds the search icon, the typed text or the words "Search cards", and the clear button. It holds nothing else.
  - **The round advanced-search button** sits outside the bar, with a count of the filters that are on.
  - **The summary line** under the bar reads "Applied filters", with the open arrow at its end.
  - **The ledger** opens from the line and floats over the page: field names and values in two columns, AND / OR / NOT between them, and "Clear filters".
  - **The notice** takes the line's place after a clear: "Filters cleared" and Undo, for eight seconds.
- **States**, each a frame on `/preview`: empty; typing; typing with a match; typed with nothing found; searching; found; round button pressed; the longest card name; one, five and fifteen filters; ledger open; a long ledger, which scrolls inside its panel; filters cleared. It has no loading, empty or error state of its own: those belong to autocomplete and the status panel.
- **Sizes:** the bar and the round button are 48px tall, the bar's ends fully round; the field, the clear button, the summary line and the notice are 44px tall; bar and button sit 8px apart; the ledger's text scrolls past 300px; "Clear filters" and Undo are 36px tall with a 44px tap area.
- **Type:** 16px for what the player types and for "Search cards"; 14px for the line, the ledger and the notice; 12px at weight 600 for AND / OR / NOT and the filter count.
- **Colour:** a gray surface, never a fill. Green is on the caret and the filter count only, Amber on the found card, and every focus outline is neutral. The role of each part is listed at the top of `search-bar.module.css`.
- **Icons**, all made by Ronny and Claude:
  - **Search** (28px, drawn on a 24px grid): a magnifier at rest, three cards once the bar is tapped. The cards shuffle while text is added and while a search runs, and the centre card lifts in Amber when the search is found.
  - **Clear** (in a 44px button): a ×.
  - **Advanced search** (Bars): three tracks, each cut by a short upright bar; the bars slide when filters go on. Still, it looks the same on and off apart from where the bars sit: the count shows that filters are on (Ronny, Nov 14).
  - **Open arrow** (Turn): a chevron that turns over while the ledger is open.
- **Motion:** in the decisions log and `docs/agents/design.md` § Motion; the timings are in the stylesheets, each with its reason.
- **Code:** `src/components/search-bar/` (`SearchBar.tsx`, `Ledger.tsx`, the four icons, `filters.ts`). Its behaviour checks are `preview-ledger` and `search-icon` in `src/tools/motion-checks/sections/`.
- **Paper:** `10 Components`, Section / Home screen, the search bar's row (`Search bar / Approved / <state>`).

## Systems

Filled in as components are designed.

### Type

- **Font:** Bricolage Grotesque at 95% width (Ronny, Nov 9, 2026), in two weights, regular (400) and semibold (600). One typeface for the whole site until Sev's brand package says otherwise.
- **Sizes used so far** (the search bar): 16px for what a player types, 14px for the summary line and the filter ledger, 12px for the AND / OR / NOT keywords and the filter count. The scale is written once three components are approved.

### Spacing and sizing
### Color

The palette was replaced on Nov 11, 2026: five colours Ronny finalised with his designer, which replace every colour before them (Sev's first palette and Leaf). Dark mode only; light mode comes later and remaps the same roles. The palette is `src/app/palette.css`, in OKLCH, checked against `docs/brand/palette.md`. Components never use it directly: they use the **roles** in `src/app/tokens.css`.

**The look (Ronny, Nov 9, kept with the new colours Nov 11):** a native dark mode that doesn't throw colour in your face. Green is the site's signature, used the way Apple's dark mode uses a tint colour: confident in the right places, never the background.

1. **Near-black grays with a warm hint.** Ground, surfaces and edges carry a whisper of Brown's hue, just enough to sit with the amber. The screen must not read as brown, or as any colour, before an accent appears.
2. **Green marks a state, in few places.** It shows where you are typing, what is selected and what is counted: on the search bar, the caret and the filter count. A focus outline is never green: the outline while typing, and around any focused control, is a neutral gray (Ronny, Nov 9). Ordinary actions ("+4 more", "Clear filters") are white, like reading text. The dark-mode apps on Mobbin (Letterboxd, alias, WHOOP, Suno, Spotify) all keep the search bar gray and put their colour in one or two small spots.
3. **One bold green moment per screen.** The single most important thing may carry `primary` (Green, `#007F51`) as a real fill. That is never the search bar, which stays a gray surface (Ronny, Nov 9); which thing it is on the search screen is still open.
4. **Amber, Blue and Brown are small accents** (Ronny, Nov 11): each in a few small places, never large areas, and each one's exact job is decided as components are designed. Reading text is white (Neutral 50), not Cream (Ronny, Nov 16).

| Colour | Hex | OKLCH | In the ramps |
| --- | --- | --- | --- |
| Cream | `#FFE7C5` | `oklch(0.9389 0.0516 76.557)` | no ramp |
| Green | `#007F51` | `oklch(0.526 0.1201 159.401)` | Green 600 |
| Amber | `#FBB040` | `oklch(0.81 0.15 72.989)` | Amber 200 |
| Blue | `#08486E` | `oklch(0.385 0.087 242.271)` | Blue 800 |
| Brown | `#542403` | `oklch(0.323 0.083 49.42)` | no ramp |

The designer gave the colours no names; these are ours, and Ronny said to go with them (Nov 11).

- **Ramps:** Green, Amber and Blue, 11 steps each (50 to 950). A ramp keeps one hue, and a step number means the same lightness in every ramp (50 is 0.97, 950 is 0.22, even steps between), except the step that is the palette's colour itself: it stays unchanged, at its own lightness (Green 600 is 0.526, Amber 200 is 0.81, Blue 800 is 0.385). Darker steps keep its share of the most chroma sRGB allows; lighter steps fade its chroma towards white, so a light green reads quiet, not mint or neon.
- **Neutral:** the grays, with a whisper of Brown's hue (chroma 0.002 to 0.005). Neutral 1000 (`oklch(0.165 0.005 49.42)`) is the ground, darker than every ramp. The gray system picks its grays from this ramp.
- **No ramp for Cream or Brown:** Cream is already near white, and Brown brightened turns orange, which Amber already is.
- **Dark on dark:** Blue (1.98:1) and Brown (1.49:1) barely stand off the ground, so they work only as a fill carrying cream text, never as text, an icon or an edge on their own. Green itself is 3.81:1 on the ground and 3.43:1 on a surface: enough for a fill or a small mark (the caret, the filter count), never for text. A lighter green for the marks was tried and turned down (Ronny, Nov 11).
- **Not in the palette:** a red for errors, added when a component first needs to show an error (Ronny, Nov 11), and a separate green for "in stock". Amber could carry warnings.
- A new colour is written as `oklch()`, never hex, and comes from a ramp.

**Roles** (`--color-…` in `tokens.css`). The contrast is against the surface each one sits on; the limits are 4.5:1 for text and 3:1 for large text, icons and focus rings.

| Role | Palette colour | What it's for | Contrast |
| --- | --- | --- | --- |
| `bg` | Neutral 1000 | the page | |
| `surface` | Neutral 950 | bars, buttons, cards | |
| `surface-raised` | Neutral 900 | panels and sheets; a pressed surface | |
| `border` | Neutral 800 | the edge of a raised surface | |
| `border-strong` | Neutral 600 | an edge that must be seen | 3.50:1 on the page |
| `text` | Neutral 50 | all reading text | 17.67:1 on the page, 15.88:1 on a surface, 12.73:1 raised |
| `text-muted` | Neutral 300 | placeholders, labels, resting icons | 8.50:1, 7.64:1, 6.13:1; not on a primary fill (2.23:1) |
| `primary` | Green | the one bold fill on a screen | |
| `primary-pressed` | Green 700 | a pressed primary fill | |
| `on-primary` | Amber 50 | text on a primary fill (Cream is 4.21:1 there, so the near-white of Amber's ramp, close to Cream's hue) | 4.63:1 (6.61:1 pressed) |
| `primary-bright` | Green | the green of a small mark: a caret, a count; never text | 3.81:1 on the page, 3.43:1 on a surface; not on a raised surface (2.75:1), except the filter count over its pressed button, where the dot reads by its number |
| `on-primary-bright` | Amber 50 | a number on a green dot | 4.63:1 |
| `focus` | Neutral 300 | the outline of what has focus | 8.50:1 on the page, 7.64:1 on a surface, 6.13:1 raised |
| `accent` | Amber | a highlight: the found card | 10.44:1 on the page, 9.38:1 on a surface, 7.52:1 raised |
| `on-accent` | Blue | text on an Amber fill, the designer's pairing | 5.26:1 |
| `accent-blue` | Blue | Blue as a small fill | |
| `on-accent-blue` | Cream | text on a Blue fill | 8.10:1 |
| `accent-brown` | Brown | Brown as a small fill | |
| `on-accent-brown` | Cream | text on a Brown fill | 10.75:1 |
| `shadow` | Neutral 1000, see-through | under a raised surface | |

A component lists which role each of its parts uses at the top of its stylesheet (`src/components/search-bar/search-bar.module.css`), and `/preview` shows the same list with swatches.

### Depth
### Shape

## Decisions log

- Nov 6, 2026: the brief above (#227). Polish means finish, not extras.
- Nov 14, 2026: **the home screen's parts are agreed, and a component's look is designed in Paper first** (Ronny, grilled; plan #439). The screen is named the home screen everywhere. Trending is dropped until the site has traffic; in its place are recently viewed (cards, not searches: a search would make the player scroll a list of possibly hundreds again) and shops near you. The stock count stays on each recently viewed card, against Claude's first answer: seeing which shops have a card at a glance is the point of the site (Ronny). The top bar is the wordmark alone, since "All shops" sits under the shops. From the search bar Ronny learned that tuning the look before the motion is the better order, so each component's look is settled in Paper and the browser is for how it moves and behaves (`docs/agents/design.md`).
- Nov 7, 2026: WCAG 2.2 AA is the accessibility bar for every screen (Ronny, #228).
- Nov 8, 2026: every decision about the look is rolled back (Ronny): the personality (print textures, ASCII and dither, the ASCII mascot, hard corners, motion style), his notes on the references, the card view's form and the floating buttons. Kept: grayscale with colour from Sev, dark only, the logo never textured, wording, and everything about users, tasks, principles, ethics, the phone floor and the failure checklist. The look is designed again one component at a time instead of a whole screen at once. The rolled-back text is in git history (`DESIGN.md` before this entry) and on "Style exploration: the site's look" (#228).
- Nov 8, 2026: the look is designed one component at a time, in the order under Components, starting with the search bar (Ronny, #233). Fonts are picked on the search bar; the type and spacing scales are written once three components are approved. Ronny brings back a floating filter/sort button as a component of its own, starting fresh.
- Nov 9, 2026: the search bar's version is kept, not yet approved (Ronny, "Search bar", #235), after six rounds in the browser. The bar holds only what the player typed, with the round advanced-search button outside it (his mark on the Etsy reference). Filters set in advanced search never go into the bar: one line under it shows the first as "Type: Creature AND Legendary" and "+4 more", and a tap opens a panel over the page, so nothing below moves. The panel is a two-column ledger: field names on the left, values on the right, Scryfall's syntax in plain words, AND / OR / NOT as small capitals, and Clear all. The rounds are listed in `src/app/prototypes/search-bar/Harness.tsx`.
- Nov 9, 2026: three rules for the search bar's ledger (Ronny). It explains only the filters picked in advanced search; whether syntax typed into the bar is explained too is decided when advanced search is designed. A ledger too long for its panel scrolls inside it; it does not grow into a full-height sheet. A filter that joins two different fields with OR gets a row named "Any of" ("Any of: Power: 4 or more OR Toughness: 5 or more").
- Nov 9, 2026: the site's font is Bricolage Grotesque at 95% width (Ronny), picked on the search bar from twelve fonts, then from six widths. At 100% it was the widest of the twelve; at 95% "Garruk, Veiled Butcher // Garruk, Curse Breaker" fits one line at 375px.
- Nov 9, 2026: colour is in (Ronny). Sev's palette goes into the site starting with the search bar, through named roles (`src/app/tokens.css`), never a new hex. The direction changed twice the same evening and settled here: a native dark mode on a near-black ground, Dark Green (`#164233`, corrected from `#164244`) as the primary colour, the rest as accents, grays and blacks welcome (§ Color). The grayscale rule ends here.
- Nov 9, 2026: icons are made by Ronny and Claude together (Ronny), no longer by Ronny alone in Quiver. The first is his deck-search icon, which sits in the bar next to "Search cards": a magnifier at rest, as players expect, that turns into three stacked cards when the player taps the bar. The cards shuffle twice and settle, shuffle while a search loads, and "find" a card when it completes: the top card lifts and stays lifted.
- Nov 9, 2026: green as a tint, first try (Ronny's five points): quieter grays, green on everything tappable, the search bar as the one bold green, a Coffee ground behind the found card. Ronny disliked the bright green and the green bar; the next entry replaces it.
- Nov 9, 2026, later: the search bar's colour is cut back after Ronny saw it ("tacky") and the Mobbin references. Green is in three small places only (the outline while typing, the caret, the filter count as a solid dot); "+4 more", "Clear filters" and the icons are white and gray; the Coffee disc is gone. The ramp is renamed Green and Sev's colour Dark Green (Sev has no teal). Leaf is the provisional bright green.
- Nov 9, 2026, night: "Clear filters" can be undone (the failure checklist's "destructive actions confirm first or can be undone"). Where the summary line was, "Filters cleared" and an Undo button stay for eight seconds; Undo puts the same filters back, with the ledger shut. What leaves the search bar now fades out in 120ms, quicker than it came in: the ledger, the summary line, the filter count and the notice. Built, not yet seen by Ronny; the eight seconds and the notice's place are his to change.
- Nov 9, 2026, night: Ronny on the quieter Leaf, "it works": it is the bright green, no longer provisional. His motion notes on the search bar, from the inspector, are answered. The line and the "Filters cleared" notice trade places as one 200ms crossfade with a 2px blur, nothing sliding. The magnifier turns into the deck first and the shuffle starts after it (300ms), not both at once. A shuffle always finishes its run before the icon changes. The found card lifts 2px, not 5px, and eases up: before, it jumped in a single frame. With reduced motion, what comes and goes still fades and nothing moves.
- Nov 9, 2026, late: the search icon is 24px, up from 20px (Ronny: on a real phone the cards blurred together and the shuffle and the lift were barely seen). It is drawn afresh for each size on that size's own pixel grid, with the cards' spacing, the shuffle's travel and the lift scaled with it; the bar stays 48px and typed text still starts 44px in. `/preview` shows 20, 24 and 28px side by side for his pick on the phone. Open: what happens the moment a player starts to type. Three versions are behind a picker on `/prototypes/search-bar` (Deal, Handoff, Pulse; `src/app/prototypes/search-bar/typing/`), each playing once on the first letter.
- Nov 9, 2026, late: the search icon is 24px (Ronny, picked on his phone from 20, 24 and 28). Sev has no name for `#164233`; it stays "Dark Green". "Starts to type": of Deal, Handoff and Pulse, Ronny picked Handoff, his original thought: the words "Search cards" themselves answer the first letter. Round 2 on `/prototypes/search-bar` riffs on it (Lift, Push, Wipe, Scatter). The three placeholder icons (clear, advanced search, open arrow) are made one by one once the typing version is kept.
- Nov 9, 2026, late: "starts to type", round 3. Of Lift, Push, Wipe and Scatter, Ronny picked Lift, and brought a component as the base for its motion (Aceternity UI's "Placeholders and Vanish Input": the placeholder leaves 15px upward, the next arrives from 5px below, several placeholders rotate, and typed text crumbles into particles). `/prototypes/search-bar` now has Original, Tuned, Rotate, Crumble and Vanish, each taking one of those. Open, and his: whether the placeholder rotates through examples at all, and their wording ("Try Sol Ring").
- Nov 9, 2026, late: "starts to type", round 4. Of round 3 Ronny picked Original (the base's lift: 300ms at a constant speed), with one fault: the words left 15px upward but came back from only 5px, which looked janky. `/prototypes/search-bar` now has the two distances matched: Back 15, Back 5 (they return down the way they left), Through 15, Through 5 (they return from below). The rotating placeholder, the particles and the faster timing are dropped. Also from his slowed-down recording: the deck's lower cards now settle 2px into place as they appear; they used to drop 4 and 8px from under the lens.
- Nov 9, 2026, late: "starts to type" is kept (Ronny): **Through 15**. "Search cards" in the empty bar is the bar's own words, not the field's placeholder. The first letter sends them 15px up and out; clearing the bar brings them back up from 15px below; 300ms at a constant speed both ways, his pick over a quicker eased version. On first paint they don't move. It is plain CSS in `src/components/search-bar/`; the picker and its versions are deleted. From the polish pass: a press on the icon or the bar's edge now focuses the field, and the clear button's press is the same small shrink as the round button's. Left as it is, and Ronny's to change: the focus outline is green (Emil's rule is a neutral one), because green marks where you are typing (§ Color).
- Nov 9, 2026, late: two changes after the review and polish passes (Ronny). "Search cards" follows Emil's rule: it starts fast and settles, back in 250ms and out in 180ms, over the same 15px; the constant 300ms is gone. And the focus outline is neutral: the outline while typing and around any focused control is Neutral 300, not Leaf. Green is now in two small places on the search bar, the caret and the filter count.
- Nov 11, 2026: a new palette replaces every colour before it (Ronny, finalised with his designer): Cream `#FFE7C5`, Green `#007F51`, Amber `#FBB040`, Blue `#08486E`, Brown `#542403`, dark mode only for now. Ronny's picks for the roles: the ground and surfaces stay near-black grays, now with a warm hint of Brown; Green stays the signature: the one bold fill, and Green itself for the caret and the filter count (a lighter step was tried and turned down); reading text is Cream itself; Amber, Blue and Brown are small accents whose jobs are set per component. Sev's first six and Leaf are gone, and with them the `danger` red: the palette has no red until a component first needs to show an error, when one is added (Ronny). The designer gave no names; Cream, Green, Amber, Blue and Brown are ours, and Ronny said to go with them. The found card turns Amber, no longer Wheat.
- Nov 11, 2026, night: the search bar's icon is redrawn and its shuffle remade (Ronny, over nine rounds on `/prototypes/search-icon`, now deleted, and five council rounds; #235). The cards are upright, a fan of three in three grays (the icon colour at 42%, 71% and 100% into the bar), not the stack seen at an angle. The shuffle is a mash, from his video of one: the cards gather into a tight stack, the top card is cut off to the right and pushed back in behind the other two, and every card, the top one included, comes out in a new place every 400ms run; the stack fans out once, when the search ends, with the centre card lifted 3px in Amber. **A shuffle only ever means a search is in flight**: a tap on the bar turns the magnifier into the fan and nothing more (it used to shuffle twice). A search ended early, by tapping or clicking away, stops where it is and goes back to the magnifier at once. The magnifier and the cards morph into each other, the lens widening from a card into the ring, on the house ease-in-out (his pick over a gentler curve), about 290ms each way. With reduced motion nothing moves: the two fade into each other, and a search in flight shows as the cards fading to 70% and back (his pick over 55%). Left as they are, and his to change: the fan opens on the ease-out, and the morph takes as long going as coming. Later that night (Ronny): the cards also shuffle while the player types, since typing is searching: one letter is one shuffle, and letters that keep coming keep it going (each keeps it alive for 300ms, less than a 400ms run, and the run in progress always finishes); and deleting everything typed turns the cards back into the magnifier, though the bar is still in use. "Search cards" comes back with that morph as one gesture, on its curve and its clock (260ms after 30ms), no longer ahead of it on the quick ease-out; leaving on a first letter is unchanged. And when the player stops typing the cards stay a stack; they do not fan out. So the fan is the tapped, empty bar and the found result, and the stack is a bar with something typed. Last that night, with autocomplete in mind (Ronny: "they start typing like 'light…' and Lightning Bolt pops up so they just tap on that one"): when the typing stops the icon says what came back. A match while the player is still in the bar half opens the cards (16°, between the stack's 10° and the fan's 22°) with the Amber card poking out 1.5px: "it might be this one". The full fan with the card lifted 3px is a finished search, once the player has sent it or tapped a match; the still stack is typed text that found nothing. A shuffle once asked for plays one whole run before its answer shows.
- Nov 13, 2026: the advanced-search icon is **Bars** (Ronny, after seven rounds on `/prototypes/advanced-search`, now deleted; #235 has the record). It is three tracks, each cut by a short upright bar, the "adjust" shape most icon sets use. When filters go on, the bars slide 6px to new places, top row first (220ms, 30ms apart); when they are cleared, the bars slide back together (180ms). The curve is the house ease-in-out. With reduced motion the bars are simply in their new places. With filters off and on, a still icon looks the same apart from where the bars sit, on purpose: the green count beside it says filters are on (Ronny: "leave it as is"). A council approved it (Opus 8, Sol 9, Argon 7.5); from it, every edge sits on the half-pixel grid, with a 1.5px gap each side of a bar, and each bar stands 2px clear of its track. These were tried and dropped:
  - funnels, a ledger card, a card with a funnel (four ways), sieves, a gate, a selection frame;
  - icons from Magic cards: Crystal Ball, Scroll Rack, Sensei's Divining Top, Lantern of Insight, a tutor's tome;
  - slider variants: ring knobs, two rows, filled levels, upright faders, knobs that fill in when on, heavier lines, a spring.
- Nov 13, 2026, later: the clear icon is **Faded** (Ronny, after two rounds on `/prototypes/clear`, now deleted): a 16px gray disc at half strength with a 6px × cut out of it, so the bar shows through the ×. Round 1 was Plain (a bare × whose strokes wrote themselves in), Disc (solid, iOS's search-field clear) and Erase (a backspace key); round 2 riffed on Disc with transparency (Faded, Tint, Small), because the solid disc outweighed the card icon. With it, the search icon is drawn at **28px**, up from 24, so the stack holds its own beside the disc (its drawing stays on the 24px grid, enlarged with CSS zoom); typed text starts 48px into the bar. The clear button's motion is choreographed with the bar's: it comes with the first letter, on the same frame and 180ms as "Search cards" leaving, growing from 85% with a gentle-curve fade; it goes on the very clock the words and magnifier come back on (from 30ms, 260ms, the house ease-in-out), so it sinks as they rise; in the bar's quicker 120ms fade-out it was gone before the words had moved (Ronny, from the motion inspector). Ronny had found round 1's disc "choppy" at full speed: a disc and a × popping in one after the other, on fades so short that the strong curve finished them in two frames. With reduced motion it only fades. Also from Ronny's phone: a search longer than the bar faded out at the right edge, where the caret was, so it was hard to tell whether typing could go on. The fade is now on whichever edge is cut off: the start while typing at the end, the end once the bar loses focus.
- Nov 13, 2026, later still: the shuffle is smoothed, from Ronny's notes in the motion inspector. "It only shows two cards instead of three": in the cut, the packet's two cards were 8° apart and level, so the back one hid; now they are 12° and 1.5px apart. "It juts out quickly": the cut card jumped up and right in 150ms; now it slides 6px out along its own lean over 240ms, and a run is 600ms (the packet home at 420ms, the cut card in behind at 510ms). "The color shifts randomly": each card kept its own gray over three runs, so the top card was a new gray every run; now the grays say depth, darkest at the back and lightest on top at every run's start and end, and each card's gray follows it, the cut card darkening as it goes in behind, on the same keyframes and curve as its movement. Every run now ends as it began, so one run is the loop. Typing still keeps it alive for 300ms per letter, and the run in progress always finishes.
- Nov 13, 2026, evening: two more changes to the search icon. **Deleting everything typed opens the fan again**, as the first tap did; the cards turn back into the magnifier only when the player leaves the bar (Ronny, undoing his Nov 11 call: he hadn't thought through that the player is still in the bar). "Search cards" and the clear button now come and go on the fan's clock (250ms on the strong ease-out, at once), no longer on the magnifier morph's. If a shuffle run is under way when the bar empties, the cards finish it first, as they always do, and the words don't wait. And **the shuffle has a gentler curve**: still an ease-in-out, but `cubic-bezier(0.45, 0, 0.55, 1)`, not the house `--morph`. Ronny found the shuffle "janky, especially during typing"; Emil's break-ui, run as ten typing patterns played into the bar with every frame sampled, found no dropped frames but a curve whose middle is about 5 times its average speed: on 6–10px moves a card covered 2–4px in a single frame, every run. Now no card moves much more than 1.6px a frame. The try-out page's "Typing to try" row plays those patterns.
- Nov 13, 2026, night: **"Search cards" no longer moves for keys** (Ronny, "Instant", after a council round on `/prototypes/search-words`, now deleted). Typing, pasting and deleting hide and show the words in the same frame as the text: a keyboard action is repeated too often to animate, and the 15px rise was over in about three frames on the strong curve, with the typed letter landing on the still-visible words. Only the clear button, a press, brings them back, with a 150ms fade (opacity only, the strong ease-out). This replaces Nov 9's "Through 15" and the idea that the words answer the first letter. The other versions were Gentle (the same rise on a gentler curve) and Hold + blur (the words held 50ms, then rose softening). The clear button's own coming and going is unchanged.
- Nov 13, 2026, night: **the ledger is one card with the line** (Ronny, "Middle", after four rounds on `/prototypes/ledger-panel`, now deleted, and a review of its close). Round 1 was Now (the floating panel growing from 96%), Attached (the line and the panel as one surface, the panel rolling down out of the line), From the arrow (a popover with a notch) and Rows (a ruled ledger, rows arriving one by one). Round 2 riffed on Attached; round 3 rebuilt an activity dropdown Ronny brought (from 21st.dev) as Card, at its own 500ms pace and at the house's 260ms; round 4 tried paces between ("Quick is almost too fast, can't really see the animation"; Card too slow "for a quick reference"). Kept: open, the line takes the panel's ground and becomes the card's top, its summary giving way to a "Filters" heading (the summary is gone before the heading comes, so the two never overlap); the panel hangs from it with no gap and no border and rolls down out of it in 380ms on a gentle ease-out (`cubic-bezier(0.25, 0.46, 0.45, 0.94)`), solid within 150ms, while the rows rise 14px into place 55ms apart and "Clear filters" comes last; the open arrow turns on the same 380ms. Shut, the line is plain text on the page, as before (Ronny dropped the card behind it). Past the 300ms rule on purpose: Ronny wants the opening seen. **Closing is the opening played back, quicker**: Ronny found the first close "very abrupt", the bar's 120ms fade on the strong curve, gone in two frames. Now the words fade first (100ms), the panel rolls back up into the line (200ms) as the arrow turns back, the line's card dissolves (from 120ms to 240ms) and the summary returns last, 280ms in all. After "Clear filters" there's no line to roll into, so the panel only fades (150ms). From the keyboard (Enter, Space, Escape) it opens and closes at once, as the arrow already did. With reduced motion it only fades, 150ms each way.
- Nov 13, 2026, late night: **the ledger is a drawer** (Ronny, after a council round on his notes: Opus 6, Sol 7, Argon 6, all Block). His words for what was wrong: the close "looks pasted on rather than being an actual drop down menu"; it should be "one orchestrated collapse, with the panel sliding back up into the line, not a reveal wipe". Now the panel slides down out from under the line (380ms, the gentle ease-out) and back up into it (240ms), carrying its rows; the rows no longer rise one by one (one entrance per container). The line's card fades in during the slide's first 120ms and out during its last 100ms; the summary and "Filters" trade places as one crossfade with a 2px blur, never one after the other with the line empty between them; the arrow turns on the slide's clock both ways. The card is the bar's own ground (Neutral 950, `--color-surface`) with a 1px Neutral 800 edge, no longer the lighter panel gray, which Ronny found didn't match the colour scheme (the other options were a warm Amber 950 and Brown). The line sits 8px under the bar, the bar's gap to the round button, up from 2px, which was cramped once the card opened. Keyboard, "Clear filters" and reduced motion are as before: at once, a fade, a fade.
- Nov 13, 2026, late night: **the line under the bar is a card** (Ronny: the colour "should extend to covering the type: creature etc. line, its just not working right without it"). Shut, the line sits on the ledger's ground (the bar's Neutral 950) with its 1px edge, its corners rounded as far as 44px allows (22px, the bar's family). Opening, only its bottom corners square off (80ms) and its bottom edge goes as the panel slides out from under it; closing, the edge comes back once the panel is in and the corners round again (220ms to 300ms). Nothing fades any more: the card is always there and only the panel moves. A press shows the panel gray (Neutral 900).
- Nov 13, 2026, late night: **the line under the bar says "Filtered by"** (Ronny, option C of four). Shut, it names the fields filtered, each once, the first two and a count of the rest: "Filtered by Type, Identity +3", "Filtered by" in the label gray. It showed the first filter in full ("Type: Creature AND Legendary +4 more") until then; "Filters" alone was more recognizable but read as a second filters button beside the round one; plain field names didn't say it was a state. Open, the heading stays "Filters". The other options were the summary (A), field names alone (B) and "Filters" (D); moving the ledger behind the round button waits for advanced search's design. From council round 3 (Opus 8.5, Sol 9, Argon 9.5): the line's bottom corners square off at once as the ledger opens (eased, they pinched the join for 40ms), round again from 200ms as it closes, and with reduced motion change halfway through the fade.
- Nov 13, 2026, late night: **the ledger's card is one outline** (Ronny: "hard edge still visible", at the first frames of opening and the last of closing, where the line's corners were square over a thin, narrower strip of panel). The panel now slides out from behind the line (its frame starts halfway down the line, both with 22px corners), so its rounded bottom stays inside the line's until it passes below, and the card is one rounded shape growing and shrinking; the line's corners never change. The 1px edge is drawn round the line and the panel together (four 1px drop shadows on the card), so there is no seam at the join. The panel's soft shadow is gone; the edge does that work. Fixed directly, without the council.
- Nov 13, 2026, late night: **the line is words under the round button, and the ledger a card of its own** (Ronny, "Beneath", from two rounds on `/prototypes/ledger-line`, now deleted: "the longer I look at it the longer I don't like how it spans the entire screen. The panel is fine, but the button itself I am not convinced of"). Round 1 was Chip (as wide as its words, widening into the card), Corner (the same, under the round button) and Caption (bare words, the ledger popping out below); Ronny found Caption "the cleanest". Round 2 riffed on it: Caption, Hushed (just "Type, Identity +3", smaller and gray), Beneath and Wrap (a card coming up behind the words). Kept: the line is its words and the arrow with no card, as wide as they are, at the right under the round button with the count, so it reads as that button's; only the words can be pressed. Open, the words stay (no "Filters" heading). The ledger is its own card, 4px under the line, the bar's ground with its 1px edge, popping out from the arrow: in from 97% and 4px up (opacity 180ms, the rest 200ms, the strong ease-out), out the same way in 140ms; the arrow turns in 200ms and back in 140ms, ending with it. From Emil's animation audit of Beneath: "Filters cleared · Undo" sits at the right too, where the line was (at the left the two words overlapped as they crossfaded); with reduced motion the arrow flips at once (a rule written for the prototype had kept it turning); a press shrinks the line to 96% in 140ms, as the round button does. The drawer, the one-outline card and their 380ms clock are gone with the full-width line. From the council (both of Emil's animation skills; Opus 9 Approve, Sol 8 Block, Argon 8.5 Approve): a press shrinks only from a finger or a mouse, never a key, and with reduced motion presses only lighten (the round button, the clear button, the line, "Clear filters" and Undo, which now shrink on press too); the line springs back in 140ms, as it pressed; "Clear filters" and Undo pressed with a key change the ledger, the line and the notice at once; with reduced motion the line and the notice trade places by opacity alone, unblurred (Undo had still blurred).
- Nov 13, 2026, late night: **the line says "Applied filters"** (Ronny: "Filtered by" "can clash with the actual filter tab" in advanced search; "with no number"). Just the words and the arrow, in the text colour, with no field names and no count: the round button's count already says how many, and the ledger says which. It replaces "Filtered by Type, Identity +3" (option C, earlier tonight).
- Nov 13, 2026, late night: **the ledger is Base UI's popover** (Ronny: building it ourselves "has just not gone the way that I've wanted it to"; Emil's list picks Base UI for a popup anchored to a button). `@base-ui/react` 1.9.0 now opens and closes the ledger, closes it on a press outside or Escape, hands focus back to the line, and keeps the card in the page until its close has played; our own listeners and timer for those are gone. Nothing players see changed: "Applied filters" under the round button, the card spanning the row (placed against the line's row, not its words), the same pop from the arrow (in 200ms, out 140ms), at once from the keyboard, fades only with reduced motion. Opening no longer moves focus; Tab goes from the line into the card.
- Nov 13, 2026, late night, from a UI review (Emil's ui-review, blocked on the first point): "Filters cleared · Undo" waits while it has focus or a mouse is over it, and its eight seconds start again when both have left; if it still goes with focus inside it, focus goes to the round button, never to the page (a keyboard user on Undo used to lose their place). Once the line or notice has faded, the row under the bar closes over 200ms on the house ease-in-out and the page comes up with it, instead of jumping 52px with nobody touching it (at once with reduced motion). The ledger's card is named "Applied filters" for screen readers, and the clear button is out of their reach while it can't be seen. The empty row the line leaves no longer lies over the notice.
- Nov 13, 2026, late night, a polish pass (Emil's ui-polish): with a mouse, the line and the text buttons ("Clear filters", Undo) hover as the round button does, a step lighter than their press, in 150ms on ease-out; the round button's hover now fades the same way instead of snapping, and a press still lands at once. Every page draws text antialiased with no faked weights (`globals.css`), not just the design pages.
- Nov 13, 2026, evening, from the council (Opus 7, Sol 8, Argon 6.5; all three blocked on the first point): an emptied bar owes no shuffle. Emptied while the cards are still gathering, the fan opens at once; mid-run, it waits at most for the run's hidden swap (240ms) and then opens while the run plays out under it, so the cards come home and fan out as one move (the fan used to wait up to a whole run, or two, after the words were back). Each run gives its return more time (the packet home at 480ms, the cut card at 570ms), so no card covers much more than 1.2px a frame and the loop never stands still for long. Gathering into the stack after the first letter eases in and out on the shuffle's curve, no longer the strong ease-out, which turned the cards 6° in one frame and then held them still for 100ms before the first cut. A wait for a run's end that fires late on a busy phone stops on that end instead of playing an extra run. The clear button fades out on the gentle ease-out, as it fades in. With reduced motion, a letter fades the cards to 70% and back over 600ms on the gentle curve, rather than holding still and blinking. Left for Ronny: whether deleting letters should shuffle at all (Argon: only letters added).
- Nov 13, 2026, night: the council approved the shuffle after four rounds (Opus 7 → 7.5 → 7 → 8.5, Sol 8 → 8 → 8 → 9, Argon 6.5 → 9 → 9 → 9.5). Rounds 2–4 fixed edge cases in the round-1 changes: a letter typed about half a second after the last one gets its own whole run; an emptied bar's last run ends when the motion preference changes, and, when the player leaves the bar during it, the cards stop and draw in like a search ended early and the run ends out of sight; a late timer on a busy phone stops the run before the next swap rather than playing it under the open fan (the clock read in a frame, since Chromium's, read from a timer after a long task, is stale). The try-out page's sampler scenarios (Typing to try) cover each.
- Nov 13, 2026, night: **deleting doesn't shuffle** (Ronny, agreeing with Argon from the council). Only text added (a letter typed, text pasted, typing over a selection) shuffles the cards; a delete ends any typing in progress, so the run under way finishes and the cards settle as the still stack, and emptying the bar opens the fan. SearchBar.tsx reads it from the field's input event (`inputType`). Before, each delete but the last kept the shuffle going, so holding backspace always emptied the bar mid-run.
- Nov 13, 2026, night: the open arrow is **Turn** (Ronny, from `/prototypes/open-arrow`, now deleted), the last of the search bar's placeholder icons. A plain chevron, 8px across and 4px tall in 1.5px round-ended lines (the clear icon's ×), in the line's label gray at the end of the line under the bar. It points down at the ledger and turns over to point up while the ledger is open, on the panel's clock: 180ms on the strong ease-out opening, the bar's 120ms closing, so the two start and end together. With reduced motion it changes at once, and so it does when the keyboard opens or closes the ledger (Enter, Space, Escape): Emil's standards give keyboard actions no animation. It holds still while the line fades out after "Clear filters" (and turns at once if Undo brings the line back before it has gone), and its centre sits under the round button's (the line's right padding is 12px). From the council (Opus 8.5, Sol 8, Argon 9). The others were Fold (the arms swing through flat, so the arrow never turns upside down) and Disc (the chevron cut out of the clear button's half-strength disc).
- Nov 14, 2026: **the search bar is approved** (Ronny, on `/preview`, #436), the first component. Its entry is under Components. The advanced-search icon keeps one still drawing for off and on: the count shows that filters are on (Ronny, over the council's other two views on #235). The try-out page `/prototypes/search-bar` is deleted; the six rounds and the twelve fonts it listed are in the Nov 9 lines above and in git history (`src/app/prototypes/search-bar/Harness.tsx`). The launch map (#205) and its open tickets were closed the same day, so later components are plain issues (`docs/agents/design.md`).
- Nov 14, 2026, after the approval: **a ledger that starts open takes the site's font.** While copying the approved states into Paper, the two pinned ledger frames on `/preview` turned out to draw their ledger in the phone's own font, not Bricolage: a ledger open from the first render was put on the page's body, outside its bar, because the bar hadn't given it a place yet. A ledger opened by a tap was always right. `SearchBar.tsx` now keeps that place in state, and `preview-ledger` checks that every ledger on `/preview` sits inside its own bar. Ronny approved before this fix, so the two pinned frames look slightly different from what he saw.
- Nov 16, 2026: **reading text is white, not Cream** (Ronny: on the search screen "everything is very yellow"). `text` is now Neutral 50, the palette's near-white, which beats Cream's contrast on every surface. Cream stays in the palette and stays the text on a Blue or Brown fill.
