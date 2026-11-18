# Local Cardboard

Shows Magic players which local game shops have a card in stock, then sends them to the shop to buy it.

## Language

### People

**Player**:
Someone who uses the site to find cards.
_Avoid_: user, customer, buyer

**Shop**:
A local game shop players can visit in person to buy cards.
_Avoid_: store, LGS, seller, retailer

**Format**:
A way of playing Magic with its own rules for which cards are allowed, e.g. Commander, Modern or Draft.
_Avoid_: game type, event type

### Cards

**Card**:
A game piece as players know it, e.g. Lightning Bolt, whatever set it was printed in. All its printings share one oracle ID. One search result is one card.

**Printing**:
One specific version of a card: its set, collector number and art. Stock lines and market prices each belong to one printing.
_Avoid_: card (Scryfall's word for one printing)

**Oracle ID**:
Scryfall's ID for a card as a game piece. Every printing of Lightning Bolt shares one oracle ID; each printing has its own Scryfall ID.

**Reversible card**:
A printing with a whole card on each side, usually the same card with different art, e.g. Secret Lair's Reckoner Bankbuster.
_Avoid_: double-faced card (one card with two faces, a different thing)

**Extras**:
Cards Scryfall leaves out of results unless a search names them: tokens, emblems, art-series cards, planes and phenomena, schemes, vanguards, memorabilia, helper cards typed Card, and playtest, holiday, HasCon and Heroes of the Realm cards and The List's Unfinity cards (Scryfall's word). Un-set cards are not extras. They have printings and stock lines like any other card.

**Content warning**:
Scryfall's flag on a printing it advises against using, e.g. the printings of the seven cards Wizards removed from play in 2020 over racist depictions.

**Shown printing**:
A printing search and screens may show: one with no content warning that isn't missing.
_Avoid_: searchable printing, visible printing

**Set**:
Printings released together under one Scryfall code, e.g. BLB. Token, promo and Commander-deck products count as sets of their own.
_Avoid_: expansion, edition

**Set group**:
A set plus the products released with it (Commander decks, tokens, promos, art series), e.g. everything that came out with Bloomburrow. What players usually mean by a set.

**Block**:
Wizards' old storyline grouping of consecutive sets (1997–2019), e.g. Zendikar, Worldwake and Rise of the Eldrazi.

**Finish**:
How a printing's surface is made: nonfoil, foil or etched. A printing comes in one or more finishes. Special foils (surge, galaxy, textured, …) are foil.
_Avoid_: normal (MTGJSON's word for nonfoil)

**Condition**:
Wear on a physical copy: Near Mint, Lightly Played, etc. Belongs only to a stock line; a printing has no condition.

**Language**:
The language a copy is printed in, recorded on its stock line. An English and a Japanese copy of the same printing are one printing, but a Japanese alternate-art card is a printing of its own.

**Card symbol**:
A symbol used in mana costs and card text, e.g. {T}, {W} or {2/G}.
_Avoid_: mana symbol ({T} isn't mana)

**Set symbol**:
The small icon beside a card's type line that shows which set it is from.
_Avoid_: set icon (Scryfall's word), expansion symbol

### Stock

**Copy**:
One physical card a shop has. A shop's copies of one printing in one finish, condition and language make up one stock line.
_Avoid_: card (the game piece, whatever its printing), item

**Stock line**:
One shop's copies of one printing in one finish, condition and language, with a quantity (or just "in stock") and a shop price. Two Near Mint copies and one Lightly Played copy of the same printing are two stock lines.
_Avoid_: stock item, listing, inventory item

**In stock**:
A shop has a card, or one printing of it, in stock when it has a stock line for it with at least one copy, according to the latest stock the shop gave us.
_Avoid_: available

**Last updated**:
When the latest stock a shop gave us that holds a stock line reached us. Every line in it shares that time, whether or not it changed.
_Avoid_: last changed

**Shop price**:
What a shop asks for one copy on a stock line.
_Avoid_: price on its own (say which)

**Inventory system**:
The software a shop keeps its stock in: Shopify, Square, Lightspeed, TCGplayer Pro, or a spreadsheet.
_Avoid_: shop system

**Inventory route**:
How a shop's stock reaches us from its inventory system; `none` until the shop agrees to one.
_Avoid_: stock route

**Store access**:
An inventory route where the shop gives us a read-only key to its inventory system. Never reading the shop's website.

**Scheduled export**:
An inventory route where the inventory system sends us a stock file on a schedule.

**Spreadsheet export**:
An inventory route where the shop exports a stock file and sends it.

### Prices

**Market price**:
TCGplayer's price for a printing in one finish, worked out from recent sales on TCGplayer. The only reference price we keep.
_Avoid_: price on its own (say which)

**TCGplayer product ID**:
TCGplayer's number for one product it sells, carried by many inventory systems. Usually one per printing, though an etched version can have its own, and some old printings share one with a twin, usually their ★ foil version.
_Avoid_: TCGplayer ID on its own (a set has a TCGplayer number too)

### Search

**Search syntax**:
Scryfall's search language, e.g. `id<=bg t:creature o:dies`, as our search understands it.

**Search word**:
The label that says what a term tests, e.g. `t` in `t:creature` or `usd` in `usd<5`. For `is:`, `has:` and `not:`, the word includes what follows the colon: `is:foil` and `is:fetchland` are two different search words.
_Avoid_: keyword (in Magic, a keyword is an ability like flying)

**Term**:
One part of the search syntax that tests one thing about a card: a search word, a comparison and a value, e.g. `t:creature` or `usd<5`.

**Display option**:
A search word that changes how results are shown, not which cards match: `order:`, `direction:`, `prefer:`, `unique:` and `include:` (Scryfall's name for them).
_Avoid_: display keyword (in Magic, a keyword is an ability), option on its own

**Advanced search**:
The popup form that writes search syntax into the search bar, and fills itself in from the bar.

**Search area**:
A place and a distance from it, chosen by the player. Only listed shops inside it count when search shows who has a card in stock.
_Avoid_: range, radius, location (the place alone)

**Home screen**:
The first screen a player sees at the site's address. It holds the search bar; the results are another screen.
_Avoid_: home page, search page, landing page

**Recently viewed**:
The cards whose card view a player last opened, newest first, kept in that player's browser.
_Avoid_: recent searches, history

**Representative printing**:
The printing whose image stands for a card in search results.

**Function tag**:
A community-written Scryfall tag for what a card does in the game, e.g. sacrifice outlet.
_Avoid_: oracle tag (Scryfall's name), art tag (describes the picture instead)

**Art tag**:
A community-written Scryfall tag for what a card's picture shows, e.g. squirrel.
_Avoid_: illustration tag, function tag (describes what the card does instead)

**Child tag**:
A narrower tag filed under a broader one, e.g. blood-artist-ability under death-trigger. Searching for a tag also finds the cards of its child tags.

**Tagging**:
One link between a tag and what it describes: a card, for a function tag, or an artwork, for an art tag.
_Avoid_: tag (the label itself), card tag

**Tag name**:
Any name a tag answers to in search: its short name, its display name or one of its other names. Names can change; the tag's Scryfall ID doesn't.
_Avoid_: slug (a shop's permanent short name), label

**Hidden tag**:
A tag switched off by us. Its own name and taggings stop counting; the child tags under it still count.

**Nickname**:
A search word for a named group of cards that Scryfall doesn't define publicly, e.g. `is:fetchland` or `is:commander`.

### Shops

**Slug**:
A shop's permanent short name: its common name plus city, e.g. `board-wipe-owasso`. Never changes, even if the shop renames itself or moves.

**Listed**:
Whether a shop is shown on the site. Shops are hidden, never deleted.

**Counted shop**:
A listed shop inside the search area, or any listed shop when there is no search area: the only shops whose stock players are shown.
_Avoid_: nearby shop

**Weekly event**:
A game night that repeats every week at the same time, e.g. Commander on Thursdays at 6 pm.

**Schedule**:
A shop's opening hours and weekly events together.
_Avoid_: calendar

### Imports

**Odd record**:
A record in a source file that doesn't look right. It is skipped and listed; a few are allowed per run.

**Safety brake**:
An import's stop when a run would remove or drop too much at once: nothing changes until a person checks and reruns it.

**Missing**:
A printing, set or card symbol that Scryfall no longer lists. It is kept, never deleted, but neither search nor screens show a missing printing.

**Import run**:
One run of one import for one source (the Scryfall card file, MTGJSON's prices, one tag file, the shop file, one shop's stock), recorded in the run log, skipped and failed runs too.
_Avoid_: job (the command, which can hold several import runs), sync

### How we work

**Orchestrator**:
The session Ronny talks to. It owns the code and the outcome: it briefs each worker, reads their work, pushes back, answers review findings, advises a worker that asks, and accepts each ticket. It makes small fixes itself and builds no ticket.
_Avoid_: senior, lead, foreman

**Worker**:
Any model the orchestrator starts to do a job: a builder, a Paper builder, a tester or a reviewer. Together they are the team.
_Avoid_: helper, child, subagent, agent

**Builder**:
A worker that writes one ticket's code and tests, in its own worktree, and fixes what the orchestrator sends back. It never reviews, pushes or opens a PR.
_Avoid_: implementer, coder

**Paper builder**:
A worker that changes one board in Paper and nothing in the repo. It runs only on Ronny's word.

**Tester**:
A worker that runs built work it didn't write: the full test suite and the ticket's examples for real. It reports what it saw and never changes code.
_Avoid_: QA

**Reviewer**:
A worker from the other vendor than the builder. It reads work and reports findings, and never changes code.

**Ticket review**:
A reviewer's reading of one ticket's work.

**Final review**:
A reviewer's reading of the whole branch, once, when every ticket of the spec is in.
_Avoid_: end-of-spec read

**Second opinion**:
One read-only opinion from Astra on a builder that has failed the same ticket twice. It is not a role: it builds nothing.
_Avoid_: stuck opinion, adviser

**Session**:
Ronny's conversation with the orchestrator.
_Avoid_: chat, conversation

**Thread**:
One worker's conversation with the orchestrator, started by the orchestrator during a session. It holds everything that worker has read and done.
_Avoid_: chat, context

**Brief**:
What a worker is started with: its role's standing page (the builder brief, the Paper builder brief, the tester brief or the review brief) plus this job's particulars. A worker knows nothing the brief doesn't give it.
_Avoid_: prompt, task

**Question**:
A message into a worker's thread that asks about its own work. It changes nothing by itself.

**Pushback**:
A message into a builder's thread that sends work back because it drifts from the ticket, the spec or the brief. The builder is expected to change something.

**Finding**:
One problem a reviewer reports, with a number that never changes, a severity (blocker, should or nit) and the line it rests on. The orchestrator answers each one: fixed, disagree or declined.
_Avoid_: issue (a GitHub issue), comment, bug

**Ledger**:
The list of a review's findings, each with its answer, plus every question asked about one and what the reviewer said.

**Round**:
One report from a reviewer. A review has up to three.

**Re-check**:
A round after the first. The reviewer looks only at the findings still open and the code changed since.

**Accept**:
The orchestrator's call that a ticket is done: its review is settled and its tests pass. A builder stopping is not acceptance.
_Avoid_: approve (a reviewer's verdict), merge (Ronny's word)

**Spec**:
The written agreement for work bigger than one sitting: what is built and what is not. It gets one branch and one PR.

**Ticket**:
One thing you could see or use, cut from a spec and built by one builder.
_Avoid_: task, story

**Milestone**:
The spec, its tickets and its PR, grouped under one number that never changes.

**Council**:
Three delegates, one from each of three providers, reviewing until all are satisfied, only on Ronny's word. Its rules are the `council` skill, tstack's copy as published.
