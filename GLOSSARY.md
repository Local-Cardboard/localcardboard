# Local Cardboard

Local Cardboard helps Magic players find cards at nearby shops, compare prices and choose where to buy.

## Language

### Product and people

**Local Cardboard**:
The product as a whole, including the **site** and the **backend**.

**Local pilot**:
The first rollout of **Local Cardboard** to **players** and **shops** in one area.

**Player**:
Someone looking for Magic **cards** at local **shops**.
_Avoid_: user, customer, buyer

**Shop**:
A local game shop a **player** can visit in person to buy **cards**.
_Avoid_: store, LGS, seller, retailer

**Site**:
The **Local Cardboard** website that **players** use to find **cards** and compare **shops**.
_Avoid_: site for the API or a shop website

**API**:
The service that supplies the **site** with **search results**, **shop** information, prices and deck checks.

**Backend**:
The parts of **Local Cardboard** that provide the **API**, search, data storage and imports.

### Pages and views

**Page**:
A destination on the **site**, such as the **results page**.
_Avoid_: screen, view

**View**:
One way of displaying information within a **page**, such as a grid or list of **search results**.

**Home page**:
The starting **page** of the **site**.
_Avoid_: home screen, search page

**Results page**:
The **page** where a **player** browses **search results**.
_Avoid_: search page

**Card modal**:
The window for one **card**, its **printings** and the **copies** reported by **shops**. It opens over the **page** the **player** is on and has its own link.
_Avoid_: card page, card view, card window

**Shops page**:
The **page** where **players** browse **shops**.
_Avoid_: shop page

**Shop page**:
The **page** on **Local Cardboard** for one **shop**, including its location and **schedule**.
_Avoid_: shops page, shop website

**Deck checker**:
The **page** where a **player** can **check a deck** against local stock.

### Finding a card

**Search bar**:
The field where a **player** enters a **card** name or a search expression.

**Autocomplete**:
The part of the **site** that offers **suggestions** as a **player** types in the **search bar**.
_Avoid_: search results

**Suggestion**:
One **card** name offered by **autocomplete**. Choosing it opens the **card modal**.
_Avoid_: search result, spelling suggestion

**Spelling suggestion**:
A proposed correction to a submitted search. For example, a **player** searching for “lightnig bolt” might see “Did you mean Lightning Bolt?”
_Avoid_: autocomplete

### Search results

**Search result**:
One match from a submitted search. Depending on the grouping, it can represent a **card**, a **printing** or an artwork group that can span several **cards**.
_Avoid_: result tile when discussing the match itself

**Results grid**:
A **view** of **search results** arranged in rows and columns of **result tiles**.

**Result tile**:
The component in the **results grid** that displays one **search result**. A tile can include a **card image** alongside prices and other details.
_Avoid_: card, result card

**UI card**:
A visual container that groups related information and actions. A **result tile** is one example.
_Avoid_: card alone, UI card when the component has a specific name

**Card image**:
The picture of a particular **printing** or one of its faces.
_Avoid_: artwork when referring to the entire card image

**Pictured printing**:
The **printing** chosen to supply the **card image** for a **search result**, even if the image is missing. A **shop**'s **quote** may be for another **printing**.
_Avoid_: representative printing

**Default printing**:
The **printing** that opens in the **card modal** when no particular printing was requested, for example when opening a **suggestion**.

**Selected printing**:
The **printing** currently open in the **card modal**. It can be the **default printing**, the **pictured printing** or another one the **player** chose.

### Cards

**Card**:
A game piece as a **player** knows it, such as Lightning Bolt, across all its **printings**.

**Printing**:
A particular version of a **card** with its own **Scryfall ID**. Two printings can share a **set** and collector number but have different art.
_Avoid_: card when referring to one specific printing

**Copy**:
One physical **card** of a particular **printing**. A **shop** with two identical Lightning Bolts has two copies.
_Avoid_: item

**Oracle ID**:
Scryfall's identifier for a **card** across its **printings**.

**Scryfall ID**:
Scryfall's identifier for a particular object, such as a **printing** or a **set**.

**Card key**:
The identifier **Local Cardboard** uses to group **printings** of a **card**. It is the **oracle ID** when available and the **Scryfall ID** of the printing otherwise.

**Reversible card**:
A **printing** with a complete **card** on each side.
_Avoid_: double-faced card

**Double-faced card**:
A single **card** with two faces, one on each side.

**Shown printing**:
A **printing** eligible for display because it has no **content warning** and isn't **missing**.
_Avoid_: in-stock printing

**Content warning**:
A flag from Scryfall advising against displaying a **printing**.

**Missing**:
A **printing**, **set** or **card symbol** that Scryfall previously supplied and has since dropped. A **shop** can still have **copies** of a missing **printing**.

**Set**:
A collection of **printings** with its own **Scryfall ID**. Codes can be reused, and tokens, promos and Commander decks can have sets of their own.
_Avoid_: expansion, edition

**Set group**:
A **set** together with the related products released alongside it.

**Block**:
A group of **sets** in a storyline, such as Zendikar, Worldwake and Rise of the Eldrazi.

**Card symbol**:
A symbol in a mana cost or rules text, including the tap symbol `{T}`.
_Avoid_: mana symbol when the symbol doesn't represent mana

**Set symbol**:
The icon beside a **card**'s type line that identifies the **set**.
_Avoid_: set icon, expansion symbol

**Finish**:
The surface treatment of a **copy**, either nonfoil, foil or etched. Special foils such as surge and textured count as foil.
_Avoid_: normal for nonfoil

**Condition**:
The degree of wear on a **copy**, such as Near Mint or Lightly Played.

**Language**:
The language printed on a **copy**. Copies in different languages can share a **printing**.

### Stock

**Listing**:
One **shop**'s stock of a single **printing** in one **finish**, **condition** and **language**. Three Near Mint **copies** share one listing, while two otherwise identical Lightly Played copies share a second.
_Avoid_: stock line, inventory item, copy

**In stock**:
Reported by a **shop** as having at least one **copy**. The exact quantity can be unknown.
_Avoid_: available

**Out of stock**:
The **shop** reports zero **copies** of the **card** or **printing** in question.
_Avoid_: stock unknown, no matching copies

**Stock unknown**:
No stock report from the **shop** has been accepted yet. An empty **stock arrival** still counts as a report.
_Avoid_: out of stock

**Quantity unknown**:
The **shop** reports a **listing** as **in stock** without saying how many **copies** it has.
_Avoid_: stock unknown

**Price unknown**:
The **shop** hasn't provided a **shop price** for a **listing**. The **copies** can still be **in stock**.
_Avoid_: free, zero dollars

**Source**:
The origin of a **shop**'s stock reports, such as a particular file feed.

**Stock arrival**:
A complete stock report accepted from one **source** for one **shop** at a particular time. An empty list counts as an arrival.

**Last updated**:
The time of the **stock arrival** behind a **listing**, even when its quantity and **shop price** stayed the same.
_Avoid_: last changed

**Stock coverage**:
How many **counted shops** have ever had a **stock arrival**, even an empty or old one. This says nothing about which **cards** are **in stock** today.
_Avoid_: coverage alone, deck coverage

**Inventory system**:
The software or spreadsheet a **shop** uses to keep track of its stock.

**Inventory route**:
The way a **shop** agrees to share stock from its **inventory system** with **Local Cardboard**.

**Store access**:
An **inventory route** that gives **Local Cardboard** read-only access to a **shop**'s **inventory system**.

**Scheduled export**:
An **inventory route** where the **inventory system** sends stock automatically on a schedule.

**Spreadsheet export**:
An **inventory route** where the **shop** sends a stock file itself.

### Prices

**Shop price**:
What a **shop** asks for one **copy** on a **listing**.
_Avoid_: price alone when it could mean market price

**Market price**:
TCGplayer's reference price for a **printing** in one **finish**, as of a particular date. The latest known price can predate the most recent market report.
_Avoid_: price alone when it could mean shop price

**Quote**:
The lowest **shop price** for a **matching copy** at one **shop** when the **search result** was shown.
_Avoid_: offer

**Price check**:
A comparison of the original **quote** with the **shop**'s current prices and stock for the **card** the **player** opened. The check uses the original filters and **search area**.

**Offer**:
The current lowest **shop price** and all matching **listings** tied at that price after a **price check**. The offer is unavailable if no **matching copy** has a known price.
_Avoid_: quote

**TCGplayer product ID**:
TCGplayer's identifier for a product. An etched **finish** can have its own ID, and some older **printings** share an ID with a foil twin.
_Avoid_: collector number, TCGplayer ID

### Search

**Search syntax**:
The part of Scryfall's search language that **Local Cardboard** supports, plus local **search words**.

**Term**:
One part of a search that tests a condition, such as `t:creature` or `usd<5`.

**Search word**:
The part of a **term** that names what it tests, such as `t` in `t:creature`. For `is:`, `has:` and `not:`, the word includes the value, as in `is:foil`.
_Avoid_: keyword

**Keyword**:
A named Magic ability, such as flying.

**Nickname**:
A **search word** for a group of **cards** whose membership **Local Cardboard** defines, such as `is:fetchland`.

**Search area**:
A place and a distance from it that together determine which **shops** count.
_Avoid_: location alone, radius alone

**Counted shop**:
A **listed** **shop** inside the **search area**. Without an area, all listed shops count.
_Avoid_: nearby shop

**Matching copy**:
One **copy** that meets all required copy filters and is reported **in stock** by a **counted shop**. A $1 nonfoil and a $6 foil together can't satisfy a search for a foil under $5.
_Avoid_: fitting copy

**No matching copies**:
None of the reported **copies** meets all the **player**'s filters. A **shop** could still have the **card** in another **finish** or **condition**.
_Avoid_: out of stock

**Display option**:
A search instruction that controls order, **printing** preference, grouping or which results qualify.

**Extras**:
Items such as tokens, emblems and art-series **cards** that a plain search usually leaves out. Being from an Un-set alone doesn't make a card an extra.

**Function tag**:
A Scryfall tag for what a **card** does in the game, such as sacrifice outlet.
_Avoid_: oracle tag, art tag

**Art tag**:
A Scryfall tag for what a picture shows, such as a squirrel.
_Avoid_: illustration tag, function tag

**Tagging**:
A link between a **function tag** and a **card**, or between an **art tag** and an illustration.

**Tag name**:
A short name, display name or alias that a tag answers to in search.

**Child tag**:
A narrower tag under a broader one. A search for the broader tag includes its child tags.

**Hidden tag**:
A tag whose own **tag names** and **taggings** no longer count in search. A broader tag can still reach its **child tags**.

### Decks

**Deck list**:
The **cards** and quantities in a deck, organized into sections such as commander, main deck and sideboard.
_Avoid_: decklist

**Check a deck**:
Compare a **deck list** with each **counted shop**'s stock to see its **deck coverage** and priced subtotal.
_Avoid_: deck import

**Deck coverage**:
How many requested **copies** one **shop** can supply from its reported stock. A **listing** without a count covers one copy if **in stock**, and unpriced copies count toward coverage but stay out of the priced subtotal. Plains, Island, Swamp, Mountain and Forest never count, though snow-covered basics and Wastes do.
_Avoid_: coverage alone, stock coverage

### Shops

**Shop website**:
The **shop**'s own website outside **Local Cardboard**.
_Avoid_: shop page

**Shop link**:
A link from **Local Cardboard** to a **shop website**.
_Avoid_: link to the shop page

**Click**:
A recorded use of a **shop link**. A click alone doesn't establish that the **shop website** loaded, that a **player** visited the **shop** or that they bought anything.
_Avoid_: visit, sale

**Slug**:
A **shop**'s permanent short name, such as `board-wipe-owasso`. It stays the same through renames and moves.

**Listed**:
Visible to **players** as a **shop** on **Local Cardboard**. A listed shop can have no **listings**.

**Schedule**:
A **shop**'s opening hours and **weekly events** together.

**Weekly event**:
A recurring Magic session at a **shop**, such as Commander every Thursday at 6 pm.

**Format**:
A way of playing Magic, such as Commander or Draft.
_Avoid_: event type

**Open now**:
Whether a **shop** is open at the current local time, including hours that run past midnight. Missing hours mean the answer is unknown.

**Events this week**:
A **shop**'s **weekly events** for today and the next six days in its time zone, including events earlier today.
_Avoid_: upcoming events

### Imports

**Import run**:
One attempt to bring in a single source of data, such as Scryfall **cards** or **market prices**.

**Odd record**:
An entry an **import run** skips and reports because it doesn't have the expected form.

**Safety brake**:
A safeguard that stops a suspect **import run**, for example when a large share of **market prices** disappears.
