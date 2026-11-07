# Design

The spec every screen is built and reviewed against. Written with Ronny in an interview, Nov 6, 2026 ("Design brief", #227). Process and stages: "How we design the screens" (#213); the design tools are being retried there (Nov 7).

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
6. **Browse trending.** It lives on the home page under the search bar. The search bar still has the most weight there.

A one-card search goes straight to that card's view (players expect this from Scryfall).

## First feature to design

Find a card: search page → results → card view → shop page, all the way through, in grayscale, before any other flow.

## Personality

- **Art first, with print textures** (revised with Ronny, Nov 7, 2026, #228; the brutalist layer dropped the same day, see the log). Two layers stand, and the overall look is being found again with Impeccable:
  - **Art first:** a clean, dense grid where card art leads and the chrome steps aside (Savee). Several cards must fit on a screen, so no gallery spacing (Foundation).
  - ~~**A brutalist, zine edge**~~ (dropped Nov 7: "brutalism isn't the look I'm really going for anymore after seeing the first mockups"). The look that replaces it is open.
  - **Print textures:** dither, halftone and bitmap as the texture layer (aiforui.dev/lab's renders, the images on hermes-agent.nousresearch.com, sondaven.com's bitmap type). The reason: Magic cards are themselves printed in halftone dots, so the texture is a nod to how cards are printed, not to computers.
- **Not a tech tool and not a terminal theme.** The site is about cards, so nothing should read as a developer product (code rain, bracketed labels, command lines). Not luxury either.
- **Emil Kowalski's craft still holds:** polish you feel, exact numbers, every detail finished. Apple-level finish, not Apple's look.
- **Where the texture goes:** any decorative spot (headers, section backgrounds, shop-page banners, loading pictures, the search page before a search, empty results). Never on card art (Scryfall's image rule), and never behind prices, stock lines or anything being read.
- **Texture material:** our own only (#213). Sev's mascot first, then a dot-matrix Tulsa map and public-domain engravings. Shop photos only with that shop's yes. ASCII, bitmap and dither all stay.
- **The logo is never textured:** no dither, halftone or ASCII on it; it stays as Sev made it.
- **Idea to try:** Sev's mascot as a spinning ASCII figure in the background at the top of the screen. The search bar may overlap its lower part with a translucent fill, so the mascot shows through faintly (Ronny, Nov 7); the bar's text still meets AA. This is the one place texture sits behind something being read.
- **Not "made by a guy who likes Magic":** what makes most Magic sites feel cheap is unfinished detail, and that is what we avoid.
- **Exact, not playful,** for the data: prices, conditions, quantities and "last updated" are facts, set out cleanly. Fairly packed, because a card can have stock lines at many shops.
- **Hard corners.** Card images keep their real printed corners. Every other element gets one fixed, small radius (2–4px; the exact value is set in "Type, spacing and gray systems"). Never mix square and rounded corners.
- **Motion is crisp and quick:** no bounce on UI, ambient motion only in the textured art spots.
- **Wording** is plain, short and friendly. On screen it's always "shop", never "store" or "LGS", and data never gets exclamation marks. Card words players use (NM, foil) need no explanation. The full voice comes from the "Voice and wording" ticket.
- **Colour:** grayscale for the mockups only. Sev's palette arrives later and drops into the theme (#213). Tinting a card's page from its own art (as Luma tints an event from its photo) is undecided and is tried at the card view's design.
- **Dark only** at launch.

### Ronny's notes on the references

In his words where possible (Nov 7, 2026, #228). The Paper moodboard (`01 Moodboard`) holds the screens.

- **Savee:** his favourite; clean, art-centric, everything intentional. But it's plain, and he likes the bitmaps and fun elements too.
- **Luma:** clean, thoughtful layout that "tells you what to do with your eyes". He likes how an event page takes its colours from the event photo (hence the open question on tinting from card art).
- **Apple Games:** fun, playful and colourful, but too rounded; harder edges suit a Magic card.
- **Farfetch:** fun hierarchy and unusual layouts, but luxurious, which isn't his style or the logo's. He wants grungier and more brutalist.
- **Foundation:** art-centric, but far too spacious to view many cards at once.
- **aiforui.dev/lab:** the bitmaps are "so clean"; something to bring in. It's the bitmap look he means, not its layout.
- **hermes-agent.nousresearch.com:** "nails the look", the images especially. Card art stays the main show, so it applies to our own decorative art.
- **sondaven.com:** another bitmap background texture.
- **Locomotive's sites** (pangrampangram.com and their e-commerce work): the design language feels unique, and their shop sites fit best. Their heavy scroll effects would tire a player scrolling a long list of cards fast, so not those.
- **contentarchitecture.dev, radpowerbikes.com, shop.whoop.com, vercel.com:** on his list without notes (Claude's read: a brutalist edge, and plain, confident product grids).
- **ascii-magic.com:** a tool for making ASCII art, kept for his own memory, not a reference for the site's look.
- **One Year:** he liked its playful animations that move alongside you, not its look. Dropped.
- **Dither, ASCII, bitmap:** he really enjoys it, but it was one idea, not a lock-in.
- **Corners as a nod to the card:** a card is 63 × 88 mm with about a 2.5 mm corner, about 4% of its width (2.8% of its height). Worth exploring for interface corners; the 2–4px range above stands until then.

## Principles

1. **Answer first** (Hick's law: the more choices, the slower the decision). We will put who has the card nearby, and the price, at the top of every card view on a 375px-wide phone, without scrolling. We will not put art, rules or related cards above the stock.
2. **Motion that never costs speed** (Doherty threshold: people stay engaged when the site answers within about 0.4s). We will animate generously (sheets, presses, screen changes, the textured art spots), using only transform, opacity and clip-path, and every animation can be interrupted by a tap. Results are usable within about 2s on a mid-range phone on 4G. Card images load at the size shown, with their space reserved. We will not let an effect delay results, stutter on a mid-range phone, or make the page jump. Texture art loads last.
3. **Familiar patterns, our own finish** (Jakob's law: people expect a site to work like the sites they already use). We will use the search bar, card grid and card page that players know from Scryfall, and the distance / open now / Directions pattern from map apps, with standard controls. We will not invent gestures or controls for core tasks; our own character lives in type, detail and the print textures.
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
- **Location is never saved** (decision 74).
- **Nothing is locked behind an account.** A player can make one, but it only adds keeping things (such as a list) across browsers and devices. We say so once, where it matters (next to a saved list), never in a popup or banner. The wording is decided in "Player accounts" (#212).
- **A searching player is never asked to sign in.**

## Site-wide patterns

- **The card view:** sheet, dropdown or page is settled by comparing prototypes at the card screens' sketch stage. The current lean is a sheet over the grid with its own web address: back closes it, links share it, and opening the link directly shows it as a full page. A dropdown is the last choice, because it moves the grid and hides what's below it.
- **Floating buttons on long result lists:** filter/sort and back-to-top together at the bottom right, each at least 44px. There is no sticky search bar; back-to-top leads to the search.
  - Padded above Safari's bottom bar and the home indicator (safe-area insets).
  - Back-to-top appears only after about one screen of scrolling.
  - Filter/sort opens a sheet over the results. Closing it without a change keeps the scroll position; applying a filter goes to the top of the new list.
  - Hidden while the keyboard is open, and the page gets enough bottom padding that nothing stays under them.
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
- Every shared or refreshed link opens the right thing, never a 404 or the home page.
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
- Meets WCAG 2.2 AA: 4.5:1 contrast for body text, 3:1 for large text, controls and focus rings; every control reachable and visible by keyboard. Print textures never lower text contrast.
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

## Systems

To be set in "Type, spacing and gray systems" (#229), after style exploration (#228).

### Type
### Spacing and sizing
### Color
### Depth
### Shape

## Decisions log

- Nov 6, 2026: the brief above (#227). Polish means finish, not extras. The card view's form is left to prototypes. There is no terminal theme; ASCII is the accent.
- Nov 7, 2026: Personality revised after Ronny turned down six written styles (#228): art-first brutalism with print textures, taken from his references and the working logo. ASCII/code-rain and the tech-tool mood are out; dither and halftone stay, as a nod to card printing. Hard corners; texture allowed in any decorative spot. Reason: the old direction read as a developer tool, not a site about cards.
- Nov 7, 2026: Ronny's notes on each reference added; design-kit tool names removed after Ronny uninstalled design-kit. He is trying the taste skill and Impeccable instead (#213).
- Nov 7, 2026: the brutalist layer is dropped (Ronny, after seeing the first mockups); ASCII, bitmap and dither stay, the logo is never textured, and a spinning ASCII mascot at the top is an idea to try. The look is rolled again with Impeccable on the phone search page (#228).
- Nov 7, 2026: WCAG 2.2 AA is the accessibility bar for every screen (Ronny, #228), chosen while setting up Impeccable, whose product record (`PRODUCT.md`) is built from this file. Impeccable never writes this file.
- Nov 7, 2026: the Display Case sketch becomes the working draft of the landing page (before a search), refined with Ronny one version at a time until the look is right; Sev's wordmark and grinning-card mascot (as ASCII) are in it. Card images are gray boxes until the layout is right. Grayscale until Ronny says otherwise; colour is Sev's. How sessions work on it: `docs/agents/design.md` (#228).
