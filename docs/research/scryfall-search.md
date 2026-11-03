# Scryfall search syntax: research for search (issue #23)

> **Keep this note current.** When a build measures Scryfall doing something this note doesn't say, or says differently, record it in §2 (dated, with the query) in the same commit as the code that follows it. Measure with `npm run scryfall:search`.

Checked on 2026-10-29 (about 05:25–06:00 UTC) against the live Scryfall pages (the [syntax guide][syn], [advanced search][adv], [regular expressions][rx], [Tagger tags][tt], the API docs for [cards][cards], [search][search], [tags][tags] and [bulk data][bulk], the [blog][b-api] and the FAQ), 42 requests to the [search API][api-q], and Scryfall's bulk files of 2026-10-28 from the [bulk-data list][bulk-api]: [Default Cards][f-dc] (`default-cards-20261028210600`), [Oracle Cards][f-oc] (`…20261028210203`), [Oracle Tags][f-ot] (`…20261028210039`) and [Art Tags][f-at] (`…20261028210121`). Older versions of Scryfall's pages come from the Wayback Machine. Context7's copy of the API docs (crawled about 2026-10-09) agreed with the live pages; the syntax guide did not come up in it, so it was read live. Figures marked "measured" come from those requests (all listed in §7) or from counting the files that day. Nothing here is a decision.

Terms follow the [glossary][gloss]: a **search word** is one part of the syntax (`t:creature`); a **function tag** is what Scryfall calls an Oracle tag; a **nickname** is an `is:` word for a group Scryfall doesn't define publicly.

## Summary for Ronny

Scryfall's search language is a set of short search words, such as `t:creature` (card type), `o:dies` (rules text) or `id<=bg` (fits a black-green Commander deck). Players combine them with spaces, "or", brackets and minus signs. Almost every search word reads a detail that is already in the card file we load each night.

The facts that matter most:

1. **Nearly all of the search language works from data we already have.** Colours, types, rules text, costs, power, rarity, sets, formats, artists, frames, prices and dates are all in Scryfall's card file. A few search words need something else: Scryfall's set list (which we also load), its tag files, or lists only Scryfall keeps (cube lists, some nicknames).
2. **Criterion C is answered with community tags, and Scryfall now publishes them.** Scryfall's tool for "rewarded when creatures die or are sacrificed" is its function tags, such as `otag:death-trigger` and `otag:sacrifice-matters`. Since about June 2026 Scryfall has offered them as two daily downloads (function tags 6 MB, art tags 13 MB). Using the download, I got the same answers as Scryfall's own search: 136 of 136 cards for "sacrifice matters", and 33 of 33 black-green "Blood Artist"-style cards.
3. **The tags are written by paying Scryfall supporters, not by Scryfall staff.** Scryfall checks them but says it can't promise they are free of mistakes or abuse. It asks apps to track tags by their ID (names change) and to be able to hide a bad tag quickly. There is no separate licence: Scryfall's normal data rules apply (free to use, no paywall, and the app must add something of its own).
4. **A and B are plain card facts.** "Fits black-green" is `id<=bg`: 13,375 cards. "Pest creatures" is `t:pest`: 8 cards today, all black, green or both. Scryfall's `t:pest` doesn't count Changelings (which are every creature type in the game), and Pest tokens show up only when asked for. One card is A, B and C at once: Gorma, the Gullet.
5. **Scryfall's defaults hide some things.** It shows one result per card, sorted by name. It hides tokens, art cards, planes, schemes, and playtest and holiday joke cards unless asked. It shows Un-set joke cards and online-only cards. Which printing's picture stands for a card is Scryfall's own choice, and it isn't documented.

Surprises: the tag downloads appeared quietly in mid-2026, with no blog post. Scryfall's tag search automatically includes "child" tags (narrower tags filed under a broader one), which the download leaves for us to do. The `~` sign ("this card's name") also matches "this creature", "this land" and short names such as "Boseiju". A plain word such as `bolt` finds it inside longer names (Boltwing Marauder) and ignores accents and hyphens. Scryfall says it is built on PostgreSQL, the database we use, and its pattern matching behaves like PostgreSQL's. `is:fetchland` means exactly 10 classic lands, while the community "fetchland" tag has 56 cards. And `!"Lightning Bolt"` (exact name) returns two cards, because a 2026 card has a half called Lightning Bolt.

## 1. Search words and operators

Scryfall documents its search words on the [syntax guide][syn] and in the [advanced search form][adv]. The tables give each word's aliases, accepted values, the comparisons it takes and what it matches. "Comparisons" means `=`, `!=`, `<`, `<=`, `>` and `>=`; `:` is the plain form. Where the guide shows only `:`, no other comparison is documented. `is:`, `not:` and `has:` words are listed in §4; the data each word reads is in §6.

### 1.1 Colours and colour identity ([guide][syn-colors])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `c:` (`color:`; `colors` in Scryfall's own examples [b-colors]) | letters `w u b r g`; names (`blue`); `c`/`colorless`; `m`/`multicolor`; every guild, shard, college and wedge name (`azorius`, `bant`, `quandrix`, `abzan`); four-colour names `chaos aggression altruism growth artifice`; a number of colours (`c=2`) | `:` and all comparisons | The card's colours. `c:rg` means at least red and green: `:` acts as `>=` [b-2018]. Measured Oct 30, 2026: `m` means two colours or more with `:`, `=`, `>` and `>=` (4,691 cards each), fewer than two with `<` and `!=` (29,391), and every card with `<=` (34,025) |
| `id:` (`identity:`) | same as `c:` | `:` and all comparisons | Colour identity. `id:` acts as `<=` ("fits a deck of these colours") [b-2018]; measured: `id:bg` and `id<=bg` both 13,375 (q28, q29) |
| `has:indicator` | — | — | Cards with a colour indicator |

### 1.2 Mana ([guide][syn-mana])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `m:` (`mana:`) | card symbols as in the Comprehensive Rules (`{G}`); shorthand `2WW` for unsplit symbols; split symbols must be braced (`{2/G}`, `{R/P}`) | `:` and comparisons: "greater" means all the same symbols and more, "less" a subset | Symbols in the mana cost |
| `mv` (`manavalue`; `cmc` in a Scryfall example [b-2018]) | number, `even`, `odd` | all comparisons; `:even`, `:odd` | Mana value |
| `devotion:` | single-colour or hybrid symbols, e.g. `{u/b}{u/b}{u/b}` | `:` and comparisons | Permanents giving that much devotion |
| `produces:` | colour letters, e.g. `wu` | `:`, `=` (example `produces=wu`); measured: all comparisons | Mana the card can produce. Measured Oct 30, 2026: `:` and `>=` mean at least these (898 cards for `wu`), `>` more than these (847), `<=` some of these and no other, leaving out cards that make no mana (219), `<` the same but not exactly these (168), and `!=` every card but the 51 that make exactly these |

`is:hybrid` and `is:phyrexian` find hybrid and Phyrexian symbols (§4).

### 1.3 Types, rules text and keyword abilities ([types][syn-types], [text][syn-oracle])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `t:` (`type:`) | any supertype, card type or subtype; partial words allowed (`t:legend`), but a type Scryfall knows matches only itself (`t:land` doesn't find Lander; §2); a regex | `:` | The type line |
| `o:` (`oracle:`) | words, `"quoted phrases"`, `~`, a regex | `:` | Current Oracle text, without reminder text |
| `fo:` (`fulloracle:`) | as `o:` | `:` | Oracle text including reminder text |
| `kw:` (`keyword:`) | a keyword ability, e.g. `flying` | `:` | Cards with that keyword ability |

### 1.4 Power, toughness, loyalty and defense ([guide][syn-stats])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `pow` (`power`), `tou` (`toughness`), `pt` (`powtou`, total), `loy` (`loyalty`) | a number, or another of these stats (`pow>tou`) | all comparisons | Power, toughness, their total, starting loyalty |
| `def` (defense) | — | — | Not a search word. Not on the guide or the form, and `t:battle def=3` finds every battle with the warning "Unknown keyword “def”", as `t:battle foo=5` does (checked Oct 30, 2026). So we don't build it: `def` is an unknown word like any other. `def>=5` matches nothing (q41, q42), as any unknown word does with `>=` (§2; Nov 2, 2026) |

### 1.5 Rarity ([guide][syn-rarity])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `r:` (`rarity:`) | `common uncommon rare special mythic bonus` (the guide's example `r>=r` uses the letter) | `:`, `<`, `>=` and the other comparisons | Print rarity |
| `new:rarity` | — | — | Reprints at a new rarity for the first time |
| `in:` + rarity | `in:rare` | — | Cards ever printed at that rarity |

### 1.6 Sets, blocks, set groups, set types and collector numbers ([guide][syn-sets])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `s:` (`e:`, `set:`, `edition:`) | set code | `:` | Printings in that set |
| `cn:` (`number:`) | collector number | `:` and ranges (`cn>50`) | Collector number |
| `b:` (`block:`) | code of any set in the block (`b:wwk`) | `:` | Printings in that block |
| `g:` (`group:`) | set code | `:` | The set, its parent, siblings and children: `g:ecc` gives `ecl`, `tecl`, `aecl`, `tecc` and `ecc` |
| `in:` | set code, set type, game, language, rarity | `:`; `-in:` | Cards that ever had a printing there ("passed through") |
| `st:` | `core expansion draftinnovation masters funny commander duel_deck from_the_vault spellbook premium_deck alchemy archenemy masterpiece memorabilia planechase promo starter token treasure_chest vanguard` | `:` | Set type of the printing. Scryfall's set-type list also has `eternal`, `arsenal`, `box` and `minigame` [sets] |

Where a printing was sold (`is:booster`, `is:prerelease`, …) is in §4.

### 1.7 Cubes, formats and Commander ([cubes][syn-cubes], [legality][syn-legal])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `cube:` | `arena grixis legacy chuck twisted april protour uncommon modern amaz tinkerer livethedream chromatic vintage apcube` | `:` | Cards on that cube list |
| `f:` (`format:`) | `standard future historic timeless gladiator pioneer modern legacy pauper vintage penny commander oathbreaker standardbrawl brawl competitivebrawl alchemy paupercommander duel oldschool premodern predh tlr`; 2017 shortcuts such as `f:edh`, `f:c`, `f:dc`, `f:pd`, `f:s`, `f:m`, `f:l`, `f:v`, `f:1`, `f:t2` [b-formats] | `:` | Legal in the format |
| `banned:`, `restricted:` | a format | `:` | Banned or restricted there |
| `edhrec` (`edhrecrank`) | a rank | all comparisons | EDHREC rank: 1 is most popular; basic lands are not ranked |

Commander roles (`is:commander`, `is:brawler`, …), `is:gamechanger` and `is:reserved` are in §4.

### 1.8 Prices ([guide][syn-prices])

| Search word | Values | Operators | Matches |
|---|---|---|---|
| `usd`, `eur`, `tix` | a decimal number | all comparisons | Printings within a price range. Search uses "the lowest price we know about for a card in that currency"; for USD that is TCGplayer's market price [faq-prices]. Measured: price words filter printings (q21, q22), and a foil-only printing with no nonfoil price matched `usd>0` (q36). Search doesn't use the lowest price: it uses the nonfoil price, else the foil, else the etched (§2, "Prices") |
| `cheapest:` | `usd eur tix` | `:` | The cheapest printing of each card |

### 1.9 Artist, flavour text and watermark ([guide][syn-flavor])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `a:` (`artist:`) | words, quotes | `:` | Illustrator. No regex (measured, q18) |
| `artists` | a number | comparisons (`artists>1`) | Cards with several artists |
| `ft:` (`flavor:`) | words, quotes, a regex | `:` | Flavour text |
| `wm:` (`watermark:`) | a watermark name (`orzhov`) | `:` | Watermark; `has:watermark` matches any |
| `new:art`, `new:artist`, `new:flavor` | — | — | Printings with new art, by a new artist, or with new flavour text |
| `illustrations` | a number | comparisons (`illustrations>1`) | Number of different illustrations |

### 1.10 Border, frame, stamp and finish ([guide][syn-frame])

| Search word | Values | Operators | Matches |
|---|---|---|---|
| `border:` | `black white silver borderless` (the data also has `gold` and `yellow`) | `:` | Border colour |
| `frame:` | `1993 1997 2003 2015 future` and frame effects (`legendary colorshifted tombstone enchantment` …; the full list is in [frames]) | `:` | Frame edition or frame effect |
| `new:frame` | — | — | First printing in that frame |
| `stamp:` | `oval acorn triangle arena` (the card docs add `circle` and `heart` [cards]) | `:` | Security stamp |

`is:full`, `is:foil`, `is:nonfoil`, `is:etched`, `is:glossy`, `is:hires`, `is:universesbeyond`, `is:default`, `is:atypical`, `is:new` and `is:old` are in §4.

### 1.11 Games, dates, reprints and languages ([games][syn-promos], [year][syn-year], [reprints][syn-reprints], [languages][syn-lang])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `game:` | `paper mtgo arena` | `:` | The printing exists in that game |
| `in:` + game | `in:paper` | `:`; `-in:mtgo` | The card exists in that game in any printing |
| `year` | a year | all comparisons | Release year |
| `date` | `yyyy-mm-dd`, a set code (that set's release date), `now`, `today` | all comparisons | Release date |
| `prints`, `sets`, `paperprints`, `papersets` | a number | comparisons | Number of printings, or of distinct sets, optionally paper only |
| `lang:` (`language:`) | a code or name (`lang:japanese`); `any` | `:` | Printings in that language. The form lists 21 languages, Phyrexian, Quenya, Dwarvish and Klingon among them [adv] |
| `new:language` | — | — | First printing in each language |
| `in:` + language | `in:ru` | — | Ever printed in that language |

`is:reprint`, `not:reprint`, `is:unique`, `is:digital`, `is:promo` and the like are in §4.

### 1.12 Tags ([guide][syn-tagger])

| Search word (aliases) | Values | Operators | Matches |
|---|---|---|---|
| `art:` (`atag:`, `arttag:`) | an art tag | `:` | Something in the illustration (`art:squirrel`) |
| `function:` (`otag:`, `oracletag:`) | a function tag | `:` | What the card does (`function:removal`) |

§5 covers tags in full.

### 1.13 Display, sort and uniqueness ([guide][syn-display])

| Search word (aliases) | Values | Matches |
|---|---|---|
| `unique:` | `cards` (default), `prints` (formerly `++`), `art` (also `@@`) | How duplicate printings fold into one result |
| `display:` | `grid checklist full text` | Website layout only |
| `order:` (`sort:` in the guide's example `sort:edhrec`) | `artist cmc power toughness set name usd tix eur rarity color released spoiled edhrec penny review imageupdated` | Sort. The API's `order` parameter lists the same values except `spoiled` and `imageupdated` [search], yet takes `imageupdated`; the search text doesn't (§2 "order:imageupdated", Nov 2, 2026) |
| `direction:` | `asc desc` | Sort direction. `dir` is the API parameter (`auto` by default) [search]; `dir:` is an alias of the search word (measured Nov 2, 2026, §2, "order: and direction:") |
| `prefer:` | `oldest newest usd-low usd-high` (and `eur`, `tix` versions) `promo default atypical universesbeyond`/`ub` `notuniversesbeyond`/`notub`; the blog adds `nondefault` and aliases [b-default]; the form's values are `best` (its default), `usdlow`, `usdhigh` and so on [adv] | Which printing stands for each card. Only one `prefer:` per search, and it can't be the only term [b-default] |
| `include:extras` | — | Shows every card, extras included. The only search word that can't be negated [syn-neg] |

### 1.14 Used by Scryfall but not on the guide

- `oracleid:` with an oracle ID, in a 2025 blog link [b-omen].
- `cmc:3` [b-2018] and `colors=4` [b-colors] as aliases of `mv` and `c`.
- `is:` words from blog posts and FAQs: `nondefault`, `oddframe`, `playtest`, `surgefoil`, `galaxyfoil`, `fracturefoil`, `stamped`, `showcase`, `extendedart`, `fullart`, `futureshifted`, `timeshifted` [b-default]; `multiverseid` (also as `has:`) [b-dft]; `extra` [b-review]; `conjureonly`, `memorabilia` [faq-index].

### 1.15 The advanced search form

The form at [/advanced][adv] has: card name; rules text (with a card-symbol picker; "Word order doesn't matter"); type line (each type toggles between IS and NOT, plus "Allow partial type matches"); colours with "Exactly", "Including" (all the chosen colours, with or without others) or "At most" (some or all of them, plus colourless); commander colours ("only cards that fit in your deck"); mana cost ("this exact mana cost"); stats (mana value, power, toughness or loyalty with any of the six comparisons; "Cards without stats will not be returned"); games; formats as legal, restricted or banned; sets and "block or group" (43 entries); rarity (common, uncommon, rare, mythic); 110 "criteria" (the `is:` words in §4, plus "Allow partial criteria matches"); prices in USD, EUR or TIX with `<`, `>`, `<=` or `>=`; artist; flavour text; "Lore Finder" ("search each part of the card for that word"); language; and display, order and prefer menus with "Show all card prints" and "Include extra cards (tokens, planes, schemes, etc)". The form posts to Scryfall's server; the exact syntax each field writes was not checked.

## 2. The grammar

**Combining terms.**

- Terms separated by spaces must all match; `or`/`OR` between terms gives alternatives; parentheses group terms [syn-or], [syn-nest].
- Measured: "and" binds tighter than "or". `t:goblin or t:elf c:r` returned 600 cards, the same as `t:goblin or (t:elf c:r)` (600) and not `(t:goblin or t:elf) c:r` (534) (q09–q11).
- A `-` in front negates any search word except `include:`; `not:x` is `-is:x` and `-not:x` is `is:x`; bare name words can be negated too (`-fire`) [syn-neg].
- Unknown search words are dropped with a warning and the rest runs. Measured: `t:pest foo:bar` gave the 8 Pests plus the warning "Invalid expression “foo:bar” was ignored. Unknown keyword “foo”." (q17). When every term is dropped the API answers HTTP 400, "All of your terms were ignored" (q18). A search that matches nothing answers HTTP 404 with no warnings, so a dropped term can't be seen then (q14, q41). An unknown word with a comparison other than `:` and `=` isn't dropped: the search matches nothing, with no warning. Measured Nov 2, 2026 (`game:paper`): `t:battle def>=5`, `def>5`, `def<5`, `def<=5`, `def!=5`, `foo>=5` and `invasion>=5` each give 0, while `t:battle def=3` and `foo:5` give the 36 battles with "Unknown keyword" (#151). **What we do:** every unknown word is ignored with a warning, whatever its comparison, as a comparison Scryfall silently answers with nothing is (`docs/agents/search-words.md`, step 2).
- The query may be up to 1,000 Unicode characters; results come 175 to a page [search].
- `kw:` with a keyword Scryfall doesn't know is dropped the same way: `!"Llanowar Elves" kw:fly` returned the card with the warning "Invalid expression “kw:"fly"” was ignored. Unknown keyword “fly”" (Oct 30, 2026). Measured that day, Scryfall knows every keyword some card of its own lists, digital-only cards' included: keyword abilities (`kw:flying`), keyword actions (`kw:scry`), ability words (`kw:landfall`), named abilities that aren't rules keywords (`kw:jump`, `kw:rulebreaker`) and keywords only Arena cards list (`kw:specialize`, `kw:heist`, `kw:"wild shape"`) all filter. Its catalogs (`/catalog/keyword-abilities`, `/catalog/keyword-actions`, `/catalog/ability-words`: 224, 80 and 73 entries) don't explain the list: the 19 keyword actions no card lists (`cast`, `tap`, `sacrifice`, `exile`, `vote`, `planeswalk`, `abandon`, `set in motion`, …) are unknown, while 5 catalog entries no card lists are known (`poisonous`, `absorb`, `friends forever`, `follow the 3rd rule`, `harness`). A part of a keyword is unknown (`kw:fly`, `kw:perpetually`). Scryfall's Oracle Cards file of that day lists 928 distinct keywords; 21 of them are on no printing in our local database: 17 only on Arena cards (`draft from a spellbook`, `specialize`, `heist`, `double team`, `intensity`, `incorporate`, `actualize`, `covercast` and 9 one-card named abilities) and 4 on two paper cards released after our copy was loaded. **What we do (Oct 30, 2026; #64):** the Scryfall import keeps the keywords of every printing it reads, digital-only ones included, in `card_keyword`, rebuilt on each run that reads the card file; search never asks Scryfall (decision 58). A `kw:` keyword found there, folded as `kw:` folds (`first strike` and `firststrike` alike), is searched, so `kw:specialize` finds no paper card; any other, a part of a keyword included (`kw:fly`), is ignored with the warning `unknown keyword "fly"` and the rest of the search runs. Known difference: the 5 catalog-only keywords above (`poisonous`, `absorb`, `friends forever`, `follow the 3rd rule`, `harness`) are unknown here, as we don't load the catalogs.

**Names and quotes.**

- Bare words search card names [syn-neg]. Measured: they match inside names, not only whole words. `bolt` returned 41 cards, Boltwing Marauder, Firebolt and Thunderbolt among them (q06). Hyphens and accents are ignored: `limdul` and `lim-dul` each returned the 8 "Lim-Dûl" cards (q07, q08).
- Quotes `" "` hold text with spaces or punctuation [syn-oracle], [syn-flavor]. Measured: a run of spaces in a `t:`, `o:` or `ft:` phrase counts as one. `t:"legendary  creature"` (two spaces) returned 3,617 cards, the same as `t:"legendary creature"` (Oct 30, 2026).
- `!` before a word or quoted phrase finds that exact name, still case-insensitive [syn-exact]. It matches a face's name too. Measured: `!"Lightning Bolt"` returned 2 cards, Lightning Bolt and *Emeritus of Conflict // Lightning Bolt*, a Secrets of Strixhaven card (2026) whose "prepared spell" half is called Lightning Bolt (q19).
- Case: exact names and regexes are case-insensitive [syn-exact], [rx-flavor]. The guide says nothing about other words.

**Regular expressions** ([guide][syn-regex], [regex page][rx]).

- `/…/` works with `t:`/`type:`, `o:`/`oracle:`, `ft:`/`flavor:` and `name:`. Measured: other words reject it, e.g. `a:/^john avon$/` gave "Unknown regular expression keyword “a”" (q18). `fo:` is not listed, but takes patterns too: `fo:/modular/` returned 25 cards (Oct 30, 2026). `is:`, `not:` and `has:` reject one too: `t:pest is:/spell/` gives the 8 Pests and "Unknown regular expression keyword “is”" (“not” and “has” for `not:/spell/` and `has:/watermark/`; Oct 30, 2026). **What we do (#40 review):** every word but these five ignores a pattern with the warning `<word>: takes no pattern`, built or not (`is:`, `not:` and `has:` all say `is:`).
- Flavour, as documented [rx-flavor]: "most POSIX regular expression constructs"; case-insensitive; "newline-sensitive" (`.` doesn't match a newline, and `^`/`$` match the start and end of each paragraph of Oracle text); whitespace counts ("tight mode"); `/` must be written `\/`; Unicode-aware; no back-references; no flags (`/tap/gi` fails); match only, no captures; `\n` is the only newline in the data. Supported: `.`, `[…]`, `[^…]`, ranges, groups, alternation, escaped literals; `*`, `+`, `?`, `{M}`, `{M,}`, `{M,N}` and their non-greedy forms; `^`, `$`, `\b`; lookahead and lookbehind, positive and negative; `\n`, `\s`, `\d`, `\w`, `\uHHHH`.
- Scryfall's own shorthands [rx-ext]: `~` (the card's name, or "this spell"), `\sm` any mana symbol, `\sc` any coloured mana symbol, `\ss` any card symbol, `\smr` a repeated mana symbol (`{G}{G}`), `\smh` a hybrid symbol, `\smp` a Phyrexian symbol (measured: not `{P}`, which Scryfall's symbol list now calls Bloomburrow's paw print, though the regex page still names it Phyrexian; `o:/\smp/` returned 42 cards, none that hold only `{P}`; Oct 30, 2026), `\spt` an X/X, `\spp` a +X/+X, `\smm` a −X/−X.
- `ft:` patterns read only the front face, while plain `ft:` words read every face. Measured: `!"Voldaren Bloodcaster" ft:/doves/` and `!"Westvale Abbey" ft:/griselbrand/` returned nothing, though `ft:doves` and `ft:griselbrand` find those cards by their back faces' flavour text (Oct 30, 2026). Re-checked the same day across layouts: `!"Reckless Waif" ft:/alone/` (front) finds it and `ft:/purse/` (back) doesn't; the back-only flavour of a split card (`!"Cut // Ribbons" ft:/reign/`, Secret Lair) and a reversible card (`!"Tuvasa the Sunlit" ft:/fish/`) isn't read either, though `ft:reign` and `ft:fish` find them; an adventure card's flavour text, on its first face, is (`!"Obyra's Attendants" ft:/shrieked/`), and so is a one-faced card's (`!"Lightning Bolt" ft:/./`). `o:` patterns read every face (q38).
- Which engine: Scryfall says it is built with Ruby on Rails and PostgreSQL [faq-built]. "Newline-sensitive" and "tight" are PostgreSQL's names for these regex modes [pg-meta], [pg-rules]. PostgreSQL's own word-boundary escape `\y` works on Scryfall. Measured: `o:/\ytrample\y/` returned 1,679 cards, the same as `o:/\btrample\b/` (q34, q35), and `o:/\yample\y/` returned 0 (q40), although "ample" occurs inside the text of 1,755 cards (trample, example) and never as a word (measured, Oracle Cards). In PostgreSQL, `\b` means backspace [pg-esc], so if Scryfall does use PostgreSQL's engine it must rewrite `\b` before running the pattern. All this points to PostgreSQL's regex engine, but Scryfall doesn't say so.

**The `~` placeholder.**

- Documented: it stands for the card's name in rules text [syn-oracle]; in regexes it is "an automatic alias for the current card name or 'this spell' if the card mentions itself" [rx-ext].
- Measured: `o:"~ enters tapped"` returned 763 cards (q16). Of the first 175, 167 say "This land (creature, …) enters tapped", 4 use their full name (Barad-dûr, Bloodsprout Talisman, Captivating Crossroads, Diminished Returner) and 4 use the part of their name before the comma (Alirios, Arixmethes, Boseiju, Ebondeath). A short name without a comma is not matched: `!"Edgar Markov" o:"whenever ~ attacks"` returned 0, although the card says "Whenever Edgar attacks" (q39).
- Measured further (Oct 30, 2026), `~` matches, as whole words:
  - the card's full name, and each face's name;
  - the short name: the part of a name before the first ", ", " of " or " the " (Krydle of Baldur's Gate and Phage the Untouchable are found by their first names, as Alirios, Enraptured is);
  - never a name holding "." or "!" (Black Waltz No. 3, Kaboom!, Mr. Foxglove and M.O.D.O.K. aren't found by their names);
  - "this <word>" for these words only: creature, land, artifact, enchantment, battle, spell, card, permanent, token, aura, equipment, vehicle, saga, siege, class, case, mount, attraction, contraption, spacecraft, planet and dungeon. `fo:"this <word>" -fo:"~"` finds nothing for each of them, but finds cards for planeswalker, room, door, conspiracy, scheme, plane, phenomenon, commander, emblem, turn, ability, mana and effect.
- Because "this creature" is written `~` too, a pattern that needs both `~` and the words "this creature" can't match. Glint-Eye Nephilim says "Whenever this creature deals …" and later ": This creature gets +1/+1": `!"Glint-Eye Nephilim" o:/whenever ~ deals(.|\n)*: this creature gets/` finds nothing, and the same pattern with `: ~ gets` finds it.
- Why it matters: since February 2025 about 12,000 cards say "this creature" (or "this artifact", "this land", …) instead of their name, and hundreds of legends use short names [b-dft].

**Escaping.** Inside a regex, `/` is written `\/` [syn-regex]. The guide doesn't say how to put a `"` inside a quoted phrase.

**Sets, collector numbers, set types and oracle IDs** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints`, unless they say cards):

- `cn` with a plain number compares numbers. A collector number's number is every digit in it, joined: `s:unh cn=104` finds 104 and 104★, `s:atq cn=84` finds 84a to 84d, `s:prwk cn=06` finds A06, `s:pbro cn<10` finds 8p, 8s, 9p, 9s, T1 and T2, `s:pjsc cn=20251` finds 2025-1 (`cn=2025` and `cn=1` nothing), and `s:plst cn=10` finds the 28 numbers like CMR-10 (not M10-100). One with no digit counts as 0: `!"Viscera Seer" s:sld cn>=0` finds its VS printing. Ranges compare those numbers: `s:unh cn>=120 cn<=125` gives 11 (120 to 125, and 121★ to 125★), `s:unh cn>125 cn<127` gives 1 (126), `s:ust cn>200` gives 16, `s:unh cn!=104` gives 166 of the set's 168.
- Any other value, and any value in quotes, matches the whole collector number, ignoring capitals: `s:unh cn:"104★"` finds 104★ alone, `s:atq cn:"84a"` 84a alone, `s:pbro cn:"105S"` 105s, `s:prwk cn:a10` A10, `s:pbro cn:t1` T1; `s:atq cn:"84"` and `s:pbro cn:t` find nothing. With any other comparison it finds nothing, with no warning: `s:unh cn>="104"`, `s:unh cn!="104★"`, `s:unh cn>abc`.
- Scryfall's reader splits a plain value where digits meet letters, and reads the letters as a name word: `s:atq cn:84a` finds 84a to 84d (all named Urza's Power Plant, which holds an "a"), `s:atq cn:84b` nothing, `s:pbro cn:105s` both 105p and 105s (Hostile Negotiations), `s:unh cn:104★` nothing; the same happens to other words (`t:pest mv=2` finds 1 card, `t:pest mv=2e` 1, `t:pest mv=2q` none).
- Which words split (measured Oct 30, 2026, #75, each with a letter in the card's name and one not: `!"Signal Pest" pow=0e` finds it, `pow=0q` doesn't): `cn`, `mv` (`cmc`), `pow`, `tou`, `pt`, `loy`, `year`, `edhrec`, `usd`, `eur`, `tix`, `prints`, `sets`, `paperprints`, `papersets`, `illustrations` and `artists`. The split falls where the value's number ends, a sign or decimals included: `pow>-1e` finds Signal Pest and `pow>-1q` doesn't, `edhrec<1.5` finds Sol Ring, `mv=1.q` finds nothing. Whatever follows is read as more search text, as if a space stood there: `!"Signal Pest" pow=0-1` finds it, as `pow=0 -1` (a negated name word "1") would, while `!"Voltaic Key" s:pmei cn:2020-1` finds nothing (`cn:"2020-1"` finds it). Any character after the number splits: a letter, `★` (`pow=0★` nothing), `ü` (`pow=0ü` nothing), `_` (`pow=0_q` nothing) and `-`.
- Values that stay whole: `!"Shivan Dragon" s:10e`, `e:10e`, `b:10e`, `g:10e` and `date=10e` find it (no "e" in its name), as `!"Dark Confidant" s:2xm` does; `oracleid:4457ed35-7c10-48c8-9776-456485fdf070` finds Lightning Bolt; `!"Shivan Dragon" date=2007-07-13` finds it; `date=2011e` is ignored with "Invalid date or unknown set code “2011e”"; `!"Serra Angel" m:3ww` finds it and `m:3qq` is ignored with "Unknown mana symbols “QQ”"; `o:3rd` finds Rules of Acquisition; a plain name word stays whole (`100` finds Borrowing 100,000 Arrows, `borrowing 100a` nothing). A value that starts with a letter stays whole (`s:prwk cn:a10`), and so does a quoted one (`s:atq cn:"84a"` finds 84a alone).
- A number word's own minus sign stops the split: `s:atq -cn:84a` gives 99 of the set's 100 printings, leaving out 84a alone, while `s:atq -(cn:84a)` gives 96, leaving out 84a to 84d. **Not followed:** a negated number word is otherwise broken on Scryfall. `t:pest -pow=1` and `-pow:1` are ignored with "Unknown keyword “-pow”", `t:pest -mv=2` and `-mv:2` with "The value must be a number, or “even”/“odd”", and `t:pest -pow>0` and `-mv>=2` give all 8 Pests with no warning, though 2 have power 1; `s:atq -cn:84` gives all 100 printings, though `s:atq cn:84` finds 84a to 84d; `!"Sol Ring" -edhrec<2` finds Sol Ring (rank 1) with no warning, and `-year=1993` is ignored with "Unknown keyword “-year”" (so `!"Plains" -edhrec<1` finding Plains, under "Rarity and EDHREC rank", may show only that the term was dropped); and `t:pest -(pow=1)` finds nothing. We keep reading these as the negation of the unnegated word, as Scryfall's syntax guide says to (https://scryfall.com/docs/syntax, "Negating Conditions", fetched Oct 30, 2026): "All keywords except for include can be negated by prefixing them with a hyphen ( - ). This inverts the meaning of the keyword to reject cards that matched what you've searched for." So a negated number word means "not": `-pow=1` is "power isn't 1". Ronny decided to keep this (Oct 30, 2026).
- **What we do (#75):** the same split, for the same words: `cn:84a` reads as `cn:84 a` and finds 84a to 84d when their name holds an "a"; `cn:104★` finds nothing; `-cn:84a` and `-mv=2e` keep their value whole (`-mv=2e` is ignored with a warning, as on Scryfall). Every other word keeps its value whole, as before.
- `cn` takes a number with a minus sign or decimals, but not a plus sign: `s:unh cn>1.5 cn<4` gives 3 (2, 2★ and 3), `s:unh cn<1.5` 1 and `s:unh cn=5.0` 1 (5), `s:unh cn>-1` and `cn>.5` all 168, `s:unh cn>5.` 161, `s:unh cn=-1` nothing; `s:unh cn=+5`, `cn>+5` and `cn>=+5 cn<=+5` find nothing, and `t:pest or cn>+5` gives the 8 Pests with no warning, so `+5` is matched as a whole collector number. **What we do (#40 review):** the same.
- No number word takes a plus sign (measured Oct 30, 2026, #76). With `:` or `=` the term is ignored: `!"Signal Pest" pow=+0`, `pow:+0`, `tou=+1`, `pt=+1` and `year=+2010`, `!"Jace Beleren" loy=+3`, `loy:+3` and `loyalty=+3`, and `!"Sol Ring" edhrec=+1`, `usd=+1`, `eur:+1`, `tix=+1`, `prints=+1`, `sets=+1`, `paperprints=+1`, `papersets=+1`, `illustrations=+1` and `artists=+1` each find the card with "Unknown keyword “pow”" (naming its own word); `!"Sol Ring" mv=+1` and `cmc=+1` with "The value must be a number, or “even”/“odd”". With any other comparison it finds nothing, with no warning: `t:pest pow>=+0`, `tou>=+0`, `pt>=+0`, `mv>=+0`, `cmc>=+0` and `year>=+1990` give 0, as do `!"Signal Pest" pow<+1`, `pow!=+5` and `tou>+0`, `!"Jace Beleren" loy>=+3`, `loy<+5` and `loy!=+3`, and `!"Sol Ring" edhrec<+2`, `cmc<+5`, `usd>=+0`, `eur>=+0`, `tix>=+0`, `prints>=+1`, `sets>=+1`, `paperprints>=+1`, `papersets>=+1`, `illustrations>=+1` and `artists>=+1`; `t:pest or pow>=+0` gives the 8 Pests with no warning. A value with a plus sign isn't split as #75's rule splits others: `!"Signal Pest" pow=+0e` is ignored as "Invalid expression “pow=+0e”", whole, and `pow>=+0e` and `pow>=+0q` find nothing. **What we do (#76):** the same for every built number word, `mv`, `pow`, `tou`, `pt`, `loy`, `edhrec` and `year`, with our own warning (`pow: "+1" has a plus sign`); a minus sign before one means "not", as above (`-pow>+0` leaves every card in). The words module marks these words `comparesNumbers`, and the price and print-count words take the mark when they're built. `cn` stays as above: `cn=+5` finds nothing, with no warning.
- `cn:/1/` is ignored: "Unknown regular expression keyword “cn”".
- `s:` ignores capitals (`s=MH3` as `s:mh3`). A set code no printing has finds nothing, with no warning (`t:pest or s:zzz` gives the 8 Pests). `s!=stx` and `s>stx` find nothing (`t:pest s!=stx` gives 0, though 7 of the 8 Pests aren't in stx), with no warning. **What we do (#70):** `s`, `st` and `oracleid` with a comparison other than `:` and `=` are ignored with a warning, as `t>` is.
- `st:` takes each set type with or without its underscores: `t:pest or st:duel_deck` and `t:pest or st:dueldeck` both give 1,315 cards; so too `draft_innovation`, `from_the_vault`, `premium_deck` and `treasure_chest`. All 24 set types of Scryfall's set docs are known (`eternal`, `arsenal`, `box` and `minigame` too). An unknown one is ignored: `t:pest st:zzz` gives the 8 Pests and "Unknown set type “zzz”". `st:expansion` gives 25,017 cards (ours: 25,014) and `st:dueldeck` 1,307 (ours: 1,264). Leaving out our 26 duel-deck sets, Scryfall's `st:dueldeck` still gives 80 cards, Ancient Den among them, found by `s:td2`: a Magic Online duel deck, and we keep no digital-only printing (decision 31). `st!=expansion` finds nothing; `t:pest or st>expansion` gives 9 cards, which we don't follow.
- `oracleid:` ignores capitals (`oracleid:4457ED35-…` finds Lightning Bolt) and ignores a value that isn't a UUID: `t:pest oracleid:abc` gives the 8 Pests and "You must provide a valid v4 UUID." `oracleid>` and `oracleid!=` find nothing.

**Blocks and set groups** (measured Oct 30, 2026, with `npm run scryfall:search --extras --unique prints`):

- `b:` takes the code of any set in the block, whatever its capitals: `b:wwk`, `b:zen`, `b:pzen`, `b:proe`, `b:WWK` and `b=wwk` each give the Zendikar block's 701 printings (ours: 701). It takes a set's name too (`b:"rise of the eldrazi"` and `b:zendikar` give the same 701), but not the block's name (`b:"core set"` finds nothing) or part of a name (`b:zendi` nothing). A set in no block stands for itself and its parent, not its children: `b:ecl` gives ecl's 408 alone (`b:ecl s:pecl` nothing), `b:pecl` 488 (pecl and ecl), `b:psos` 448 (psos and sos), `b:tecc` 189 (tecc and ecc, not the rest of ecc's Commander block).
- `g:` gives the set, its parent, its siblings and its children: `g:ecc` gives 777 printings, from ecl (408), pecl (80), aecl (54), tecl (13), tecc (13), ecc (176) and 33 digital-only ones we don't keep (ours: 744). It leaves out a grandchild (`g:ecl` gives 764, `g:ecl s:tecc` nothing) and a grandparent (`g:tecc` gives 189, `g:tecc s:pecl` nothing). It takes a set's name too (`g:"lorwyn eclipsed commander"` gives 777; `g:zendikar` 285).
- A set code the set list doesn't have finds nothing, with no warning: `b:zzz` and `g:zzz` find nothing, `t:pest or g:zzz` and `t:pest or b:zzz` give the 25 Pest printings. `b>wwk` and `g!=ecc` find nothing, with no warning; `b:/wwk/` is ignored ("Unknown regular expression keyword “b”"). **What we do (#71):** `b` and `g` with a comparison other than `:` and `=` are ignored with a warning, as `s` is.
- `s:` takes a set's name too (`s:zendikar` gives 269 printings, zen's; `e:"rise of the eldrazi"` and `s="rise of the eldrazi"` 248, roe's; `set:"Tenth Edition"` 510), but not part of one (`s:zendi` nothing). **What we do (#40 review):** the same, by the set list's names, as `b:` and `g:` do (ours: `s:zendikar` 269).

**Dates** (all measured Oct 30, 2026, with `npm run scryfall:search`; Blex, Vexing Pest was released Apr 23, 2021, and has one later printing; Signal Pest was released Feb 4 and Feb 28, 2011):

- `year` takes every comparison: `t:pest year<=2021` gives 2 cards, `year=2021` 1 (Blex), `year!=2021` 7, `year>=2026` 5. A value that isn't a number finds nothing, with no warning: `t:pest or year>=abc` and `t:pest or year:21` give the 8 Pests.
- `date` takes `yyyy-mm-dd`, quoted or not (`t:pest date:"2021-04-23"` gives Blex), and also a year or a year and month, for that whole stretch of time: `date=2021` and `date=2021-04` find Blex; `date<2021` and `date<2021-04` don't, `date<=2021` and `date<=2021-04` do; `date>2021` and `date!=2021` give the 7 Pests printed only in other years.
- A day past the end of its month runs on into the next: of Signal Pest's printings, `date=2011-02-30` finds neither and `date<2011-02-30` both. A month past 12 isn't a date: `t:pest date>=2021-13` gives the 8 Pests and "Invalid date “2021-13”" (so too `2020-13-45`).
- A set code is that set's release date, whatever its capitals: `t:pest date=stx` gives Blex, `date>=STX` 8, `date<=stx` 2 (Blex, Signal Pest). A set with no cards of its own works too (`date>=pstx`). `date!=stx` gives 8, as Blex has a later printing.
- `now` and `today`, whatever their capitals, are today: `t:pest date>now` gives none, `date<=today` 8, and `t:pest or date=NOW` 9 (Leyline of Anticipation, released that day).
- Anything else is ignored with a warning: `t:pest date>=zzz` gives the 8 Pests and "Invalid date or unknown set code “zzz”"; so too `date:abc`, `date<1` and `date>=2021-4-23` (one-digit month).
- Neither takes a pattern: "Unknown regular expression keyword “date”" (and “year”).
- **What we do (#74):** all of the above. `now` and `today` are today by the database's clock; Scryfall doesn't say which time zone it uses. A day past 31 (`2021-01-32`), or day 0, is "not a date" here; Scryfall's handling of those wasn't measured. The unknown-value warning reads `date: "zzz" isn't a date or a set code`; a set code must be in our set list.

**Rarity and EDHREC rank** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints`):

- `r:` compares rarities in this order: common, uncommon, rare, special, mythic, bonus. `r>rare r<mythic` gives 358, the same as `r:special`; `r>mythic` gives 9, the same as `r:bonus` (Ancestral Recall, Black Lotus, the Moxen); `r>=mythic` gives 10,499 (10,490 mythic and 9 bonus); `r>special r<bonus` gives the 10,490 mythics.
- Each rarity also goes by its first letter: `r:s` as `r:special`, `r:b` as `r:bonus`, `r:m` and `r=m` as `r:mythic`, `r:c` and `r<=c` 30,156. `r:` and `r=` mean "is"; `r!=common` gives 78,551.
- An unknown rarity is ignored: `r:zzz t:pest` gives the Pests and "Unknown rarity “zzz.”". `r:/rare/` is ignored: "Unknown regular expression keyword “r”". Our database has no bonus printing (`r:bonus -is:digital` finds nothing; decision 31), and 392 special ones.
- `edhrec` (`edhrecrank`) takes every comparison: `edhrec<100` gives 94 cards, `edhrec:1` and `edhrec=1` Sol Ring, `edhrecrank<=2` Sol Ring and Command Tower, `edhrec>30000` 2,586 cards. It takes a decimal: `edhrec<1.5` gives Sol Ring. `edhrec:abc` is ignored with "Unknown keyword “edhrec”", and `edhrec:/1/` with "Unknown regular expression keyword “edhrec”".
- A card with no rank matches no comparison: `t:basic t:land edhrec>0` and `!"Plains" edhrec>=0` find nothing. `!"Plains" -edhrec<1` finds Plains, but that may show only that Scryfall dropped the negated term (see "Not followed" under "Sets, collector numbers, set types and oracle IDs"). **What we do (#72):** a card with no rank matches no comparison, and a minus sign finds it, as Scryfall's guide reads a minus sign ("not"); `edhrec:abc` is ignored with the warning `"abc" isn't a number`.

**Formats, bans and games** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are cards):

- `f:` (`format:`) takes the 23 formats of the card data's `legalities`, `tlr` included (`f:tlr` gives 18,765, `f:oldschool` 975 and `f:standard` 5,164). A card restricted in the format counts as legal: `!"Sol Ring" f:vintage` finds Sol Ring, restricted there. `f:` and `f=` ignore capitals (`t:pest F:MODERN` and `format:Modern` give the 7 Pests `f:modern` does).
- The 2017 shortcuts all still work, each giving exactly its format's count: `f:edh` and `f:c` commander (32,116), `f:dc` duel (31,948), `f:pd` penny (15,697), `f:s` and `f:t2` standard (5,164), `f:m` modern (22,718), `f:l` legacy (31,958), `f:v` and `f:1` vintage (32,028). Trying every single letter, `0` to `3`, every two-character value of letters and digits (`f:aa` to `f:99`) and about 100 longer guesses found these others, each again its format's exact count: standard `type2`, `2`; future `f`, `fut`; historic `h`; timeless `t`, `tl`, `time`, `timel`; gladiator `gl`, `glad`; pioneer `pi`, `pio`, `pion`, `e`, `ex`; legacy `t1.5`, `type1.5`, `1.5`; pauper `p`, `pau`; vintage `t1`, `type1`, `ch`; oathbreaker `ob`, `ok`, `oath`; standardbrawl `sb`; brawl `b`, `br`, `hb`, `historicbrawl`; competitivebrawl `cb`, `cbr`, `cbrawl`; alchemy `a`, `al`; paupercommander `pdh`, `pedh`; duel `d`, `duelc`, `duelcommander`; oldschool `os`, `9394`, `oldschool9394`; premodern `pre`, `pm`; predh `prdh`. They aren't prefixes: `f:mod`, `f:leg`, `f:vin`, `f:std`, `f:gla`, `f:prem`, `f:old` and `f:tim` are unknown, as are `f:extended`, `f:pauperedh`, `f:pennydreadful` and `f:block`.
- An unknown format is ignored: `t:pest f:zzz` gives the 8 Pests and "Unknown game format “zzz”". `f!=modern` and `f>modern` find nothing, with no warning; `f:/modern/` is ignored ("Unknown regular expression keyword “f”").
- `banned:` and `restricted:` take the same formats and shortcuts: `restricted:vintage` gives 52 (ours: 52), `restricted:v` and `restricted:1` the same 52, `banned:vintage` 101, `banned:commander` and `banned:edh` 83 (ours: 76, as the 7 others, Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils, carry content warnings, which search always leaves out: decision 49), `banned:t2` 13, `restricted:tlr` 12. An unknown one is ignored: "Unknown constructed format “zzz”". `banned=modern` and `banned!=modern` find nothing.
- `game:` takes `paper` (33,337), `arena` (16,371) and `mtgo` (31,338), whatever its capitals (`game:ARENA`, `game=arena`). `astral` and `sega` are known too and find nothing: `t:pest or game:astral` gives the 8 Pests with no warning. `t:pest game:zzz` warns "Unknown game `zzz`"; `game!=arena` finds nothing; `game:/arena/` is ignored.
- **What we do (#73):** the same, but `f`, `banned`, `restricted` and `game` with a comparison other than `:` and `=` are ignored with a warning, as `s` is. `game:arena` finds the paper printings also on Arena (decision 31).

**Artists** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints`):

- `a:` (`artist:`) matches inside the printing's artist, ignoring capitals, accents, spaces and punctuation, as plain name words do: `a:avon`, `a:"john avon"`, `a:johnavon`, `a:AVON` and `a="john avon"` each give 1,455, `a:avo` 2,687 (John Avon, Matt Cavotta, Ricardo Cavolo and others), `a:"n a"` 12,050; `a:"avon john"` nothing. `a:baga` and `a:"volkan baǵa"` give 691, `a:gromilovic` finds Davor Gromilović, `a:grantwest`, `a:"grant west"`, `a:"grant-west"` and `a:"age 52"` all give Lars Grant-West's 463.
- A printing whose artist is two people is found by either, and by text running from one name into the next: `a:"john avon & david martin"` and `a:"avon & david"` give the 2 Illusion // Reality printings by both; `a:"hari & deepti"`, `a:"hari deepti"` and `a:harideepti` give the 10 by Hari & Deepti (one artist, with one artist ID). A two-faced printing whose faces have different artists names both in its artist ("Clint Lockwood & Eddie Mendoza", Ojer Kaslem, Deepest Growth // Temple of Cultivation, lci 318): `!"Ojer Kaslem, Deepest Growth" a:mendoza` and `a:lockwood` find it.
- Negation rejects a printing with the artist on any face or among its artists: `!"Ojer Kaslem, Deepest Growth" -a:mendoza` gives 2 of its 4 printings, leaving out the two by Lockwood & Mendoza; `!Anger s:sld cn:2375 -a:okumura` (Yuko Shimizu & Scott Okumura) finds nothing, `!Anger s:sld -a:okumura` 3 of 4; `a:"john avon & david martin" -a:avon` nothing; `s:unh -a:"john avon"` 159 of the set's 168 (`s:unh a:"john avon"` 9).
- `a:` and `a=` mean "contains"; `t:pest or a>avon` and `t:pest or a!=avon` give the 16 Pest printings, with no warning. `t:pest a:/avon/` gives them too, with "Invalid expression “a:/avon/” was ignored. Unknown regular expression keyword “a”."
- A value with no letter or digit matches every printing: `t:pest a:"&"` and `t:pest a:"."` give 25, the 16 Pest printings and 9 Pest tokens, though `t:pest` leaves tokens out.
- Scryfall also matches the other names it keeps for the artist, which no printing of ours holds: `a:"feed me"` gives all 217 printings by Edward P. Beard, Jr., though only one prints "Edward P. “Feed Me” Beard, Jr."; `!"Abattoir Ghoul" a:gavo` and `a:"baga volkan"` find Volkan Baǵa's printings, though no printing names him "Baǵa Volkan".
- `artists` is the number of the printing's artists, its `artist_ids`, as Scryfall's card data lists them: different artists on two faces count 2 (`!"Ojer Kaslem, Deepest Growth" artists=2` and `artists>1` find lci 318), one artist on both faces 1 (`!"Delver of Secrets" artists=1` gives 6 of 8 printings; the other 2, Nana Qi & GodMachine and Florey & Scott Okumura, have `artists>1`), two people on one face 2 (`!Anger a:okumura artists=2` finds it), and Hari & Deepti 1 (`a:"hari & deepti" artists=1` gives the 10, `artists=2` nothing). It takes every comparison: `artists>=2`, `artists:2` and `artists=2` give 1,123, `artists!=1` 1,139, `artists<1` and `artists=0` 16 (printings with no artist, Dungeon of the Mad Mage among them), `artists>2` nothing. It takes decimals: `t:pest artists<1.5` gives the 16 Pests, `artists>=1.5` none. `t:pest artists:abc` is ignored with "Unknown keyword “artists”".
- **What we do (#78):** all of the above, by the printing's artist folded as a name is (a lookup column) and the length of its `artist_ids`, except: an artist is matched by the names our printings hold, not the other names Scryfall keeps (we load no artist list), so `a:"feed me"` finds the one printing that says it (Ronny, Oct 30: this difference stays); a value with no letter or digit matches every printing but leaves extras out, as any search does (decision 59); and `a` with a comparison other than `:` and `=` is ignored with a warning, as `s` is. `artists:abc` is ignored with the warning `"abc" isn't a number`.

**Watermarks, borders and security stamps** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints`):

- `wm:` (`watermark:`) takes a whole watermark name, whatever its capitals: `wm:orzhov`, `wm:ORZHOV`, `watermark:orzhov`, `wm="orzhov"` and `wm=orzhov` each give 186 (182 with `-is:digital`). Part of a name finds nothing: `wm:orz`, `wm:orzh`. Nor is the name folded: `wm:"d&d"` gives the 2 printings marked `d&d` (Dragon and Sword of Dungeons & Dragons, h17), `wm:dd` and `wm:dnd` nothing; `wm:leagueofdastardlydoom` gives 52, `wm:"league of dastardly doom"` nothing. `wm:mtg` gives 14, not the `mtg10` and `mtg15` printings; `wm:junior` 7, not `juniorapac` or `junioreurope`.
- A watermark on either face counts: Crime // Punishment (dis 150) has none on the card and `orzhov` and `golgari` on its two faces; `!"Crime // Punishment" wm:golgari` and `wm:orzhov` each find it, and `-wm:golgari` and `-wm:orzhov` give its other 2 printings.
- An unknown watermark finds nothing, with no warning: `t:pest wm:nothing`. `t:pest or wm!=orzhov` and `t:pest or wm>orzhov` give the 16 Pest printings alone, with no warning; `t:pest wm:/orz/` gives them with "Unknown regular expression keyword “wm”".
- `border:` takes `black` (96,516), `white` (5,133), `silver` (665), `borderless` (6,482; 9,333 with `--extras`) and `yellow` (90), whatever its capitals (`border:BLACK`, `border=black`, `border:"black"`). `border:gold` gives nothing, and 1,373 with `--extras`: every gold-bordered printing is an extra (World Championship decks and their ads). An unknown border finds nothing, with no warning (`t:pest border:pink`), and so does part of one (`border:bl`, `border:b`). `t:pest -border:black` gives 2 printings. `border!=black` and `border>black` find nothing, with no warning; `border:/black/` is ignored with "Unknown regular expression keyword “border”".
- `stamp:` takes `oval` (36,046; 33,453 with `-is:digital`), `triangle` (6,446), `acorn` (296), `circle` (44), `heart` (8) and `arena` (560, all digital: `stamp:arena -is:digital` finds nothing), whatever its capitals (`stamp:OVAL`, `stamp=oval`). An unknown stamp is ignored: `t:pest stamp:star` and `t:pest -stamp:star` give the Pests and "Unknown security stamp “star”"; so are part of one (`stamp:ov`) and `stamp:none`. `t:pest -stamp:oval` gives 8, the printings with another stamp or none. `stamp!=oval` and `stamp>oval` find nothing, with no warning; `stamp:/oval/` is ignored with "Unknown regular expression keyword “stamp”".
- **What we do (#79):** all of the above, by lookup columns for the printing's watermarks (the card's and each face's), border colour and security stamp; except that `wm`, `border` and `stamp` with a comparison other than `:` and `=` are ignored with a warning, as `s` is. `stamp:arena` finds nothing, as we keep no digital-only printings (decision 31). Until extras are left out by default (decision 59), `border:gold` finds the gold-bordered extras.

**Frames** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`):

- `frame:` takes the five frame editions in the card data: `2015` (76,586), `2003` (17,243), `1997` (10,981), `1993` (5,634) and `future` (249), within a few printings of the `frame` counts in our card database. Whatever its capitals: `frame:LEGENDARY`, `frame=legendary` and `frame:legendary` give the same printings, and `frame:"2015"` what `frame:2015` does.
- It takes 24 of the 25 frame effects in our card data, each giving within a few printings of our count (`legendary` 11,754, `inverted` 8,110, `extendedart` 4,240, `showcase` 3,196, `enchantment` 1,708, `etched` 849, `sunmoondfc` 381, `devoid` 202, `tombstone` 192, `snow` 123, `lesson` 98, `colorshifted` 62, `compasslanddfc` 54, `companion` 54, `fandfc` 50, `miracle` 49, `mooneldrazidfc` 35, `spree` 33, `convertdfc` 29, `originpwdfc` 29, `draft` 29, `shatteredglass` 14, `upsidedowndfc` 1, `waxingandwaningmoondfc` 1). Not `fullart` (125 printings in our data): `frame:fullart` is ignored with "Unknown frame “fullart”". Two words together need both: `frame:showcase frame:legendary` gives 1,372, `t:pest frame:2015 frame:legendary` 8.
- Other names it takes, each finding exactly what its meaning does (checked both ways with `-`, e.g. `frame:modern -frame:2003` and `frame:legend -frame:legendary` find nothing): `modern` for 2003, `classic` for 1997, `m15` for 2015, `old` and `retro` for 1993 or 1997 (16,615), `new` for 2003, 2015 or future (94,078), `legend` for legendary, `extended` for extendedart, `nyx` and `nyxtouched` for enchantment.
- Any other value is ignored: `t:pest frame:2020` and `t:pest -frame:2020` give the Pests and "Unknown frame “2020”"; so do part of a value (`frame:leg`, `frame:201`), and `frame:nothing`, `frame:nyxborn`, `frame:textless`, `frame:stamped`, `frame:borderless`, `frame:timeshifted`, `frame:futureshifted`, `frame:colourshifted`, `frame:alpha`, `frame:8th`, `frame:mirage`, `frame:vintage`, `frame:dfc` and others tried.
- `t:pest -frame:2015` gives 4 printings, `t:pest frame:2015` 12. `t:pest frame!=2015`, `frame>2003`, `frame<2003` and `frame>=2015` find nothing, with no warning; `frame:/leg/` is ignored with "Unknown regular expression keyword “frame”".
- Faces: no face in our card data carries `frame` or `frame_effects` (0 of the printings' `card_faces`), so a face's frame can't matter.
- **What we do (#80):** all of the above, by lookup columns for the printing's frame edition and its list of frame effects, with Scryfall's list of the values `frame:` takes; except that `frame` with a comparison other than `:` and `=` is ignored with a warning, as `s` is. A frame effect Scryfall adds later is ignored as unknown until it joins that list.

**Spells, permanents, historic, party and outlaw** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are cards, and "with extras and `game:paper`" means `--extras` and `game:paper`, which is what our database holds):

- Without extras, `is:spell` gives 32,697, `is:permanent` 26,572, `is:historic` 8,331, `is:party` 3,903 and `is:outlaw` 1,359. `-is:spell` and `not:spell` give the same 1,348, `has:spell` what `is:spell` does. `is:spell is:permanent` gives 25,302; `-is:spell -is:permanent` 78 (conspiracies, stickers, dungeons); `is:permanent -is:spell` 1,270 (lands).
- **`is:spell`** follows the faces a card is cast by. A spell type (artifact, battle, creature, enchantment, instant, planeswalker, sorcery) on such a face makes it a spell, unless that face is also a land: `!"Valakut Awakening" is:spell` finds the instant with a land back, and so do `!"Ishgard, the Holy See"` and `!"Value Town"`, lands whose Adventure is a sorcery; `!"Westvale Abbey"` (a land that transforms into a legendary creature) and `!"Dryad Arbor"` (a land creature) find nothing. Of the cards with a spell type, those that aren't spells are, every one, a card with a land in front, an Attraction or a Contraption (122, all checked against our database). Tokens aren't spells, though their types say creature: `is:spell is:token` (which takes the token layouts and every printing typed Token: Spirit Sorcerer Token, tmdd 8, a normal layout; Mechtitan, sld 1969, a reversible card) and `!Manifest is:spell` (a token typed just "Creature") find nothing, with extras, and so does `!Mechtitan is:spell`. A meld result is: `is:spell is:meldresult` gives 7.
- **`is:permanent`** is a permanent type (artifact, battle, creature, enchantment, land, planeswalker) on any face: `!"Valakut Awakening" is:permanent` and `!"Westvale Abbey" is:permanent` find them, `-is:permanent t:land` finds nothing, and so does `-is:permanent (t:creature or t:artifact or t:enchantment or t:planeswalker or t:battle or t:land)`. Tokens are permanents: `t:token -is:permanent` finds nothing, `!Manifest is:permanent` finds it.
- **`is:historic`** is exactly `t:artifact or t:legendary or t:saga`: `is:historic -t:artifact -t:legendary -t:saga` and `(t:artifact or t:legendary or t:saga) -is:historic` both find nothing. A face counts (Westvale Abbey's back is legendary).
- **`is:party`** is a creature that is a Cleric, Rogue, Warrior or Wizard, or a changeling: `is:party -t:cleric -t:rogue -t:warrior -t:wizard` gives the 55 creatures with `kw:changeling`, `is:party -t:creature` and `(t:cleric or t:rogue or t:warrior or t:wizard or kw:changeling) t:creature -is:party` nothing. Ten cards with those types that aren't creatures are left out (Kindred Rogue sorceries such as Notorious Throng, Rogue Equipment such as Cloak and Dagger), as are the 8 changeling instants and sorceries (Nameless Inversion).
- **`is:outlaw`** is an Assassin, Mercenary, Pirate, Rogue or Warlock, creature or not, or a changeling: `is:outlaw -t:assassin -t:mercenary -t:pirate -t:rogue -t:warlock -kw:changeling` and `(t:assassin or t:mercenary or t:pirate or t:rogue or t:warlock) -is:outlaw` find nothing; `!"Notorious Throng" is:outlaw` finds the Kindred sorcery, and `kw:changeling -is:outlaw` nothing.
- `is:/spell/` is ignored, as every `is:` pattern is (see "Regular expressions").
- **Ours beside Scryfall's** (with extras and `game:paper`; Scryfall first; Oct 31, 2026, after the Summon cards): `is:spell` 32,821 and 32,811, `not:spell` 5,490 and 5,493, `is:spell is:permanent` 25,406 and 25,399, `is:spell -is:permanent` 7,415 and 7,412, `is:permanent` 27,555 and 27,547 (before: 32,804, 5,500, 25,392, 7,412 and 27,540), `is:historic` 8,690 and 8,689, `is:party` 4,003 and 3,999, `is:outlaw` 1,365 and 1,361. All cards: `game:paper` 38,311, ours 38,304 (`is:spell or not:spell`). The gaps:
  - Search always leaves out the 7 cards with a content warning (decision 49: Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils; `game:paper year<1995` gives 989 there and 982 here). All 7 are spells and all but Cleanse permanents.
  - Scryfall counts 10 cards as spells, and 8 of them as permanents, whose type lines name no card type: old "Summon" cards (1996 World Champion "Summon Legend", Aswan Jaguar, Flanking Licid, Old Fogey, Shichifukujin Dragon, Throat Wolf, Xyru Specter), Atinlay Igpay ("Eaturecray — Igpay"), Byode, Inverse Sun ("Legendary Universewalker", a spell only) and Essence of Ajani ("Emblem", a spell only); Copy (a token typed just "Token") is a ninth permanent. With the 7 above, that was all 17 of `is:spell`, all 15 of `is:permanent`, and `not:spell` exactly (5,500 less these 10). The 7 Summon cards are now followed (below), which leaves 10 for `is:spell` (the 7 above, Atinlay Igpay, Byode and Essence of Ajani), 8 for `is:permanent` (6 of the 7 above, Atinlay Igpay and Copy) and 3 for `not:spell`.
  - **Summon cards** (measured Oct 31, 2026, with extras): `t:summon game:paper` gives the 7 (12 printings in our card file), and `t:summon is:spell` and `t:summon is:permanent` all of them, `t:summon -is:spell` nothing; `t:summon t:creature` finds nothing, and neither do `t:summon` with `is:vanilla`, `is:frenchvanilla`, `is:bear`, `is:historic` ("Summon Legend" isn't legendary), `is:party` or `is:outlaw`. None of the 7 is a Cleric, Rogue, Warrior or Wizard, a 2/2 for two, or without rules text, so whether `is:party`, `is:bear` or `is:vanilla` would take a Summon card can't be measured; only `is:spell` and `is:permanent` change.
  - `is:party` and `is:outlaw` each miss 4 cards that `t:` misses too: Burakos, Party Leader, Stonework Packbeast, Tajuru Paragon and Veteran Adventurer, whose rules text makes them "also a Cleric, Rogue, Warrior, and Wizard". Scryfall's `t:rogue` finds them (636, ours 632), so this is a `t:` difference, not one of these words'. Now followed (#102: see "Types a card's rules text gives it"; ours 4,003 and 1,365 that day, beside Scryfall's 4,007 and 1,367).
  - `is:historic`'s one card: Scryfall's 2017 legendaries count 199 cards under the same 198 names ours finds, so the gap is in how a card is counted, not in `is:historic`.
  - Our `t:land` found Lander Rizzi ("Legendary Artifact Creature — Lander Rogue"), which Scryfall's `t:land` doesn't: `is:spell t:land` gave 88 there and 89 here. Another `t:` difference, now followed (#101: see "`t:` and the types Scryfall knows"; ours 88).
- **What we do (#87):** all of the above, by the type line across faces (as `t:` reads it, whole words, whatever their capitals), the layout and the keywords. `is:spell` reads every face but a transforming card's back. A "Summon" type line counts as a creature's for `is:spell` and `is:permanent`, not for `t:creature` (Ronny, Oct 31, 2026: copy Scryfall). **Not followed:** the 4 other cards whose type lines name no card type (Atinlay Igpay, Byode, Essence of Ajani and Copy) aren't spells or permanents here, as nothing in their card data says what they are.

**`t:` and the types Scryfall knows** (all measured Oct 31, 2026, with `npm run scryfall:search`; counts are cards, first without extras, then "with extras and `game:paper`", meaning `--extras` and `game:paper`; ours from the full card database that day, with `include:unstocked`, and `include:extras` for the second; #101):

- A word that is one of the types in Scryfall's type catalogs (`/catalog/card-types`, `supertypes`, `artifact-types`, `battle-types`, `creature-types`, `enchantment-types`, `land-types`, `planeswalker-types` and `spell-types`: 560 types that day) matches only that whole type. `t:land` gives 1,262, `t:lan` 1,709, and `!Lander t:land` (the Lander token, "Token Artifact — Lander") finds nothing with extras while `t:lan` finds it. Likewise `t:mount` 32 and `t:mountain` 43 (`!"Alacrian Jaguar" t:mount` and `t:moun` find the Cat Mount); `t:plan` 9, `t:plane` 185 (no Planeswalker or Planet); `t:bat` 54, `t:battle` 36 (`!"Invasion of Zendikar" t:bat` nothing); `t:rat` 116, `t:monk` 152 and `t:monkey` 21, `t:hippo` 7, `t:town` 23; `t:human` 4,774 and `t:inhuman` 7 (`!"Medusa, Inhuman Queen" t:human` nothing, `t:huma` finds her).
- Any other word, or a phrase that isn't a type, matches inside the type line, as before: `t:legend` and `t:legendary` 4,595, `t:gob`, `t:oblin` and `t:goblin` 561, `t:ander` 20, `t:art` 4,287 and `t:artifact` 3,958, `t:tree` and `t:treefolk` 124, `t:moon` 31 (Moonfolk), `t:hell` 23 (Hellion), `t:cow` 6 (Coward and Cow, which isn't in the catalogs), `t:of` 65, `t:or` 6,370, `t:tan` 4,164, `t:time` and `t:lord` 29 as `t:"time lord"` (a type with a space) does, `t:assembly` and `t:worker` 12 as `t:"assembly-worker"`, `t:power` 2 (Power-Plant and Powerstone). `t:"legendary creature"`, `t:"legendary creat"` and `t:"dary creature"` give 3,619, `t:"legend creature"` nothing. `t:elf` gives 698; no card is typed Elfkin, and `t:elfkin` finds nothing.
- The type must stand between spaces, or the line's ends: `!"Urza's Power Plant" t:plant` finds nothing (`t:"power-plant"` does); `!"Pools of Becoming" t:bolas` (a plane typed "Bolas's Meditation Realm") and `!"Sanctum of Serra" t:serra` find nothing, `t:"bolas's"` finds it; `!"The Good Time Sleuth" t:human` ("Human?") finds nothing, `t:"human?"` finds it; so too `t:rat` with Rath and Bureaucrat, `t:town` with Townsfolk, `t:horse` and `t:head` with Horsehead, `t:monk` with Amonkhet. One exception: `t:urza` finds Urza's lands (`!"Urza's Mine" t:urza`) and the Urzan Automaton token (`!"Urzan Automaton" t:urza`, extras), 10 cards and 12 with extras, while `t:"urza's"` finds only the lands (8) and `t:urzan` only the token.
- Capitals don't matter (`t:LAND` 1,262), and a minus sign negates it (`-t:land` 32,783). A pattern is unchanged: `t:/land/` gives 1,262 and `t:/^land/` 1,060, and `t:/lander/` finds the Lander token and Lander Rizzi with extras.
- **Ours beside Scryfall's** (with extras and `game:paper`; Scryfall first; before #101 in brackets where it changed): `is:spell t:land` 88 and 88 (89), `t:land` 1,301 and 1,297, `t:lan` 1,946 and 1,940, `t:lander` 2 and 2, `t:mount` 31 and 31, `t:mountain` 44 and 44, `t:plan` 9 and 9, `t:plane` 185 and 185, `t:bat` 57 and 57, `t:battle` 39 and 39, `t:human` 4,853 and 4,851, `t:inhuman` 7 and 7, `t:plant` 105 and 105, `t:power` 4 and 4, `t:urza` 12 and 12, `t:bolas` 5 and 5, `t:legend` 4,803 and 4,798, `t:gob` 577 and 577, `t:goblin` 576 and 576, `t:"legendary creature"` 3,779 and 3,775, `t:elf` 702 and 702, `-t:land` 37,101 and 37,007. Without extras and before #101, ours gave `t:mount` 72, `t:plan` 447, `t:plane` 540 and `t:bat` 89; now 30, 9, 185 and 51 (Scryfall's 32, 9, 185 and 54 there count digital-only cards too). The gaps that remain are cards, not the rule: the content-warning cards (decision 49) and the type-line differences under "Spells, permanents, historic, party and outlaw".
- **What we do (#101):** the same, with Urza's two extra types; a word or phrase that is one of the catalogs' types, whatever its capitals and spaces, matches it whole between spaces, any other the way it did.
- **Where the types come from (#106, Nov 1, 2026):** each run of the Scryfall import fetches the nine type catalogs (the list on Scryfall's catalog docs that day) and stores them in `card_type`, in the same transaction as the rest of the run, even when the card file is unchanged; a catalog that comes back empty or malformed fails the run. Search reads them from there and still never asks Scryfall (decision 58), so a type a new set adds is known the night after Scryfall lists it. That day's catalogs held 561 types, Communicator having joined the artifact types since Oct 31.

**Types a card's rules text gives it** (#102; all measured Oct 31, 2026, with `npm run scryfall:search`; counts are cards, "with extras and `game:paper`" meaning `--extras` and `game:paper`; ours from the full card database that day, with `include:unstocked`, and `include:extras` for the second):

- Scryfall's `t:` also finds a type the card's own rules text gives it on a line that says "~ is also a …": `t:rogue -t:/rogue/`, `t:cleric -t:/cleric/`, `t:warrior -t:/warrior/` and `t:wizard -t:/wizard/` each give exactly Burakos, Party Leader, Stonework Packbeast, Tajuru Paragon and Veteran Adventurer, whose text is "~ is also a Cleric, Rogue, Warrior, and Wizard." In our database those four are the only cards with such a line; the other texts holding "is also a" are Icing Manipulator (its counters are "also a Food token"), Sim Han How Bio and Phila, Unsealed.
- It is a whole type only, and only the word: `!"Tajuru Paragon"` with `t:rog`, `t:"elf rogue"` or `t:/wizard/` finds nothing (a pattern reads the type line alone), with `-t:rogue` nothing, and with `t:cleric t:elf` finds it.
- A type the text gives only on a condition doesn't count: `!"Phila, Unsealed" t:rebel` finds nothing ("If the Mirrans won …, ~ is also a Rebel"), and `t:rebel -t:/rebel/` and `t:phyrexian -t:/phyrexian/` nothing. Nor does "every creature type": `t:rogue kw:changeling` finds nothing, and `t:goblin -t:/goblin/`, `t:sliver -t:/sliver/`, `t:shapeshifter -t:/shapeshifter/` nothing, though `o:"every creature type" -kw:changeling` gives 7 (Mistform Ultimus, Amorphous Axe, Maskwood Nexus, …). `t:human`, `t:creature` and `t:food` find nothing outside the type line either.
- `is:party` and `is:outlaw` follow `t:`: `is:party -t:/cleric|rogue|warrior|wizard/ -kw:changeling` and `is:outlaw -t:/assassin|mercenary|pirate|rogue|warlock/ -kw:changeling` each give the same four.
- Whether they, like `t:`, take a type only between spaces can't be measured: no card has one of their types inside a hyphenated or apostrophe word. With extras and `game:paper`, `t:/[a-z][-'](cleric|rogue|warrior|wizard|assassin|mercenary|pirate|warlock)|(cleric|rogue|warrior|wizard|assassin|mercenary|pirate|warlock)[-'][a-z]/` finds nothing, and `is:party -t:/(^|\s)(cleric|rogue|warrior|wizard)(\s|$)/ -kw:changeling` and `is:outlaw -t:/(^|\s)(assassin|mercenary|pirate|rogue|warlock)(\s|$)/ -kw:changeling` give only the four; our database has no such type line either. We read their types as `t:` does (review of #101–#103). Counts (Scryfall first, then ours with `include:unstocked`): with extras and `game:paper`, `is:party` 4,007 and 4,003, `is:outlaw` 1,367 and 1,365; without extras, `game:paper`, `is:party` 3,803 and 3,800, `is:outlaw` 1,307 and 1,305.
- **Ours beside Scryfall's** (with extras and `game:paper`; Scryfall first; before #102 in brackets): `t:rogue` 638 and 636 (632), `t:cleric` 690 and 690 (686), `t:warrior` 1,369 and 1,367 (1,363), `t:wizard` 1,287 and 1,287 (1,283), `is:party` 4,007 and 4,003 (3,999), `is:outlaw` 1,367 and 1,365 (1,361), `t:rogue -t:/rogue/` 4 and 4 (0), `t:rog` 723 and 721. Without extras, `game:paper`: `t:rogue` 612 and 610, `is:party` 3,803 and 3,800, `is:outlaw` 1,307 and 1,305. The gaps are cards Scryfall added after our import of Oct 30, 2026 (Gul Dukat, Colonial Prefect and Savvy Profiteer, Rogues; Dominion Assault Force and Klingon Warrior, Warriors; none of them in our database), not the rule.
- **What we do (#102):** the same. A word `t:` matches as a type Scryfall knows also matches a line of a face's rules text, with the card written ~, that starts "~ is also a" or "~ is also an" and names that type in its list (the type may end the line, with or without a full stop); `is:party` and `is:outlaw` read their types the same way. A word that isn't a known type, a phrase and a pattern read the type line only, as before. No lookup column: a plain `LIKE '%~ is also a%'` before the pattern keeps `t:rogue` at about 0.1 s on the full database.

**Bears, vanilla, hybrid and Phyrexian** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are cards, and "with extras and `game:paper`" means `--extras` and `game:paper`, which is what our database holds):

- Without extras, `is:bear` and `has:bear` give 1,072, `-is:bear` and `not:bear` the same 32,973; `is:vanilla` 364, `is:hybrid`, `is:splitmana` and `has:hybrid` 624, `not:hybrid` 33,421; `is:phyrexian` and `is:phyrexia` 73, `not:phyrexian` 33,972.
- **`is:bear`** ("2/2/2") is power 2, toughness 2 and mana value 2 on the front face, creature or not: `is:bear -(pow=2 tou=2 mv=2)` finds nothing, and `is:bear -t:creature` gives 5 Vehicles and Spacecraft (High-Speed Hoverbike, Wurmwall Sweeper). `t:creature pow=2 tou=2 mv=2 -is:bear` gives 14 two-faced cards whose 2 and 2 are on different faces (Hinterland Logger // Timber Shredder, 2/1 then 4/2) or only on the back (Era of Enlightenment // Hand of Enlightenment, a Saga whose back is a 2/2; Jushi Apprentice, a flip card 1/2 then 2/3). A modal two-faced card's front counts (Plargg, Dean of Chaos // Augusta, Dean of Order, among the 17 of `is:bear is:dfc`). No card in our database is a 2/2 for two on its back alone with a cost of its own, so "front face" and "a face with its own cost" can't be told apart. `is:bear is:token` finds nothing (a token's mana value is 0).
- **`is:vanilla`** is a creature, not a land, whose front face has no rules text but reminder text: `is:vanilla -t:creature` and `is:vanilla t:land` find nothing; `!"Icehide Golem" is:vanilla` finds it (its text is only reminder text: `t:creature -o:/./ fo:/./` gives Dryad Arbor, Icehide Golem and Infinity Elemental, and `is:vanilla fo:/./` 14, the last two among them), but `!"Dryad Arbor" is:vanilla` nothing. A back with text doesn't matter: `is:vanilla o:/./` gives the 12 Adventure creatures with no text of their own (Beluna's Gatekeeper // Entry Denied), and `is:vanilla is:dfc` 18 two-faced tokens, among them Saproling // Elf Knight (its back has vigilance), Copy // Horror (flying) and City's Blessing // Elemental, whose front isn't a creature. A front with text does: none of the 18 is a card whose back alone is a vanilla creature (Chosen of Markov // Markov's Servant, Incubator // Phyrexian, Wurm // Saproling).
- **`is:hybrid`** (`splitmana`) is a hybrid symbol in the front face's mana cost: two colours, or a colour with {2} (`m:{2/w} -is:hybrid` finds nothing), Phyrexian hybrid {G/U/P} too (`is:hybrid is:phyrexian` gives 4: Ajani, Sleeper Agent; Lukka, Bound to Ruin; Nahiri, the Unforgiving; Tamiyo, Compleated Sage). `is:hybrid is:split` gives 25 and `is:hybrid is:dfc` 11 (Bloodsoaked Insight // Sanguine Morass, a modal card). Rules text doesn't count: `o:/\smh/ -is:hybrid` gives 110 (Agrus Kos, Eternal Soldier). Nor does a prepare card's second face: `!"Hallway Heckler" is:hybrid` finds nothing, though `!"Hallway Heckler" m:{b/r}` finds Hallway Heckler // Vicious Verse ({2}{R} // {B/R}); the 10 of `is:hybrid is:prepare` have hybrid in front, and the 7 prepare cards with hybrid only in their second face are all left out. They are the only cards in our database with hybrid in a later face alone.
- **`is:phyrexian`** (`phyrexia`) is a Phyrexian symbol (one ending in /P) in the mana cost or in any rules text: 42 of the 73 have `o:/\smp/` (Aetherblade Agent // Gitaxian Mindstinger, whose only one is in an ability) and 31 don't (Dismember); `o:/\smp/ -is:phyrexian`, `fo:/\smp/ -is:phyrexian` and `m:{w/p} -is:phyrexian` find nothing. Bloomburrow's paw print {P} isn't one: `!"Season of Gathering" is:phyrexian` finds nothing. No card in our database has a Phyrexian symbol in a later face's cost or text alone.
- **Ours beside Scryfall's** (with extras and `game:paper`; Scryfall first): `is:bear` 1,050 and 1,050, `not:bear` 37,261 and 37,254; `is:vanilla` 700 and 700, `not:vanilla` 37,611 and 37,604, `is:vanilla is:token` 338 and 338, `is:vanilla is:dfc` 18 and 18; `is:hybrid` 626 and 626, `not:hybrid` 37,685 and 37,678; `is:phyrexian` 76 and 76, `not:phyrexian` 38,235 and 38,228. Each `not:` gap of 7 is the 7 cards with a content warning, which search always leaves out (decision 49; see "Spells, permanents, historic, party and outlaw").
- **What we do (#88):** all of the above: `is:bear` by the front face's power and toughness and the card's mana value; `is:vanilla` by the type line (as `t:` reads it) and the front face's rules text without reminder text; `is:hybrid` by the front face's mana cost; `is:phyrexian` by it and every face's full rules text. The ticket said both mana words read "either face"; Scryfall reads only the front face's cost (the prepare cards above), and we follow it.

**Layouts** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`; ours from the full card database, Oct 30, 2026):

| Word (alias) | Layouts it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:split` | `split` (aftermath too: Cut // Ribbons) | 308 | 308 | |
| `is:flip` | `flip` | 43 | 43 | |
| `is:transform` (`tdfc`) | `transform`, not `modal_dfc` (`is:transform is:mdfc` none) | 986 | 991 | Scryfall hides the 5 variations (Kuja, Genome Sorcerer, fin 232† and others) without `include_variations`; `s:fin is:transform` gives 78, ours 82 |
| `is:meld` | `meld`: both parts and the result (`is:meld is:meldresult` 21) | 63 | 63 | |
| `is:leveler` | `leveler` | 61 | 61 | |
| `is:adventure` | `adventure` (Omens too: Bloomvine Regent // Claim Territory), and a face's `adventure` (#103, below) | 404 | 404 | |
| `is:class` | `class` | 71 | 71 | |
| `is:prepare` | `prepare` | 119 | 119 | |
| `is:augmentation` (`augment`) | `augment` and `host` (17 and 29) | 46 | 46 | |
| `is:reversible` | `reversible_card` | 83 | 83 | |
| `is:token` | `token` and `double_faced_token`, and any printing typed Token | 3,218 | 3,178 | Scryfall has Star Trek's and other coming sets' tokens our card file doesn't yet: 48 printings dated Nov 1, 2026 or later, ours 8 (`s:ttrk` 27, ours 1) |
| `is:artseries` | `art_series` | 2,841 | 2,775 | The 66 Star Trek art cards (`s:atrk` 54), not yet in our card file |
| `is:planar` | `planar`: planes and phenomena (`is:planar t:phenomenon` 34) | 324 | 324 | |

- `is:token` is a layout or a type line: `is:token -t:token` gives 282 printings, all `token` or `double_faced_token` layouts (World Championship ads, bios, The Ring // The Ring Tempts You, an emblem); `t:token -is:token` gives none, so the 6 flip-layout Roles (`is:flip is:token`; Monster // Virtuous, twoc 1), the reversible Mechtitan (sld 1969) and Spirit Sorcerer Token (tmdd 8, normal) count. The `emblem` layout doesn't: `is:token t:emblem` gives only The Ring.
- `has:token` gives what `is:token` does (3,218); `not:split is:split` and `not:token t:token` find nothing.
- **What we do (#85):** all of the above, by the printing's layout lookup column and, for `is:token`, its type line as `t:token` reads it. The 3 reversible Omens' face layouts were not followed until #103 (below).

**Face layouts** (#103; all measured Oct 31, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`; ours from the full card database, Oct 31, 2026):

- Only a reversible card's faces carry a layout of their own: in our card file 158 faces are `normal`, 6 `adventure` (the 3 reversible Omens, Marang River Regent tdm 378, Scavenger Regent tdm 379 and Bloomvine Regent tdm 381, both sides each) and 2 `token` (Mechtitan sld 1969). No other printing's faces have one.
- Scryfall's layout words read a face's layout: `is:reversible is:adventure` gives the 3 Omens (ours 3), `is:adventure` 404 (ours 404), `is:adventure -is:reversible` 401 (ours 401), `not:adventure is:reversible` 80 (ours 80), `has:adventure` 404 (ours 404). As cards (`--extras`; ours with `npm run search`, extras and unstocked shown): 3, 159, 159, 69 and 159, ours the same. `is:reversible is:token` gives Mechtitan, which its Token type line finds too, so it can't tell whether `is:token` reads a face's layout.
- With `is:reversible`, `is:split`, `is:flip`, `is:transform`, `is:mdfc`, `is:class`, `is:prepare`, `is:meld`, `is:leveler`, `is:augmentation`, `is:artseries` and `is:planar` each find nothing, and `is:dfc` all 83: no face has those layouts, so whether these words read faces can't be measured.
- **What we do (#103):** a lookup column lists each face's layout (decision 52), and every layout word but `is:token` matches a printing whose layout or one of whose faces' layouts is its own. For the words that can't be measured this changes nothing today; reading faces for all of them follows the one word that can be. `is:token` keeps its layout-or-type-line reading, which finds Mechtitan already.

**Faces and meld pieces** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`; ours from the full card database, Oct 30, 2026):

| Word (alias) | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:mdfc` (`modaldfc`) | `modal_dfc` (`is:mdfc is:transform` none; `s:znr` 52, ours 52) | 261 | 261 | |
| `is:dfc`, `is:doublesided` | `transform` (986), `modal_dfc` (261), `reversible_card` (83), `art_series` (2,841) and `double_faced_token` (121); with `is:dfc`, `is:meld`, `is:flip`, `is:split`, `is:prepare` and `is:adventure -is:reversible` each find none | 4,292 | 4,231 | The 66 Star Trek art cards Scryfall has and our card file doesn't yet, less the 5 transform variations it hides (`is:transform`, above) |
| `is:meldpart` | Its own entry in `all_parts` is a `meld_part` | 42 | 42 | |
| `is:meldresult` | Its own entry in `all_parts` is a `meld_result` | 21 | 21 | |

- `is:doublesided -is:dfc` and `is:dfc -is:doublesided` find nothing: the two are one word. `has:dfc` gives 4,292 and `has:meldpart` 42, as their `is:` words do.
- `is:dfc` is a layout, not "has `card_faces`": flip, split, adventure and prepare cards have faces but aren't double-sided, and 162 of our 2,775 art-series printings have no picture per face but are.
- `is:meldpart is:meldresult`, `is:meldpart -is:meld` and `is:meldresult -is:meld` find nothing; `not:meldpart is:meld` gives the 21 results, and `not:dfc is:transform` nothing.
- Without `-is:digital`, `is:meldpart` gives 48 and `is:meldresult` 24: the other 6 and 3 are digital printings (`is:meldpart is:digital`: Bruna, Gisela, Graf Rats and others), which our card file leaves out. Our 42 and 21 find each printing's own entry in `all_parts` by its name, not its ID: a reprint's related cards list the first printing's IDs (sld 1336b Brisela lists emn 15b's), so matching by ID would miss the reprints (Ronny, Oct 30, 2026).
- Cards, as `npm run search` counts them: `is:mdfc` 99 (Scryfall 99), `is:dfc` 2,996 (3,055: the Star Trek art cards), `is:meldpart` 14 (14), `is:meldresult` 7 (7).
- **What we do (#86):** all of the above, by the printing's layout lookup column (`is:mdfc`, `is:dfc`) and its meld role column (`is:meldpart`, `is:meldresult`).

**Kinds of set** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`; ours from the full card database, Oct 30, 2026):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:alchemy` | Set type `alchemy` (`is:alchemy -st:alchemy` and `st:alchemy -is:alchemy` none) | 0 (1,012 with digital) | 0 | Every Alchemy printing is digital (`is:alchemy -is:digital` none), and our card file has none (decision 31) |
| `is:masterpiece` | Set type `masterpiece` (none either way, as above) | 1,768 | 1,769 | Scryfall hides the variation Strixhaven Stadium (fca 63†) without `include_variations` |
| `is:memorabilia` | Set type `memorabilia` (none either way, as above) | 6,018 | 5,952 | The 66 Star Trek art cards, not yet in our card file (`is:artseries`, above) |
| `is:funny` | Joke cards: see below | 1,972 | 1,969 | Scryfall hides 3 funny-set variations (Stocking Tiger hho 13†, Gifts Given hho 7†, The Legend of Arena ph18 4†); we miss 6 it finds (below) |

- `is:funny` isn't the set type: `st:funny -is:funny` gives 434 printings and `is:funny -st:funny` 158. No funny printing is legal or banned in Vintage (`is:funny legal:vintage`, `is:funny banned:vintage` none). The 434 are 172 legal in Vintage and 126 banned there, the 87 Attractions without an acorn stamp (`st:funny is:funny t:attraction -stamp:acorn` none, `st:funny -is:funny t:attraction stamp:acorn` none), Unfinity's 48 sticker sheets (Ancestral Hot Dog Minotaur and others, sunf) and the gold-bordered Happy Holidays Treasure token (hho 21★); the silver-bordered HasCon Dragon token (h17 4) is funny.
- The 158 are 128 playtest cards from other set types (Mystery Booster 2's, MagicFest 2026's; the one playtest card legal in Vintage, Counterspell sld SCTLR, isn't funny) and 30 others: other printings of joke cards (Blacker Lotus olep 47 and sld 869, Ashnod's Coupon pal04, Rules Lawyer j17, the Dragon tokens tust 16 and tund, all of whose cards have a funny-set printing; `!"Blacker Lotus" -is:funny` none), the silver-bordered Secret Lair Ponies (Applejack sld 1537 and 4 others), Secret Lair's 5 "Sticker sheet" printings and Baldur's Gate Wilderness (tclb, a Dungeon). Silver-bordered tokens outside funny sets aren't funny (`border:silver -is:funny` gives 15, all tokens, such as Storm Crow tust 5), nor are the 14 acorn-stamped printings outside funny sets (`stamp:acorn -is:funny`: Euru, Acorn Scrounger and others).
- `has:funny` gives 1,972, `has:alchemy` 1,012 and `has:memorabilia` 6,018, as their `is:` words do; `not:funny is:funny` and `not:masterpiece st:masterpiece` find nothing.
- Cards, as `npm run search` counts them: `is:funny` 1,474 (Scryfall 1,476: the sticker sheet and Baldur's Gate Wilderness), `is:masterpiece` 900 (900), `is:memorabilia` 3,725 (3,785: the Star Trek art cards).
- **What we do (#90):** `is:alchemy`, `is:masterpiece` and `is:memorabilia` read the set type from the set table (decision 52). `is:funny` matches every printing of a card that has a joke printing: one not legal in Vintage that is in a funny set (but not an Attraction without an acorn stamp, a sticker sheet, or a token that isn't silver-bordered), is a playtest card, or is silver-bordered and not a token. Checked against Scryfall's 158 printings outside funny sets name by name, and its 434 funny-set printings that aren't funny by kind. **Not followed:** Secret Lair's 5 "Sticker sheet" printings and Baldur's Gate Wilderness, which Scryfall counts as funny though no field we hold sets them apart (Unfinity's sticker sheets aren't funny; tclb's other cards aren't).

**Lists and flags** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`; ours from the full card database, Oct 30, 2026):

| Word (alias) | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:gamechanger` | `game_changer` | 439 (512 with digital) | 439 | |
| `is:reserved` | `reserved` | 1,095 (1,477 with digital) | 1,095 | |
| `is:booster` | `booster` | 50,805 (53,660 with digital) | 50,826 | Scryfall hides 21 variations without `include_variations` (`is:booster is:variation -is:digital` gives exactly 21: Army of Allah, Kuja, Genome Sorcerer and others; ours 21) |
| `is:promo` | `promo` | 8,994 (12,174 with digital) | 9,002 | The same: 8 variations (`is:promo is:variation -is:digital` 8, ours 8: Stocking Tiger, Laquatus's Champion and others) |
| `is:spotlight` (`story`) | `story_spotlight` | 451 (451 with digital) | 452 | The same: 1 variation (Fanatical Strength) |
| `is:digital` | `digital` | 0 with `game:paper` (9,161 in all) | 0 | Our card file has no digital printing (decision 31) |

- `is:story` gives the same 451 as `is:spotlight`; `has:gamechanger` gives 439, as `is:gamechanger` does; `not:reserved is:reserved` finds nothing.
- `is:online` isn't a word on Scryfall today: it is ignored with "Invalid expression “is:online” was ignored. Checking if cards are “online” is not supported", and `is:digital -is:online` gives `is:digital`'s 9,161. §4 listed it as `digital`'s alias from an old blog post.
- Cards, as `npm run search` counts them: `is:gamechanger` 53 (Scryfall 53), `is:reserved` 567 (571), `is:booster` 28,521 (28,528), `is:promo` 5,631 (5,632), `is:spotlight` 385 (385). Our full card database holds Scryfall's 571, 28,528 and 5,632 cards; search leaves out the cards with a content warning (decision 49): 4 on the Reserved List (Invoke Prejudice, Cleanse, Jihad, Imprison), 7 in boosters and 1 promo.
- **What we do (#89):** each word reads the printing's flag (8a's lookup columns); `is:digital` matches nothing, with no warning, so `-is:digital` matches everything. **Not followed:** none. `is:online` is ignored as an unknown value, as Scryfall ignores it.

**Kinds of promo** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `-is:digital`; ours from the full card database, Oct 30, 2026):

| Word (aliases) | Promo type it reads | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:prerelease` | `prerelease` | 4,002 | 4,005 | Scryfall hides the 3 variations (`is:prerelease is:variation -is:digital` gives 3: Laquatus's Champion twice and Beast of Burden; ours 3) |
| `is:release` | `release` | 70 | 70 | |
| `is:buyabox` | `buyabox` | 97 | 97 | |
| `is:giftbox` | `giftbox` | 16 | 16 | |
| `is:gameday` | `gameday` | 84 | 84 | |
| `is:fnm` | `fnm` | 234 | 234 | |
| `is:judge_gift` (`judgegift`) | `judgegift` | 176 | 176 | |
| `is:league` | `league` | 18 | 18 | |
| `is:arena_league` (`arenaleague`) | `arenaleague` | 83 | 84 | The same: 1 variation (Island pal99 3†) |
| `is:player_rewards` (`playerrewards`) | `playerrewards` | 87 | 87 | |
| `is:media_insert` (`mediainsert`) | `mediainsert` | 1,143 | 1,143 | |
| `is:instore` | `instore` | 325 | 325 | |
| `is:convention` | `convention` | 67 | 67 | |
| `is:set_promo` (`setpromo`) | `setpromo` | 2,415 | 2,416 | The same: 1 variation (Tamiyo's Journal psoi 265s†) |
| `is:intro_pack` (`intropack`) | `intropack` | 40 | 40 | |
| `is:planeswalker_deck` (`planeswalkerdeck`, `pwdeck`) | `planeswalkerdeck` | 224 | 224 | |
| `is:starterdeck` | `starterdeck` | 186 | 193 | The same: 7 variations (`is:starterdeck is:variation -is:digital` gives 7: Alley Strangler, Arborback Stomper, Brazen Scourge and others; ours 7) |
| `is:startercollection` | `startercollection` | 299 | 299 | |
| `is:beginnerbox` | `beginnerbox` | 142 | 142 | |
| `is:datestamped` | `datestamped` | 4,057 | 4,057 | |
| `is:stamped` | `stamped` | 3,301 | 3,301 | |
| `is:playtest` | `playtest` | 952 | 952 | |

- Scryfall takes each underscored word without its underscore too: `is:judgegift` gives 176, `is:arenaleague` 83, `is:setpromo` 2,415, `is:playerrewards` 87 and `is:mediainsert` 1,143, as their words do; `is:intropack` gives 40 and `is:planeswalkerdeck` and `is:pwdeck` 224, and `is:pwdeck -is:planeswalker_deck` finds nothing. `has:fnm` gives 234, as `is:fnm` does; `not:fnm is:fnm` and `is:fnm is:judge_gift` find nothing.
- Cards, as `npm run search` counts them (Scryfall with `--extras -is:digital`): `is:prerelease` 3,915 (3,915), `is:release` 70 (70), `is:buyabox` 96 (96), `is:giftbox` 16 (16), `is:gameday` 81 (81), `is:fnm` 233 (233), `is:judge_gift` 167 (167), `is:league` 18 (18), `is:arena_league` 46 (46), `is:player_rewards` 84 (84), `is:media_insert` 595 (595), `is:instore` 240 (240), `is:convention` 62 (62), `is:set_promo` 1,683 (1,683), `is:intro_pack` 40 (40), `is:planeswalker_deck` 180 (180), `is:starterdeck` 151 (144: the 7 variations are 7 cards), `is:startercollection` 277 (277), `is:beginnerbox` 130 (130), `is:datestamped` 3,964 (3,964), `is:stamped` 3,208 (3,208), `is:playtest` 812 (812).
- **What we do (#91):** each word reads whether the printing's promo types (8a's lookup column) hold its promo type; the spellings are one list, `PROMO_TYPES` in `src/db/search/promo-kinds.ts`. `has:` and `not:` follow `is:`, and the spellings without underscores are aliases, as on Scryfall. **Not followed:** none; variations are searched like any printing, as our card file keeps them.

**The picture** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `game:paper`, which leaves out the digital printings and, as our card file does not, the variations unless the search asks for them; ours from the full card database, Oct 30, 2026):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:full` (`is:fullart`) | The printing's `full_art` flag | 2,360 | 2,361 | Scryfall hides the one full-art variation, Strixhaven Stadium (fca 63†); `is:full is:variation` finds it there |
| `is:hires` (`is:highres`) | The printing's `highres_image` flag | 106,478 | 106,566 | Scryfall hides the 89 high-resolution variations; of the rest, ours is one short, as Scryfall has new scans since our card file was downloaded (Miles O'Brien, Transporter Ops, trk 24, is high-resolution there and not in ours) |
| `is:textless` | The printing's `textless` flag | 242 | 242 | |
| `is:oversized` | The printing's `oversized` flag | 720 | 720 | |
| `is:variation` | The printing's `variation` flag | 92 | 92 | Asking for variations shows them |

- With `-is:digital` instead of `game:paper`, Scryfall gives `is:full` 2,360, `is:hires` 106,658 (it then counts 110,759 printings to our 110,671), `is:textless` 242, `is:oversized` 720 and `is:variation` 92.
- `is:full -is:fullart` finds nothing, and `is:highres` gives what `is:hires` does. `has:full` gives 2,360, `has:hires` 106,658, `has:textless` 242, `has:oversized` 720 and `has:variation` 92 (with `-is:digital`), as their `is:` words do; `not:hires is:hires` finds nothing, and `t:pest -is:full` and `not:full t:pest` give `t:pest`'s 25.
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`): `is:full` 964 (964), `is:hires` 37,711 (37,719: the newer printings), `is:textless` 134 (134), `is:oversized` 546 (546), `is:variation` 82 (83: Stone-Throwing Devils, whose printings all carry a content warning, which search leaves out, decision 49).
- **What we do (#93):** each word reads its flag from the printing's lookup column (#83); `has:` and `not:` follow `is:`. Variations are searched like any printing, as our card file keeps them.

**Frame and border is: words** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `game:paper`, which leaves out the digital printings and, as our card file does not, the variations unless the search asks for them; ours from the full card database, Oct 30, 2026):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:new` | `frame:new`: the 2003, 2015 and future frames, not the 2015 frame alone | 93,964 | 94,007 | Scryfall hides the 43 variations |
| `is:old` | `frame:old`: the 1993 and 1997 frames | 16,615 | 16,664 | Scryfall hides the 49 variations |
| `is:modern` | The 2003 frame | 17,243 | 17,248 | Scryfall hides the 5 variations |
| `is:future`, `is:futureshifted` | The future frame | 249 | 249 | |
| `is:colorshifted` | The `colorshifted` frame effect | 62 | 62 | |
| `is:tombstone` | The `tombstone` frame effect | 192 | 192 | |
| `is:showcase` | The `showcase` frame effect | 3,196 | 3,197 | Scryfall hides the 1 variation |
| `is:extended` (`is:extendedart`) | The `extendedart` frame effect | 4,240 | 4,241 | Scryfall hides the 1 variation |
| `is:timeshifted` | 1997-frame printings of special rarity, and Time Spiral Remastered's other 1997-frame printing | 247 | 247 | |
| `is:borderless` | The `borderless` border colour | 9,313 | 9,316 | Scryfall hides the 3 variations |

- Each finds exactly what its rule does, checked both ways with `-is:digital`: `is:new -frame:new` and `frame:new -is:new` find nothing, and `is:new -frame:2015` gives 17,492 (the 2003 and future frames); `is:old -frame:old`, `is:modern -frame:2003`, `is:future -frame:future`, `is:futureshifted -frame:future` and `frame:future -is:futureshifted`, `is:colorshifted -frame:colorshifted`, `is:tombstone -frame:tombstone`, `is:showcase -frame:showcase`, `is:extended -frame:extendedart` and `frame:extendedart -is:extended`, `is:extendedart -is:extended`, and `is:borderless -border:borderless` all find nothing. With `-is:digital`, `is:new` gives 94,144 and `is:old` 16,615, together every printing (110,759).
- `is:timeshifted` gives 247: tsb's 121 printings, tsr's 122 in the 1997 frame, and 4 on The List (Baral, Chief of Compliance, plst TSR-306; Coalition Victory, TSB-91; Reclamation Sage, TSR-366; Silence, TSR-302). The card data has no timeshifted flag, but `r:special frame:1997 -is:timeshifted` finds nothing and `is:timeshifted -r:special` only Lotus Bloom (tsr 411, the 1997-frame buy-a-box printing). The List's other 1997-frame Time Spiral printings (Gemstone Mine, plst TSB-119, rare, and 7 more) aren't timeshifted there, and the special-rarity 1997-frame printings are exactly those 246.
- `is:inverted`, `has:inverted` and `not:inverted` are ignored: "Invalid expression “is:inverted” was ignored. Checking if cards are “inverted” is not supported"; `not:inverted t:pest` gives `t:pest`'s 25.
- `has:new` gives 94,144, `not:old` 94,144, `has:timeshifted` 247, `has:futureshifted` 249 and `has:colorshifted` 62 (with `-is:digital`), as their `is:` words do; `not:borderless is:borderless` and `t:pest -is:new` find nothing.
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`): `is:new` 33,998 (33,998), `is:old` 7,395 (7,402), `is:modern` 9,444 (9,445), `is:future` and `is:futureshifted` 232 (232), `is:colorshifted` 45 (45), `is:tombstone` 113 (113), `is:showcase` 2,242 (2,242), `is:extended` 3,660 (3,660), `is:timeshifted` 243 (243), `is:borderless` 6,122 (6,122). The 7 old cards and 1 modern one (Crusade) are cards whose every printing in that frame carries a content warning, which search leaves out (decision 49).
- **What we do (#94):** each word reads the printing's frame edition, frame effects or border colour from its lookup columns (#79, #80), with `frame:`'s list of editions and eras; `is:timeshifted` follows the rule above, from the frame, rarity and set. `has:` and `not:` follow `is:`. `is:inverted` is ignored as an unknown value, as Scryfall ignores it (and as #89 does `is:online`); `frame:inverted` finds the inverted frame effect. Variations are searched like any printing, as our card file keeps them. **Not followed:** the ticket (#94) and §4 said `is:new` is the 2015 frame; Scryfall's is `frame:new`, so we follow Scryfall.

**Universes Beyond and special foils** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `game:paper`, which leaves out the digital printings and, as our card file does not, the variations unless the search asks for them; ours from the full card database, Oct 30, 2026):

| Word (aliases) | Promo type it reads | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:universesbeyond` (`ub`) | `universesbeyond` | 12,459 | 12,464 | Scryfall hides the 5 variations (`is:universesbeyond is:variation` gives 5; ours 5) |
| `is:notuniversesbeyond` (`notub`) | Not `universesbeyond` | 98,120 | 98,207 | Scryfall hides the 87 other variations; with them, both are every printing but the Universes Beyond ones (110,671 less 12,464) |
| `is:glossy` | `glossy` | 7 | 7 | |
| `is:surgefoil` | `surgefoil` | 2,513 | 2,510 | Scryfall hides the 1 variation (`is:surgefoil is:variation` gives 1; ours 1); of the rest, ours is 4 short, as Scryfall has added the surge foil printings of Commander Spock, Jean-Luc Picard, Luminary, The Borg Queen and Worf, Defiant Commander (trc) since our card file was downloaded |
| `is:galaxyfoil` | `galaxyfoil` | 376 | 376 | |
| `is:fracturefoil` | `fracturefoil` | 70 | 70 | |

- `is:notuniversesbeyond` is exactly `-is:universesbeyond`: `is:notuniversesbeyond is:universesbeyond` and `-is:universesbeyond -is:notuniversesbeyond` (with `game:paper`) find nothing, and the two give every printing together, with `game:paper` (12,459 and 98,120 of 110,579) and with `-is:digital` (12,459 and 98,300 of 110,759).
- `is:ub` gives 12,459 and `is:notub` 98,120, as the long words do (the guide lists `ub` and `notub` only for `prefer:`). `has:universesbeyond` gives 12,459, `not:universesbeyond` 98,120, and `has:glossy` 7, `has:surgefoil` 2,513, `has:galaxyfoil` 376 and `has:fracturefoil` 70, as their `is:` words do; `not:surgefoil is:surgefoil` finds nothing, and `is:notub t:pest` and `not:ub t:pest` give `t:pest`'s 25.
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`): `is:universesbeyond` 5,725 (5,725), `is:notuniversesbeyond` 34,075 (34,068: the 7 cards whose printings all carry a content warning, which search leaves out, decision 49), `is:glossy` 7 (7), `is:surgefoil` 1,588 (1,584: the 4 newer printings), `is:galaxyfoil` 283 (283), `is:fracturefoil` 70 (70).
- **What we do (#92):** each word reads whether the printing's promo types (8a's lookup column) hold its promo type, and `is:notuniversesbeyond` is the negation of `is:universesbeyond`; the conditions are exported from `src/db/search/special-foils.ts` for `is:default` (#95). `has:` and `not:` follow `is:`, and `is:ub` and `is:notub` are aliases, as on Scryfall. Variations are searched like any printing, as our card file keeps them.

**Default and atypical printings** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `game:paper`, which leaves out the digital printings and, as our card file does not, the variations unless the search asks for them; ours from the full card database, Oct 30, 2026, without its 92 variations; Scryfall's 30,964 `is:atypical` printings were listed by set and collector number and compared one by one with ours):

| Word (aliases) | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:default` (`typical`, `normal`, `traditional`, `baseline`) | The published criteria, and the measured ones below | 79,615 | 79,660 | The 48 printings Scryfall leaves out for reasons it hasn't published, less 3 it keeps (below) |
| `is:atypical` (`nondefault`, `abnormal`, `nontraditional`) | Not `is:default` | 30,964 | 30,919 | The same 45 printings, the other way |

- The published criteria [b-default]: the 1993, 1997, 2003 or 2015 frame; nonfoil or a traditional foil; a black, white or silver border (so not borderless); no special frame treatment (showcase, colorshifted; futureshifted is the future frame); not extended art, full art or textless; and "not a handful of other things we don't have a word for", linked to `is:oddframe` (76 printings, all but one in Secret Lair). A surge foil that is also nonfoil is default: `is:default is:surgefoil` gives 680, and every foil-only printing with a special foil is atypical.
- Measured besides: `is:default` with `is:stamped`, `is:datestamped`, `is:playtest`, `is:serialized`, `is:boosterfun`, `frame:inverted`, `st:masterpiece` or `is:oversized` finds nothing. The blog's own search for "normal" frames leaves out the first three, `frame:inverted` and `st:masterpiece`. Each removes printings no other criterion does, in our card file: stamped 2,605, date-stamped 4,048, playtest 900, serialized 8, booster fun 487, inverted 867, masterpiece 294, oversized 657. `is:default is:etched` gives 77 (etched as well as nonfoil or foil), and `is:default is:promo` 1,567.
- **Special finishes** (measured Oct 31, 2026): `is:default` with `is:embossed`, `is:rainbowfoil`, `is:thick` or `is:upsidedown` finds nothing; with `is:ripplefoil` it gives 283 and with `is:plastic` 6, every one also nonfoil (`is:default is:ripplefoil -is:nonfoil` finds nothing; Arcane Denial m3c 176, Treasure wmom 9), as with surge foils. So a foil-only printing embossed, ripple foil, rainbow foil, plastic or thick is atypical, and an upside-down printing is atypical whatever its finish (Topsy Turvy und 29, nonfoil only, and unh 47). A foil-only dazzle foil isn't excluded: `is:default is:dazzlefoil` gives 6, all foil only (Deadly Dispute sld IFIYW-6). This closed 97 printings of the gap: the 80 embossed ampersand promos (pafr), 6 rainbow foils (sld 1523–1527 and the Shrine token sld 1835), 5 Modern Horizons 3 ripple foils (mh3 517–521), 3 plastic tokens (wmkm 2–4), a thick Yennett, Cryptic Sovereign (sld 1019) and the 2 upside-down printings; none of them is default on Scryfall, and no printing default there became atypical here.
- `is:atypical` is exactly `-is:default`: `is:default is:atypical` and `-is:default -is:atypical` find nothing; `not:default` and `has:atypical` give 30,964, `not:atypical` and `has:default` 79,615, as do all the aliases.
- **The gap (unpublished leftovers):** 48 printings meet every criterion above and are atypical on Scryfall (145 before the special finishes, Oct 31, 2026): 38 `is:oddframe` printings (Secret Lair's retro-frame drops, such as Chaotic Goo sld 1658, Wrenn and Six slp 15, and a dazzle-foil Mountain sld 7128; `is:default is:oddframe` finds nothing), the 5 Secret Lair basic lands sld 254–258, Terramorphic Expanse (sld 585), and the 4 Star Trek Commander surge foils (trc 5–8) Scryfall has marked since our card file was downloaded (§2, "Universes Beyond and special foils"). The other way, 3 etched-only 1997-frame Secret Lair printings are default on Scryfall (Mox Opal, Mox Tantalite and Sol Ring, sld 1072–1074), though etched is neither nonfoil nor foil. No field in the card data tells these apart, so they stay a gap. Recounted Nov 1, 2026 (#104; "Default and atypical printings, recounted", below): the 3 etched-only printings are now followed.
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`; Oct 31, 2026): `is:default` 34,379 (34,384: the 7 cards whose printings all carry a content warning, which search leaves out, decision 49, less 2 default here only through a gap printing: Gifts Given, Stocking Tiger), `is:atypical` 14,721 (14,732: the 11 cards atypical there only through a gap printing). Before the special finishes: 34,380 and 14,710.
- **What we do (#95):** the published criteria, written from the frame, border and frame-effect conditions (#94), the full-art and textless flags (#93) and the special foils (#92), with the measured exclusions above (the special finishes, Ronny, Oct 31, 2026); `is:atypical` is its negation, and `has:` and `not:` follow `is:`. Variations are searched like any printing, as our card file keeps them. **Not followed:** the unpublished leftovers (the gap above) are not guessed at.

**Default and atypical printings, recounted** (#104; all measured Nov 1, 2026, with `npm run scryfall:search`; ours from the full card database, loaded from Scryfall's `default-cards-20261101100643` file the same morning; counts compared as in `docs/agents/search-words.md`; Scryfall's 31,500 `is:atypical game:paper` printings, its variations included, were listed by Scryfall ID and compared one by one with ours):

| Word | Scryfall | Ours | Why they differ |
|---|---|---|---|
| `is:default` | 79,264 | 79,308 | The 44 Secret Lair printings below |
| `is:atypical` | 31,495 | 31,451 | The same 44, the other way |

- **Scryfall's Oct 31 move came through the card data.** `is:default game:paper` went from 79,615 (Oct 30) to 79,264, and ours from 79,660 to 79,308 with no change to our rule, so our import followed it: `is:extended game:paper` went from 4,240 to 4,479 and `is:showcase` from 3,196 to 3,321 (ours equal today). Paper printings went from 110,579 to 110,759, every one also in our card file. With the 92 variations: 79,395 and 31,456 here, 31,500 atypical there.
- **Followed: etched only.** `is:default is:etched -is:nonfoil -is:foil game:paper` gives 3, Mox Opal, Mox Tantalite and Sol Ring (sld 1072–1074); `is:atypical is:etched -is:nonfoil -is:foil is:thick` gives 73. In our card file 18 etched-only printings meet every other criterion: those 3, which are not thick, and 15 thick ones (Urza, Chief Artificer brc 40; Breena, the Demagogue oc21 1), atypical as every thick foil-only printing is. So etched counts as a foil, and the special finishes leave out an etched-only one as they do a foil-only one. This closed the 3 printings that were default on Scryfall only; none now is.
- **The gap: 44 printings**, all Secret Lair, meet every criterion and are atypical on Scryfall (48 on Oct 31; the 4 Star Trek Commander surge foils, trc 5–8, now carry the surge foil in our card file too). They are the 38 odd-frame printings and 6 more of #95's list, grouped by the day each drop came out:
  - Jul 29, 2024, 14: Echo of Eons, Hive Mind, Chaos Warp and Evolving Wilds (sld 821–824, 1997 frame, foil only, bonus cards) and sld 1657–1666 (1997 frame, Consecrated Sphinx to Command Tower). Marit Lage (sld 1681), out the same day, is default on both.
  - Sep 28, 2026, 13: sld 2121–2132 (2015 frame, foil only, Yennett, Cryptic Sovereign to Sol Ring) and Perplexing Chimera (sld 7039, a bonus card).
  - Feb 23, 2026, 9: sld 2514–2519 and 2523 (1997 frame, Mirror Entity to Scattered Groves) and two Mountains (sld 7126, and the dazzle foil 7128); 7 of them carry the preview link of "Secret Lair x Brain Dead: New Earth Mentality".
  - Apr 26, 2021, 6: the basic lands sld 254–258 and Terramorphic Expanse (sld 585); 17 Secret Lair printings out that day are default on both.
  - The Scorpion God (sld 904) and Wrenn and Six (slp 15).
- No column tells these from the Secret Lair printings Scryfall keeps as default. Among the default ones here, the 1997 frame, nonfoil and foil and no promo type gives 17 in the gap and 16 not; the 2015 frame, foil only and an oval stamp, 13 and 54; the bonus-card promo type 6 and 169; the legendary frame effect 3 and 63. Only the release day separates them, and that names a drop, not a reason: following it would be a list of printings. So they stay a gap, and `is:oddframe`, which listed most of them, is refused (§2, "Odd frames").
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`): `is:default` 34,395 (34,400: the 7 cards whose printings all carry a content warning, which search leaves out, decision 49, less 2 default there only through a variation, which Scryfall hides: Gifts Given, Stocking Tiger), `is:atypical` 15,030 (15,038: the 8 cards atypical there only through a gap printing, such as Chaotic Goo, Hive Mind and Perplexing Chimera).
- **What we do (#104):** etched counts as a foil, as above. **Not followed:** the 44 gap printings, which no field in the card data tells apart.

**Odd frames** (#100; all measured Oct 31, 2026, with `npm run scryfall:search`, `--unique prints --extras`, and once with curl on scryfall.com's own search page; ours from the full card database, Oct 31, 2026):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:oddframe` | Nothing: Scryfall no longer answers it | refused | refused | They match |

- Scryfall now refuses `is:oddframe`, `not:oddframe` and `has:oddframe` alike: "Invalid expression “is:oddframe” was ignored. Checking if cards are “oddframe” is not supported", and "All of your terms were ignored" when it stands alone. Its website's search, which the [b-default] post links to, answers the same. `is:default is:oddframe` drops the word and gives 88,217, and `is:oddframe game:paper` gives every paper printing (110,759). The 76 printings counted while building #95 can no longer be listed, so no rule from our columns can be checked against them.
- Our search already refuses all three the same way: the word stays one we can't answer (`noData`), and `npm run search` reports it ignored, the search refused.
- Measured beside it, for the next look at `is:default`: Scryfall's `is:default game:paper` now gives 79,264 and `is:atypical game:paper` 31,495, against 79,615 and 30,964 on Oct 30 (paper printings went from 110,579 to 110,759). So about 350 printings Scryfall called default yesterday are atypical today, which may be where its odd-frame list went; the gap in "Default and atypical printings" above was recounted in #104 ("Default and atypical printings, recounted"): the move came through the card data.
- **What we do (#100):** nothing new; `is:oddframe` is not built. **Not followed:** nothing.

**Translucent frames** (#105; all measured Nov 1, 2026, with `npm run scryfall:search`, `--unique prints --extras`; Scryfall's whole `is:translucent` list was paged through its API by set and collector number and compared one by one with ours; ours from the full card database, loaded from Scryfall's Nov 1 card file):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:translucent` | Nothing | 7,948 with `game:paper` (8,404 with digital) | refused | No field in the card data marks it (below) |

- Scryfall answers it, `has:translucent` alike (7,948 with `game:paper`); `-is:translucent` and `not:translucent` give the other 102,811 paper printings. Every one of its 7,948 paper printings is in our card file. In cards (`npm run scryfall:search` without `--unique`, Nov 1): 3,988 with `game:paper` (4,002 with digital), 4,275 with `--extras` (4,289); #105 quoted 3,977 cards on Oct 31.
- It is a mark on the printing, not the card, and it follows no field. Aang, Swift Savior has 38 printings: the plain tla 204 is translucent and so is its borderless inverted tla 298, but the neon-ink tla 359, borderless and inverted too, is not; nor is the inverted dbl 406, while the plain-bordered inverted phou 83 is. 1,452 translucent paper printings are `is:default`.
- Each field of our card file was checked against the list, one value at a time (frame, frame effects, promo types, border, finishes, set, set type, rarity, the picture's flags, security stamp and every other plain field). The nearest, the inverted frame effect, is on 5,016 translucent printings and 3,184 that are not, and misses 2,932; borderless is on 4,956 and 4,527, and misses 2,992. No mix of them comes near: borderless and inverted together is on 4,475 and 988, and misses 3,473; either of them, on 5,497 and 6,723, missing 2,451. The 2015 frame holds all but 323, but it is on 69,065 others.
- Scryfall's API answer for a translucent card (tla 204) holds the same fields as our stored copy, prices aside: the mark is not published, and the syntax guide doesn't mention the word; only the advanced search form does ("a translucent card frame", [adv]).
- **What we do (#105):** nothing new; `is:translucent` stays a word we can't answer (`noData`): `npm run search` reports it, `-is:`, `not:` and `has:` alike, ignored and the search refused. **Not followed:** Scryfall's list, which no field in its card data lets us rebuild.

**ID numbers and pictures** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `game:paper`, which leaves out the digital printings and, as our card file does not, the variations unless the search asks for them; ours from the full card database, Oct 30, 2026, without its 92 variations):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:indicator` (`is:ci`) | `color_indicator` | 934 | 934 | |
| `is:watermark` | `watermark` | 7,324 | 7,324 | |
| `is:multiverseid` (`is:multiverse`) | `multiverse_ids`, not empty | 66,092 | 66,092 | |
| `is:arenaid` | `arena_id` | 16,763 | 16,763 | |
| `is:mtgoid` | `mtgo_id` | 57,592 | 57,592 | |
| `is:tcgplayer` | `tcgplayer_id` | 103,343 | 103,343 | |
| `is:cardmarket` | `cardmarket_id` | 101,264 | 101,262 | Scryfall has 2 Cardmarket IDs added since our card file was downloaded |
| `is:resource` | `resource_id` | 15,283 | 8,283 | Scryfall's search knows resource IDs its card data doesn't publish: `!"Abyssal Specter" is:resource` finds ps11 60, whose card object (`/cards/search`, Oct 30, 2026) has no `resource_id`. By release year, Scryfall 801 before 2020, 1,968 in 2020–2023 and 12,514 since; ours 180, 382 and 7,721 |
| `is:illustration` | `illustration_id` | 109,815 | 109,815 | `not:illustration` 764 (ours 764 too) |

- Each counts a field on the card or on any face, and an empty one (`[]`, `""`) as missing (#84). With our 92 variations, ours are 939, 7,325, 66,113, 16,763, 57,602, 103,406, 101,327, 8,283 and 109,907.
- Scryfall's advanced form names them "Color Indicator", "Watermark", "Multiverse ID", "Arena ID", "MTGO ID", "TCGplayer ID", "Cardmarket ID", "Resource ID" and "Illustration".
- `is:ci` and `has:indicator` give `is:indicator`'s 362 cards, `is:multiverse` `is:multiverseid`'s 29,644, `has:watermark` `is:watermark`'s 4,701 and `has:cardmarket` `is:cardmarket`'s 34,732 (cards, no extras); `not:illustration is:illustration` finds nothing; `t:pest has:resource` gives 5 and `t:pest -has:resource` and `not:resource` 4 of `t:pest`'s 8 (ours 5 and 7: the resource IDs we lack).
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`): `has:indicator` 365 (365), `has:watermark` 4,642 (4,642), `has:multiverseid` 29,972 (29,979), `has:arenaid` 13,284 (13,284), `has:mtgoid` 30,041 (30,041), `has:tcgplayer` 35,133 (35,133), `has:cardmarket` 34,732 (34,732), `has:resource` 5,478 (9,203), `has:illustration` 37,625 (37,632), `not:illustration` 695 (695). The 7 multiverse and illustration cards are those whose every printing carries a content warning, which search leaves out (decision 49): Scryfall's `is:illustration game:paper is:contentwarning` gives exactly 7.
- **What we do (#96):** each word reads the printing's list of the fields it has (#84); `has:` and `not:` follow `is:`, and `has:watermark` finds what `wm:` finds with any watermark (the list and the watermarks column agree on every printing). `is:resource`, `has:resource` and `not:resource` are ignored with the warning "we can't answer it: our card data lacks about half the resource IDs Scryfall knows", and the rest of the search runs (Ronny, Oct 31: we can't match Scryfall, as its card data publishes about half the resource IDs its search knows, and no other route gives us the rest). **Not followed:** Scryfall answers `is:resource`; we don't.

**Text and parts** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints --extras` with `game:paper`; ours from the full card database, Oct 30, 2026, without its 92 variations):

| Word | What it takes | Scryfall | Ours | Why they differ |
|---|---|---|---|---|
| `is:artist` | `artist`, not `""` | 109,814 | 109,814 | `not:artist` 765 (ours 765) |
| `is:flavor` | `flavor_text` | 55,331 | 55,331 | |
| `is:flavorname` | `flavor_name` | 709 | 709 | |
| `is:localizedname` | `printed_name` | 416,200 | 2,528 | Scryfall searches every language for this word, as with `lang:any` (538,120 paper printings): `lang:es` alone gives 53,978. Our card file holds a printing in another language only when it has no English one. English printings: 122 and 122 |
| `is:printedtext` | `printed_text` | 365,576 | 985 | The same: English printings 461 and 461 |
| `is:related` | `all_parts`, on any printing of the card | 20,729 | 20,243 | Scryfall's search knows related cards its card data doesn't publish: it finds Base Camp (znr 257), whose card object (`/cards/znr/257`, Oct 30, 2026) has no `all_parts`, as no printing of it has. By release year: before 2010 1,565 and 1,565; 2020 921 and 884; 2024 3,075 and 3,012; 2025 1,721 and 1,692; 2026 1,698 and 1,677 |
| `is:back` | `card_back_id`, not the standard back | 3,330 | 3,330 | `not:back` 107,249 (ours 107,249) |
| `is:lights` | `attraction_lights` | 135 | 135 | |
| `is:stamp` | `security_stamp` | 40,855 | 40,855 | |

- `is:related` is the card's: Scryfall finds every printing of a card one of whose printings lists related cards. Dragon Fodder's ps11 98 lists none, its ala 97 its Goblin token, and `is:related s:ps11 cn:98` finds it (so do 4bb 176, fbb 259, snc 451 and dmu 370, none listing any); `!"Shivan Dragon" is:related` gives all 49 printings, 6 of which list none; `!"Lightning Bolt" -is:related` gives only the 5 printings of other cards named for it (Emeritus of Conflict // Lightning Bolt and Lightning Bolt // Lightning Bolt). Matching each printing's own list would give 19,963, and before 2010 1,401 where Scryfall gives 1,565.
- `is:related` on reversible printings: Scryfall's `is:reversible is:related` gives 22 printings and `is:reversible -is:related` 61 (`--unique prints`, Oct 30, 2026); ours match, 22 of the 83. A reversible printing whose two sides are different cards has no oracle ID (decision 47), so ours could never find it by its card; our card file holds none (every reversible printing's sides share one oracle ID, Mechtitan sld 1969 among those listing related cards), so there is nothing to measure.
- `is:back`: the standard back, `0aeebaf5-8c7d-4636-9e82-8c27447861f7`, is on 103,109 printings; the others (among them meld backs, planes, Attractions, 30th Anniversary Edition, and 18 tokens) are 3,330. A two-faced printing has no card back of its own: `is:back is:dfc` and `is:back is:artseries` find nothing, and `not:back` finds them.
- `is:localizedname`: the 2,532 printings with a printed name (2,528 without variations) are nearly all in other languages; the English ones, such as Vandalblast (slz 69), match, as Scryfall's `lang:en` 122 shows.
- Cards, as `npm run search` counts them (Scryfall with `--extras game:paper`): `has:artist` 37,624 (37,631), `not:artist` 695 (695), `has:flavor` 21,695 (21,699), `has:flavorname` 524 (524), `has:localizedname` 1,284 (31,795; English 60), `has:printedtext` 579 (31,161; English 207), `has:related` 6,399 (6,567), `not:related` 31,905 (31,744), `has:back` 1,422 (1,423), `not:back` 37,816 (37,823), `has:lights` 50 (50), `has:stamp` 11,876 (11,876). The 7, 4 and 1 cards missing from `has:artist`, `has:flavor` and `has:back` are those whose every printing carries a content warning (decision 49): Scryfall's `has:flavor game:paper is:contentwarning` gives 4, `has:back` 1.
- **What we do (#97):** each word reads the printing's list of fields (#84), `is:back` its card back; `is:related` matches every printing of a card one of whose printings lists related cards. **Not followed:** `is:related` misses the related cards Scryfall's card data doesn't publish (about 2% of printings); `is:localizedname` and `is:printedtext` search only the printings our card file holds, not every language.

**Extras** (all measured Oct 30, 2026, with `npm run scryfall:search`; counts are printings, `--unique prints` with `game:paper`, each without and with `--extras`; ours from the full card database, Oct 30, 2026, without its 92 variations and its content-warning printings, which Scryfall also hides by default):

| Printings | Scryfall by default | With extras | Ours by default | Why they differ |
|---|---|---|---|---|
| `game:paper` | 99,838 | 110,579 | 99,843 | Secret Lair's 5 "Sticker sheet" printings, funny on Scryfall but not to us (`is:funny`, "Kinds of set"), until #158 counted them as extras: Nov 2, 99,912 on both sides (ours `-is:variation`) |
| `st:funny` | 1,309 | 2,248 | 1,309 | By year: 1998 88 and 88 (Unglued), 2004 168 and 168 (Unhinged), 2017 268 of 276 (Unstable shown; HasCon, Heroes of the Realm and Happy Holidays hidden), 2019 3 of 129 (Ponies: The Galloping shown; Mystery Booster playtest cards hidden), 2020 96 of 104 (Unsanctioned), 2022 687 of 753 (Unfinity and its sticker sheets shown; The List's 62 Unfinity cards hidden), 2021 and 2023–2026 none shown |
| `st:memorabilia` | 4 | 5,952 | 4 | The 4 shown are Dungeons (oafr's three, oclb's Undercity) |
| `st:token` | 5 | 3,008 | 5 | The 5 shown are Dungeons |
| `st:promo` | 8,496 | 8,576 | 8,496 | |
| `st:box` | 5,528 | 5,604 | 5,533 | The 5 sticker sheets, until #158: Nov 2, 5,528 on both sides |
| every other set type | as ours | | | `st:core` 9,646, `st:expansion` 32,322, `st:commander` 16,368, `st:masters` 12,041, `st:planechase` 481, `st:archenemy` 256, `st:vanguard` and `st:minigame` 0, and so on: equal |

- Hidden: tokens as `is:token` finds them (by layout or a type line holding Token: `!Mechtitan` 0 printings, 2 with extras, so its reversible sld 1969 is hidden, and by the `st:masters` count so is Wicked // Cursed, a flip plst TWOE-17), emblems, art-series cards, planes and phenomena, schemes and vanguards (by layout); helper cards typed Card (Storm Counter and Red Mana, sld; `!"Storm Counter"` 0 printings, 1 with extras); sticker sheets outside the Un-sets, typed Stickers (Secret Lair's Sticker sheet, sld 335–339: `!"Sticker sheet"` 0 cards, 1 with extras; `t:stickers` 48 cards, Unfinity's sunf, and 50 with extras, Enhancement Stickers thp3 and Sticker sheet; `is:extra e:sld` 74 printings; Nov 2, #158); every printing in a memorabilia, token or minigame set; every printing in a funny set but the Un-sets; and joke printings (`is:funny`) elsewhere unless silver-bordered and not a promo. `!"Rules Lawyer"` gives 1 of 3 (ust, not j17 or ulst), `!"Blacker Lotus"` 1 of 3 (ugl, not olep or sld 869), `!"Earl of Squirrel"` 1 of 3 (not pust), `!"Booster Tutor"` 2 of 3 (not pal04), `!"Richard Garfield, Ph.D."` 3 (unh twice and und, of our 5: not ulst or p30m); `!Applejack` and `!"Discord, Lord of Disharmony"` (sld, silver-bordered) show. A playtest card legal in Vintage isn't one (Counterspell sld SCTLR shows: `!Counterspell` 64 of 79, ours 64 of 79).
- Shown: Dungeons, though in token and memorabilia sets and Undercity's layout is a double-faced token's (`!"Dungeon of the Mad Mage"` 2 of 2); oversized printings outside memorabilia sets (`!"Hero of Bladehold"` 5 of 5, with its p11 oversized one).
- Naming extras shows them for the whole search, not only the extras named: `t:pest (t:token or t:creature)` gives 23 with or without extras, playtest Pests among them, and `(t:pest or t:token) -t:token` 15 and 15. Against `t:goblin` (1,560, 1,690 with extras), each of these shows every extra: `t:token`, `T:TOKEN`, `t:emblem`, `t:plane`, `t:phenomenon`, `t:scheme`, `t:vanguard`, `t:card`; `is:token`, `is:artseries`, `is:planar`, `is:dfc`, `is:oversized`, `is:playtest`, `is:funny`, `is:extra` and `is:fbb`, as `t:goblin or is:x` (the last two: "Printing nicknames"); `-is:token`, `not:token`, `-is:artseries`, `-is:planar`, `-is:dfc`, `-is:oversized`, `-is:playtest` and `-is:fbb`; `border:silver`; and a set named by code that has an extra: `s:tdmu`, `-s:tdmu`, `s:ced`, `s:unk`, `s:sld`, `s:tafr`, `b:dmu`, `b:ugl`, `g:dmu`, `g:unf` (`s:hho` gives 21 with or without).
- These don't: `-t:token`, `-t:card`, `-t:emblem`, `t:tok`, `t:"token creature"`, `t:/^token$/`, `t:dungeon`, `t:stickers`; `-is:funny`, `is:memorabilia`, `st:token`, `st:memorabilia`, `is:promo`, `is:variation`, `is:digital`, `cn:1`; `-border:silver`, `border:black`; a set with no extra, `s:dmu`, `s:afr`, `s:unf`, `s:ugl`, `set:unh`, `e:unh`; and a set named by its name, `s:"Dominaria United Tokens"` (`s:"Happy Holidays"` 0 printings, 21 with extras).
- Cards, as `npm run search` counts them with `include:unstocked` (Scryfall without extras): `t:pest` 8 (8), `t:goblin` 547 (547), `t:creature mv=3` 4,639 (4,639), `t:pest (t:token or t:creature)` 11 (11), `t:goblin or s:tdmu` 601 (601), `s:hho` 21 (21), `st:funny` 794 (794), `t:goblin -is:token` 557 (557), `game:paper` 33,338 (33,337: the sticker sheet; 33,357 on both sides on Nov 2, since #158).
- **What we do (#98):** all of the above, by `extraPrinting` and `extrasCondition` in `src/db/search/extras.ts`; the Un-sets are a list of set codes (ugl, unh, ust, und, unf, sunf, ptg), as no field we hold sets them apart from the other funny sets. A printing typed Stickers outside the Un-sets is an extra, as one typed Card is (#158): `is:funny` misses Secret Lair's 5 sticker sheets ("Kinds of set"), so the joke rule didn't hide them. **Not followed:** `s:lea` shows extras on Scryfall because of its content-warning card (Crusade), which we never show (decision 49), so it shows none here. `include:extras` is below.

**include:extras** (all measured Oct 30, 2026, with `npm run scryfall:search`):

- It shows every extra, with the rest of the search applied: `t:pest include:extras` gives 11 cards (Bin Chicken and the two Pest tokens with the 8 Pests), and `game:paper include:extras` 110,579 printings with `--unique prints`, as `--extras` does. It works anywhere outside parentheses: `t:pest or include:extras` and `include:extras` after the rest give the 11.
- Spellings: `include:extra` and `INCLUDE:EXTRAS` give the 11. `include:e`, `include:ext`, `include:extrasx`, `include:/extras/` and `include:"extras"` give 8 with "Unknown direction choice “…” was ignored"; `include=extras` gives 8 with "Invalid expression “include=extras” was ignored. Unknown keyword “include”."
- It can't be negated, and the minus sign is dropped silently: `t:pest -include:extras` gives the 11, with no warning, not the 8.
- Alone, `include:extras` and `-include:extras` are refused with "All of your terms were ignored." (status 400, with `warnings: null`).
- Inside parentheses it is refused: `t:pest (include:extras)`, `(t:pest include:extras)` and `t:pest -(include:extras)` answer "Display options may not be specified inside parentheses."
- Measured again Oct 31, 2026: the whole search is refused, with no cards, not the term ignored. `t:pest (include:extras)`, `t:pest or (include:extras)`, `t:pest -(include:extras)`, `t:pest ((include:extras))`, `t:pest (t:creature include:extras)`, `t:pest (include:unstocked)`, `t:pest -(include:unstocked)`, `t:pest (include:foo)` and `t:pest (unique:prints)` each give 0 cards and "Display options may not be specified inside parentheses." Outside parentheses Scryfall ignores our own `include:unstocked`: `t:pest include:unstocked` gives the 8 with "Unknown direction choice “unstocked” was ignored".
- Cards, as `npm run search` counts them with `include:unstocked` (Scryfall): `t:pest include:extras` 11 (11); `game:paper include:extras` 38,304 (38,311: the 7 cards whose every printing carries a content warning, which `game:paper include:extras is:contentwarning` finds, decision 49); `t:goblin include:extras -is:token` 557 (577: 20 digital-only cards, Alchemy's `y` sets, `hbg`, `past`, `j21`, `anb` and the MTGO-only "Name Sticker" Goblin (unf 107m), which our card file doesn't hold; and Krark, the Thumbless shows under its reversible Secret Lair printing's name, as it does without `include:extras`); `t:goblin include:extras is:token` 19 (19).
- **What we do (#99):** all of the above, in `search` (`src/db/search/engine.ts`): with `include:extras` (or `include:extra`, or `-include:extras`) anywhere, extras aren't left out; missing printings and content-warning printings still are (decisions 77, 49). Alone it is refused as an empty search, as `include:unstocked` is. Inside brackets, any `include:` term (`include:unstocked` and unknown values too, negated or not, at any depth) refuses the whole search with "include: may not be used inside brackets.", as Scryfall refuses it (Ronny, Oct 31: copy Scryfall). The other display options are refused there too (#135, "Display options inside brackets" below). **Ticket statement corrected:** #99 expected `-include:extras` to be ignored with a warning; Scryfall shows extras for it with no warning, so we do too.

**Display options inside brackets** (#135; all measured Nov 2, 2026, with `npm run scryfall:search`, `game:paper` written into each query so the command doesn't bracket it):

- Refused, the whole search, with 0 cards and "Display options may not be specified inside parentheses.": `t:pest (order:name)`, `t:pest -(order:name)`, `t:pest ((order:name))`, `t:pest or (order:foo)`, `t:pest (sort:name)`, `t:pest (t:creature -order:name)`; `t:pest (direction:desc)`, `-(direction:asc)`, `((direction:desc))`, `(direction:foo)`; `t:pest (prefer:oldest)`, `-(prefer:newest)`, `((prefer:oldest))`, `(prefer:foo)`; `t:pest (unique:prints)`, `-(unique:art)`, `((unique:cards))`, `(unique:foo)`, and the shorthands `(++)` and `(@@)`; `t:pest (display:grid)`, `-(display:text)`, `((display:full))`, `(display:foo)`. So a bad value, an alias, a minus sign on the word or on the brackets, and any depth are all refused, as `include:` is.
- `cheapest:` is not refused there: Scryfall searches it as a test of the printing. `t:pest (cheapest:usd)` 8 cards, `t:pest -(cheapest:usd)` 3, `t:pest -cheapest:usd` 1, `t:pest (-cheapest:usd)` 1, `t:pest or (cheapest:usd)` 33,067, `t:pest (t:creature cheapest:usd)` 8, `t:pest -(cheapest:eur)` and `-(cheapest:tix)` 3 each, `t:pest ((cheapest:eur))` 8, and `t:pest (cheapest:foo)` 8 with "Invalid expression “cheapest:foo” was ignored. Unknown currency “foo”". For #144, which builds `cheapest:usd`.
- Typed with another comparison than `:`, an option word isn't one to Scryfall, inside brackets or out: `t:pest (prefer=oldest)`, `prefer=oldest`, `(order=name)`, `(unique=prints)` and `(include=extras)` give the 8 Pests with "Invalid expression “prefer=oldest” was ignored. Unknown keyword “prefer”." (and so on); `(prefer>oldest)` and `(direction!=asc)` find nothing, with no warning (Nov 2, 2026, review of #135). Ours isn't refused either: each is ignored with a warning (`term.comparison === ":"` in the refusal; the Nov 1 rule for a silent zero).
- Outside brackets nothing is refused: `t:pest order:name`, `-order:name`, `display:grid`, `prefer:oldest`, `direction:desc` and `cheapest:usd` give the 8 Pests, `unique:prints` 14 printings.
- Ours on the full card database (`npm run search`, with `include:unstocked`): each refused search above that we read refuses with `option-in-brackets` (`t:pest (sort:name)`: "sort: may not be used inside brackets."), `t:pest (include:extras)` too; `t:pest (cheapest:usd)`, `t:pest order:name`, `t:pest display:grid` and `t:pest unique:prints` give the 8, each ignoring its unbuilt or no-data word with its warning.
- **What we do (#135):** any `order:` (`sort:`), `direction:`, `prefer:`, `unique:` (`++`, `@@`), `display:` or `include:` term inside brackets refuses the whole search, whatever its value, minus sign or depth, built or not, with "<word as typed>: may not be used inside brackets." (`++ may not be used inside brackets.` for a shorthand) (`REFUSED_IN_BRACKETS` in `src/db/search/engine.ts`; one refusal, `option-in-brackets`, for all of them, as Scryfall gives one message). Outside brackets an unbuilt option is still ignored with its warning. `cheapest:` stays as it is, unbuilt and ignored with its warning, inside brackets as outside. **Ticket statement corrected:** #135 listed `cheapest:` among the options Scryfall refuses inside brackets; it doesn't.

**prefer:oldest, newest and best** (#136; all measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query; printings as set, number, release date and language):

- By date alone, any language, any frame, previews too. `!"Lightning Bolt"`: oldest lea 161 (1993-08-05), newest slc 83 (2026-11-02, today). `!"Thrasios, Triton Hero"`: newest sld 2742 (2026-11-09, an unreleased Secret Lair preview), oldest c16 46. `!"Nacatl War-Pride"`: oldest psal L38 (2005-08-22, Italian), with no `lang:` in the search, though its default shows fut 147 (English) and Scryfall otherwise hides non-English printings; `lang:any` changes nothing. `!"Grizzled Leotau"`: newest plst ARB-69 (2024-08-02, Portuguese; its newest English printing is arb 69, 2009). `!"Ragavan, Nimble Pilferer"`: oldest pmh2 138s (2021-05-06, a prerelease promo, not `is:default`). `!"The One Ring"`: oldest ltr 451 (2023-06-23, inverted frame, atypical) of four printings that day, newest hoc 44 (2026-08-14).
- Printings released the same day aren't settled by `is:default`: `!"Lightning Bolt"` finds Emeritus of Conflict // Lightning Bolt, whose three printings share 2026-04-24; oldest shows sos 332 (extended art), newest psos 113p (a stamped promo), the default sos 113. With `lang:any`, oldest shows sos 113 in Japanese. No rule found.
- The matching printings only: `!"Lightning Bolt" prefer:oldest usd>100` lea 161; `prefer:oldest is:default` keeps lea 161; `prefer:newest -is:default` slc 83.
- `prefer:best` is the default: the same printings as no `prefer:` (msc 806, sos 113).
- Several: the last counts, with no warning. `prefer:oldest prefer:newest` shows newest's (slc 83), `prefer:newest prefer:oldest` oldest's (lea 161).
- `-prefer:oldest` is `prefer:oldest`, with no warning. `prefer:OLDEST` works.
- Alone: `prefer:oldest`, `prefer:best`, `-prefer:oldest` and `prefer:oldest prefer:newest` are refused with "All of your terms were ignored.", as `order:name` and `prefer:oldest include:extras` are; `prefer:foo` too, with its warning.
- Bad values: `prefer:foo` and `prefer:/old/` are ignored with "Unknown preference mode “foo” was ignored"; `prefer=oldest` with "Invalid expression “prefer=oldest” was ignored. Unknown keyword “prefer”."; `prefer>oldest` and `prefer:` (no value) find nothing, with no warning.
- Ours on the full card database (`npm run search --place 0,0 --miles 1`, so no shop counts, with `include:unstocked`): every printing above as Scryfall's, but Emeritus of Conflict, sos 113 for oldest and newest. `t:creature` 18,576 cards and `f:commander` 32,115 with `prefer:oldest`, `prefer:newest` or neither; `t:creature` without `include:unstocked` 14,017 either way. `prefer:oldest` alone is refused (empty); `prefer:oldest prefer:newest` gives 2 cards and 1 ignored; `prefer:foo`, `prefer=oldest`, `prefer>oldest` and `prefer:` each 2 cards and 1 ignored. `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused.
- **What we do (#136):** `prefer:oldest` and `prefer:newest` pick a card's printing by release date alone, after the fitting copy step (a printing a counted shop has a fitting copy of first, #134): not English first, not `is:default` first, and newest takes an unreleased preview, as Scryfall does. `prefer:best` is the default pick. `PREFERENCES` in `src/db/search/representative.ts` holds each value's steps after the fitting copy one; `prefer:` matches no printing itself and is taken out of the search, wherever it sits, with a minus sign or without (as `include:`). Alone it is refused as an empty search, as `include:` alone is. A bad value, another comparison, a pattern and no value are ignored with a warning.
- **Not followed:**
  - Printings released the same day: we settle them English first, then `is:default`, then by set code and collector number, the default pick's way; Scryfall's order there has no rule we could find (decision 69: we don't try to match Scryfall's own pick).
  - Several `prefer:`: the last counts, as on Scryfall, but each one before it is ignored with "a later prefer: replaces it" (kind `replaced`), where Scryfall says nothing. **Ticket statement corrected:** #136 and #48 said the first counts; Scryfall counts the last.
  - `prefer>oldest` and `prefer:` find nothing on Scryfall with no warning; here they are ignored with a warning (Ronny, Nov 1, 2026), `prefer>oldest` as `prefer: takes only ":"`.

**prefer: by kind of printing** (#137; all measured Nov 2, 2026, as "prefer:oldest, newest and best" above; `prefer:ub`'s Universes Beyond is `is:ub`'s, and so on for each value):

- A card is shown by a matching printing of that kind when it has one, else as without `prefer:`: `!"Abbey Gargoyles"` (no promo, no Universes Beyond printing) shows 5ed 1 with `prefer:promo`, `prefer:ub` or neither; `!"Aang, Air Nomad"` (every printing Universes Beyond) tle 210 with `prefer:notub` or without.
- `promo`: the newest promo, by date alone, any language, any frame, previews too, as `prefer:newest`. `!"Lightning Bolt"` pw26 5 (2026-01-01, inverted borderless), not jgp 1 (1998), its one `is:promo is:default` printing; `!"Sol Ring"` soc 427; `!"Wrath of God"` pmei 2025-3 (2025-04-02, Japanese) and `!"Lightning Helix"` pwcs 2024-07 (Japanese), though English promos match; `!"Solemn Simulacrum"` pw26 19 (2026-11-20), `!"Farseek"` pf27 1 (2027-02-26) and `!"Burst Lightning"` pw26 20, unreleased previews.
- `atypical` (`nondefault`, the same): the newest atypical printing, by date alone, as promo. `!"Lightning Bolt"` slc 83 (2026-11-02); `!"Sol Ring"` sld 2132 (2026-09-28), as `is:atypical prefer:newest`; `!"The Eternal Wanderer"` pw26 4 (2026-04-17, Japanese), `!"The Reaver Cleaver"` hoc 94 and `!"Treasure Vault"` hoc 97 (2026-08-14, `dw`), `!"Batterskull"` sld 1206 (2023-04-14, Phyrexian), each as `is:atypical prefer:newest`; `!"Phyrexian Tower"` sds 29, `Tatyova, Benthic Druid` sds 17 (2026-11-13) and `!"Wrath of the Skies"` sld 2748 (2026-11-09), previews. Printings released the same day: `!"Pongify"` soa 20 (English) over soa 150 (Japanese), `!"Strategic Planning"` sta 20 over sta 83, `!"Tamiyo, Compleated Sage"` pneo 238p (2022-02-18).
- `default`: as without `prefer:`, not the newest default printing. `!"Lightning Bolt"` msc 806 (2026-06-26), where `is:default prefer:newest` shows plst CLB-187 (2026-10-19); `!"Sol Ring"` trc 499 (2026-11-13, a preview), as without `prefer:`.
- `ub` (`universesbeyond`, the same): as without `prefer:`, among the Universes Beyond printings. `!"Lightning Bolt"` msc 806, not its newer borderless slc 83 or sld 2579; `!"Sol Ring"` trc 499.
- `notub` (`notuniversesbeyond`, the same): `!"Lightning Bolt"` clu 141 (2024-02-23), where `-is:ub prefer:newest` shows plst CLB-187; `!"Sol Ring"` frc 21 (2026-10-02).
- Ours on the full card database (`npm run search --place 0,0 --miles 1`, with `include:unstocked`): `promo` every printing above as Scryfall's; `atypical` too, but Tamiyo neo 306 (same day) and Sol Ring sld 2783 (2026-09-14), as our `is:atypical` doesn't find sld 2132 (foil-only, black border, 2015 frame, no promo types in our data); `ub` Lightning Bolt msc 806 as Scryfall's, Sol Ring msc 211; `default` and `notub` Lightning Bolt plst CLB-187, Sol Ring fdc 286, our default pick's; Aang, Air Nomad pmei 2025-25 (released the same day as tle 210) with or without `prefer:`. `t:creature` 18,576 cards and `f:commander` 32,115 with each value or none (0.84 to 1.41 s); `t:creature` without `include:unstocked` 14,017. `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused.
- **What we do (#137):** each value puts its kind of printing first, after the fitting copy step (#134), reusing `is:promo`, `is:default`/`is:atypical` and `is:ub`, worked out once in `matching` (`representativeColumns`); a card with none of that kind matching is picked by the steps after it alone. Then `promo` and `atypical` go by the date alone, as `prefer:newest`; `default`, `ub` and `notub` by our default pick (decision 69), as Scryfall's go by its own (`PREFERENCES` in `src/db/search/representative.ts`).
- **Not followed:**
  - `default`, `ub` and `notub` follow our default pick, not Scryfall's (decision 69): English first, unreleased previews last, the newest released `is:default` printing. So Sol Ring shows fdc 286, not the preview trc 499, and Lightning Bolt with `default` or `notub` plst CLB-187, not msc 806 or clu 141.
  - `prefer:default` puts a default printing in another language or an unreleased preview before an English atypical one: the kind first, as the ticket says. Not measured: no card found with a default printing only in another language or only as a preview.
  - Printings released the same day: as for `prefer:newest`, English, then `is:default`, then set code and collector number.

**prefer:usd-low, usd-high and cheapest:usd** (#144; all measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query, and Scryfall's prices read from its API with curl; counts compared as in `docs/agents/search-words.md`, ours with an area that holds no shop):

- `prefer:usd-low` (`usdlow`, the same) and `prefer:usd-high` (`usdhigh`) show each card by its cheapest or dearest matching printing: `!"Counterspell"` fca 4 ($1.76) and leb 55 ($919.92); `!"Lightning Bolt"` sum 162 (Scryfall's $0.10, a price our data doesn't have) and slp 37 ($650). Among the matching printings only: `!"Lightning Bolt" usd>100 prefer:usd-low` leb 162.
- They read the printing's one price as `usd` does, the nonfoil, else the foil, else the etched: usd-high shows `!"Avatar of Hope"` by ppcy 3 (foil only, $7.23), not pcy 3 ($0.79, foil $43.58), `!"Astral Slide"` by f06 9 (foil only); usd-low shows `!"Burning of Xinye"` by v14 2 (foil only, $0.60), `!"Sliver Gravemother"` by cmm 782 (etched only, $2.41), `!"Spelltithe Enforcer"` by plst GPT-18 (foil only, $6.30), not gpt 18 ($11.38, foil $0.25).
- A printing with no price is never picked: Counterspell's lea 54 has none, and neither value shows it.
- Equal prices: the newer printing, in all six cards tried (`!"Chief Engineer"` c16 86 over m15 47, both $0.89; Knight of New Alara, Temple Altisaur, Read the Runes, Rowen, Cradle of Vitality).
- Several `prefer:`: the last counts (`!"Counterspell" prefer:oldest prefer:usd-low` fca 4, `prefer:usd-low prefer:oldest` lea 54).
- `cheapest:usd` is not a display option but a test of the printing, outside brackets as inside (§2, "Display options inside brackets"): true of each card's cheapest printing of all its printings, whatever the rest of the search matches. `t:pest cheapest:usd` 8 cards and 8 printings (`--unique prints`; `t:pest` alone 14); `!"Counterspell" s:lea cheapest:usd`, `!"Lightning Bolt" usd>100 cheapest:usd` and `!"Lightning Bolt" s:olgc cheapest:usd` find nothing, where `prefer:usd-low` shows a printing; `cheapest:usd` 33,067 cards of `game:paper`'s 33,357 (a card with no price isn't found), 33,839 printings; `t:goblin cheapest:usd` 545 cards, 561 printings (ties); `is:token cheapest:usd` 634. With a `prefer:` beside it, cheapest:usd decides (`!"Counterspell" cheapest:usd prefer:oldest`, `prefer:usd-high cheapest:usd` fca 4).
- `cheapest:usd` reads the nonfoil price, else the foil, never the etched, unlike `usd` and `prefer:usd-low`: `!"Sliver Gravemother"` cmm 707 (foil only, $21.19), not cmm 782 (etched only, $2.41); `!"Commodore Guff"` cmm 706, not cmm 781; Dihada, Binder of Wills dmc 1, not dmc 49; Jared Carthalion dmc 2, not dmc 50 (the etched one each time with `prefer:usd-low`). Spelltithe Enforcer plst GPT-18 (foil $6.30), not gpt 18 ($11.38, foil $0.25): the nonfoil price first, not the lower.
- A card's lowest price leaves out its printings in memorabilia sets: `!"Counterspell"` fca 4 ($1.76), not wc00 tvdl61b ($1.36, gold border), with `include:extras` too; `!"Chaos Orb"` 2ed 236, not ced 236; `!"Absolute Law"` usg 2, `!"Academy Rector"` uds 1, `!"Gavi, Nest Warden"` c20 7, not their memorabilia printings. Yet `st:memorabilia cheapest:usd include:extras` finds 3 printings, each tied with the lowest price: An-Zerrin Ruins ptc et48sb ($3.11, as hml 64), Circle of Protection: Red wc04 jn13sb ($0.17, as ice 15 and 8ed 13), Rack and Ruin wc99 kb89sb ($0.24, as ulg 89). A card with a market price only in memorabilia sets has no lowest one, so `cheapest:usd` finds nothing of it, with `include:extras` too: `!"Black Lotus"` (priced in ced 233 and 30a 228 alone; lea, leb and 2ed have none), `!"Mox Sapphire"` (ced 266, 30a 262), `!"Aswan Jaguar"` (pmic 1, its one printing) and `!"Altar of Mogis"` (tbth 11, its one printing), though `usd>0 include:extras` finds each of those printings (#48 review). Our data has 145 such cards (one psql query of `localcardboard`, by the nonfoil market price, else the foil): mostly World Championship bios, decklists and blank cards, theme deck cards (tbth, tfth, tdag, thp1–3), altc and fjmp, and Black Lotus, Mox Jet and Mox Sapphire. Other kinds count: promos (f10 7, prix 154s), Secret Lair (sld 2071), masterpieces (otp 36), From the Vault (v14 2), a Phyrexian printing (Tamiyo, Compleated Sage neo 308).
- Comparisons and values: `cheapest=usd` is `cheapest:usd`; `cheapest>usd` and `cheapest:` find nothing, with no warning; `cheapest:foo` and `cheapest:usdlow` are ignored with "Unknown currency"; `cheapest:eur` gives the 8 Pests.
- A minus sign: `t:pest -(cheapest:usd)` gives the other 6 printings, but `t:pest -cheapest:usd` and `(-cheapest:usd)` 1 (Signal Pest plst MBS-131), `-cheapest:usd` 11,850 cards, and `!"Lightning Bolt" -cheapest:usd` 30 printings (most of them nonfoil only, but not all), where `-(cheapest:usd)` gives 62. No rule found.
- Ours on the full card database (`--place 0,0 --miles 1`, with `include:unstocked`): every printing above as Scryfall's but Lightning Bolt (usd-low fca 40, as sum 162 has no price in our data) and Emeritus of Conflict (usd-low sos 113, usd-high psos 113p, as Scryfall). `cheapest:usd` 33,069 cards (Scryfall 33,067), 33,774 printings (33,839); `t:goblin cheapest:usd` 545 (545), 560 printings (561); `is:token cheapest:usd` 633 (634); `st:memorabilia cheapest:usd include:extras` 4 (3: also Emerald Charm wc98 bs106sb, tied in our prices); `t:goblin prefer:usd-low` 547 cards, as without it. `t:pest cheapest:usd` 8, `-cheapest:usd` and `-(cheapest:usd)` 6 printings; `!"Counterspell" s:lea cheapest:usd` and `!"Black Lotus" cheapest:usd` nothing, as Scryfall; with `include:extras` Black Lotus, Mox Sapphire, Aswan Jaguar and Altar of Mogis nothing, as Scryfall (#48 review). `npm run search -- --every-word`: 281 searches, 0 slow, 0 refused (`prefer:usd-low` 1.64 s and `usd-high` 1.63 s on `game:paper include:unstocked`; `cheapest:usd` alone 0.79 s).
- **What we do (#144):** `prefer:usd-low` and `prefer:usd-high` put the cheapest or dearest priced printing first, after the fitting copy step (#134), by `printingMarketPrice`; one with no market price after every one with one; then the default pick (decision 69), which settles equal prices by the newest released `is:default` printing (`BY_PRICE` in `src/db/search/representative.ts`). `cheapest:usd` is a printing word (`src/db/search/cheapest.ts`), true of every printing at its card's lowest price, by the nonfoil price, else the foil, the lowest worked out from the card's printings outside memorabilia sets; inside brackets as outside. Under the fitting copy rule, an in-stock card is found only when a shop has its cheapest printing.
- **Not followed:**
  - `-cheapest:usd` is NOT of `cheapest:usd`, as `-(cheapest:usd)` is on Scryfall: the other printings. Scryfall's `-cheapest:usd` finds fewer, by no rule we found.
  - `cheapest>usd` and `cheapest:` find nothing on Scryfall with no warning; here they are ignored with a warning (Ronny, Nov 1, 2026): `cheapest>usd` as `cheapest: takes only ":", "="`, `cheapest:` as having no value.
  - Equal prices under `prefer:`: our default pick, English and `is:default` before the date, where Scryfall's showed the newer printing in every case tried.
  - **Ticket statement corrected:** #144 and #48 said these change which printing is shown, never which cards are found. True of `prefer:usd-low` and `usd-high`; `cheapest:usd` finds only the cards whose cheapest printing passes the search, as on Scryfall.

**order: and direction:** (#140; all measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query; the 8 Pests are Signal Pest (mana value 1), Teacher's Pest (2) and six 3s; ours from the full card database, loaded from Scryfall's Nov 2 card file, with `--place 0,0 --miles 1` and `include:unstocked`):

- `order:name` is the default order, A to Z. `direction:desc` reverses it, with `order:name` or alone; `direction:asc` changes nothing. `dir:desc` is `direction:desc` (the API's parameter name works as a search word).
- `order:cmc`: lowest first. `t:pest order:cmc` lists Signal Pest, Teacher's Pest, then the six 3s A to Z (Blech, Blex, Gorma, Overgrown Pest, Pest Mascot, Shopkeeper's Bane). `direction:desc` puts the 3s first, still A to Z, then Teacher's Pest and Signal Pest: ties stay in name order whatever the direction. `game:paper order:cmc direction:desc` starts Gleemax, Draco, then the 15s A to Z (Autochthon Wurm, both B.F.M. halves, Earthquake Dragon, Emrakul, the Aeons Torn, Mox Lotus, Shadow of Mortality), then Blinkmoth Infusion.
- `order:released`: newest first (the API's `auto`), by the date of the printing shown. `direction:asc` is oldest first, the exact reverse, printings released the same day too. `(!"Lightning Bolt" or !"Teacher's Pest") order:released direction:asc` lists Emeritus of Conflict // Lightning Bolt (sos 113) and Teacher's Pest (sos 238, both 2026-04-24), then Lightning Bolt by msc 806 (2026-06-26); with `prefer:oldest`, Lightning Bolt comes first by lea 161 (1993).
- With `unique:prints` each printing sorts by its own date: `t:pest unique:prints order:released direction:asc` starts Signal Pest mbs 131 (2011-02-04), dci 66 (2011-02-28), then Blex. `!"Lightning Bolt" unique:prints order:released direction:asc` lists the 64 printings oldest first, lea 161 to slc 83.
- Printings released the same day: collector numbers by their number (slz 63, 184, 305; sta 42 before sta 105; sld 83 to 86; sld 1638 before 1638★), reversed with the direction. Sets: no rule found. soc 3 comes before sos 159, a commander set before its parent, but stx 148 and 322 before pstx 148s and sos 113 and 332 before psos 113p, a promo set after its parent; 3ed before fbb, 4ed before 4bb, m10 before p09.
- Ties in name order for `cmc`; for `released`, same-day printings of different cards go by set and number, not name: `t:pest order:released` lists the 2026-04-24 cards sos 238, 209, 176, 159, then soc 3.
- **A day's collector numbers (#164; measured Nov 3, 2026, 00:00–00:15 Chicago time, User-Agent `LocalCardboard/0.4.0`, ours on the Nov 2 card file):** a collector number counts by all its digits as one number, as in `order:set`: `t:goblin order:released prefer:newest` starts with the 2026-10-19 printings Arms Dealer plst J22-493 (22493), Guttersnipe plst TDC-217, Beetleback Chief plst TDC-205, Sting-Slinger plst ECL-161, then The Muckslinger Gang mbc 46; `s:plst date=2026-10-19 unique:prints order:released direction:asc` (483 printings) starts ECL-1, MID-1, CMR-2, CMR-3, ONC-3, … with GN3-2 (32) between MAT-31 and JUD-32. Numbers with the same digits put a symbol before a letter: `!Blaze s:por unique:prints lang:any`, with `order:set` too, lists por 118, 118†, 118†s, 118s, and `order:released` the reverse; `!"Soul Burn" s:inv unique:prints order:released lang:any` 124s, 124★, 124. One card's same-day printings with `unique:prints` and no `order:` go by number too: `!"Lightning Bolt" unique:prints` lists slz 63, 184, 305 and sld IFIYW-2 before IFIYW-7.
- `order:power` (for #141): a card with no power counts as below every power. `(t:pest or !"Lightning Bolt") order:power` lists Lightning Bolt first, `direction:desc` last.
- Several: the last counts, with no warning, as with `prefer:`. `order:cmc order:name` is name order, `order:name order:cmc` mana value order; `direction:desc direction:asc` A to Z, `direction:asc direction:desc` Z to A. An ignored one counts for nothing: `order:cmc order:foo` is mana value order, `direction:desc direction:foo` Z to A, each with foo's warning.
- `-order:cmc` is `order:cmc`, and `-direction:desc` `direction:desc`, with no warning. `order:CMC` and `sort:cmc` work, and `order:mv`, `order:MV` and `order:manavalue` are `order:cmc` (`t:pest` lists Signal Pest, Teacher's Pest, then the 3s; `order:m` is ignored as unknown).
- Bad values: `order:foo` and `order:/cmc/` are ignored with "Unknown order choice “foo” was ignored", `direction:foo` with "Unknown direction choice “foo” was ignored"; `order=cmc` and `direction=desc` with "Invalid expression “order=cmc” was ignored. Unknown keyword “order”." (and “direction”); `order>cmc`, `direction>asc`, `order:` and `direction:` (no value) find nothing, with no warning.
- Alone: `order:cmc`, `direction:desc`, `order:cmc direction:desc`, `-order:cmc` and `dir:desc` are refused with "All of your terms were ignored.".
- In an `or`: `t:pest or order:cmc` gives every paper card (33,357), as `unique:` and `prefer:` do there.
- Ours: `t:pest order:cmc`, `order:cmc direction:desc` and `order:released` as Scryfall's; `t:pest unique:prints order:released` and `!"Lightning Bolt" unique:prints order:released direction:asc` as Scryfall's but the same-day sets (psos 176p after sos 176, pstx 148s after stx, 4bb before 4ed); `game:paper order:cmc direction:desc` the same first ten (Draco by plst PLS-131, our pick); `(!"Lightning Bolt" or !"Teacher's Pest") order:released direction:asc` as Scryfall's, Lightning Bolt last by plst CLB-187 (our pick); with `prefer:oldest` Lightning Bolt lea 161 first, then Emeritus (sos 113) before Teacher's Pest, where Scryfall's pick shows sos 332 after it. `order:cmc` alone refused (empty); `t:pest order:foo`, `order=cmc` and `order:name order:cmc` 8 cards and 1 ignored. Timing (`--each`, nothing else running), with every shop's stock (no `--place`, 88,461 stock lines; Nov 2, #48 review): `t:creature order:released include:unstocked` 0.90 s, `t:creature order:cmc direction:desc include:unstocked` 0.88 s, with `unique:prints` 0.96 s and 0.92 s, `t:creature include:unstocked` 0.97 s; `game:paper order:cmc direction:desc include:unstocked unique:prints` 1.48 s (100,005 printings), `game:paper order:released include:unstocked` 1.42 s. (#140's own timings, 0.90–1.41 s, were taken with `--place 0,0 --miles 1`, an area with no shops.) `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused.
- **What we do (#140):** `order:name`, `order:cmc` (`mv`, `manavalue`; #48 review) and `order:released` sort every result before the page is cut, in Scryfall's direction for each (name and mana value lowest first, release date newest first) unless `direction:asc` or `direction:desc` (`dir:`) says otherwise; `direction:` alone turns the name order. Then name order, A to Z whatever the direction; then, with `unique:prints`, one card's printings as before (#138). `order:cmc` reads the mana value (a reversible card's front side's); `order:released` the shown printing's date, or with `unique:prints` each printing's own, then for printings released the same day set code and collector number, in the direction. A collector number sorts as Scryfall's do, in `order:released` and `order:set`, in a card's same-day printings with `unique:prints`, and in the representative printing's pick (#164): by all its digits as one number, then, for the same digits, with each character but a letter, digit or hyphen read as a space, so a symbol comes before a letter, then as written, byte by byte (`COLLECTOR_NUMBER_ORDER`, `src/db/search/collector-numbers.ts`), so the order is the same whatever the database's collation. Ours, Nov 3: `t:goblin order:released prefer:newest` the same ten printings as Scryfall's in its order; `s:plst date=2026-10-19 unique:prints order:released direction:asc` the same 175 printings on page 1 in Scryfall's order; `!"Lightning Bolt" unique:prints` slz 63, 184, 305; `!Blaze s:por unique:prints order:set lang:any` and `order:released direction:asc` por 118, 118†, 118†s, 118s (4 printings; Scryfall's 9 list the languages). In the full card database 5,995 groups of a set's same-day printings share their digits; byte order alone (`COLLATE "C"`) puts 11 of them (28 printings, such as por 118s before 118†) in another order than the en_US collation, which gives Scryfall's in the cases measured; ours gives en_US's order in all 5,995. The symbol-order test (`test/search-order.test.ts`, por 118, 118†, 118†s, 118s) runs on PGlite, whose collation is C, and on Postgres, en_US here and in CI, so it pins the same order under both collations. The pick: of a card's printings tied on everything up to the set, the lowest number now stands for the card (inr 9, not inr 333), which changes the printing 66 cards are shown by without `include:extras` (36 in inr); of 23 of them checked on Scryfall, 18 now show Scryfall's printing (Angelic Purge inr 9, Come Back Wrong dsk 86, Teferi, Master of Time m21 75, Delver of Secrets inr 60, …) and 5 a printing Scryfall shows neither before nor now (Braid of Fire sld 729, Scryfall csp 78). A result without a value comes last in either direction; none of these three orders has one without. `ORDERS` in `src/db/search/order.ts` holds each value's keys and direction, and `orderColumns` there what they read of a printing beyond `matching`'s columns. Both words match no printing and are taken out of the search wherever they sit, with a minus sign or without; alone they are refused as an empty search; inside brackets they refuse it (#135). Several: the last counts, the ones before it ignored with "a later order: replaces it" (kind `replaced`). A bad value, another comparison, a pattern and no value are ignored with a warning.
- **Not followed:**
  - Printings released the same day go by set code, A to Z; Scryfall's order of sets there has no rule we could find (above).
  - Several `order:` or `direction:`: each one before the last is ignored with a warning, where Scryfall says nothing; `order>cmc`, `direction>asc` and no value are ignored with a warning, where Scryfall finds nothing (Ronny, Nov 1, 2026).
  - In an `or`, `order:` and `direction:` are taken out, as `unique:` is, not read as true: `t:pest or order:cmc` gives the 8 Pests.
  - The shown printing is our pick (decision 69), so `order:released` without `unique:prints` sorts some cards by another date than Scryfall's.

**order:power, order:toughness and order:edhrec** (#141; all measured Nov 2, 2026, with `npm run scryfall:search`, `game:paper` written into each query; ours from the full card database, loaded from Scryfall's Nov 2 card file, with `--place 0,0 --miles 1` and `include:unstocked`):

- `order:power`: lowest first, by the number the stat words read (`statNumber` in `src/db/schema.ts`): `*`, `?` and `*²` count as 0, `1+*` as 1, `2+*` as 2, `.5` and `1.5` as written, `-1` below 0, `∞` above every number. `(!Tarmogoyf or !"Spinal Parasite" or !"Infinity Elemental" or !"Little Girl" or !"Allosaurus Rider" or !"Angry Mob" or !Memnite or !"Grizzly Bears" or !Ornithopter or !"Lightning Bolt" or !"Nighthawk Scavenger" or !Mortivore or !"S.N.O.T." or !Cardpecker or !Shellephant) order:power` (16 cards) lists Lightning Bolt (no power), Spinal Parasite (-1), Mortivore, Ornithopter, Shellephant, S.N.O.T. and Tarmogoyf (0, A to Z), Little Girl (.5), Allosaurus Rider, Memnite and Nighthawk Scavenger (1), Cardpecker (1.5), Angry Mob, Emeritus of Conflict // Lightning Bolt and Grizzly Bears (2), Infinity Elemental. `direction:desc` is the reverse but for ties, still A to Z: Infinity Elemental first, Lightning Bolt last.
- A card with no power counts as below every power: first ascending, last descending, the cards with none A to Z both ways. A two-faced card goes by its front face, or the card's own power when it has one (Bonecrusher Giant, 4): `(!"Westvale Abbey" or !"Delver of Secrets" or !"Grizzly Bears" or !"Lightning Bolt" or !"Bonecrusher Giant" or !Memnite or !"Gisela, the Broken Blade" or !"Brisela, Voice of Nightmares" or !"Fire // Ice" or !"Sol Ring") order:power` lists Fire // Ice, Lightning Bolt, Sol Ring and Westvale Abbey (a land in front, Ormendahl's 9 on the back), then Delver of Secrets (front 1, back 3) and Memnite, Emeritus and Grizzly Bears, Bonecrusher Giant and Gisela, then Brisela (9). `direction:desc` starts Brisela and ends Fire // Ice, Lightning Bolt, Sol Ring, Westvale Abbey. `order:toughness` lists the same 11 in the same order.
- `order:toughness`: the same rule. `(!Tarmogoyf or !"Spinal Parasite" or !"Little Girl" or !Mortivore or !"Fraction Jackson" or !"Chimney Goyf" or !Shapeshifter or !Memnite or !"Grizzly Bears" or !Ornithopter or !"Lightning Bolt" or !"Infinity Elemental" or !"Nighthawk Scavenger" or !"Angry Mob" or !Shellephant) order:toughness` (15 cards; Chimney Goyf isn't a paper card) lists Lightning Bolt, Spinal Parasite (-1), Mortivore and Shellephant (0), Little Girl (.5), Memnite and Tarmogoyf (1, its `1+*`), Fraction Jackson (1.5), Angry Mob, Emeritus, Grizzly Bears and Ornithopter (2), Nighthawk Scavenger (3), Infinity Elemental (5), Shapeshifter (`7-*`, 7). `direction:desc` the reverse, ties A to Z, Lightning Bolt last.
- `order:edhrec`: lowest rank first, and a card with no rank counts as above every rank: last ascending, first descending, A to Z both ways. `(!"Sol Ring" or !"Command Tower" or !"Arcane Signet" or !Plains or !Island or !"Lightning Bolt" or !Memnite or !Cardpecker or !"Little Girl" or !"Grizzly Bears") order:edhrec` (11 cards) lists Sol Ring (1), Command Tower (2), Arcane Signet (3), Lightning Bolt, Memnite, Emeritus, Grizzly Bears, then the unranked Cardpecker, Island, Little Girl and Plains; `direction:asc` the same; `direction:desc` starts Cardpecker, Island, Little Girl, Plains, then Grizzly Bears up to Sol Ring.
- All three are lowest first without `direction:` (the API's `auto`). Ties in name order: `t:pest order:power` lists Signal Pest (0), Gorma and Teacher's Pest (1), Overgrown Pest and Pest Mascot (2), Blech and Blex (3), Shopkeeper's Bane (4); `t:pest order:toughness` Gorma, Signal Pest and Teacher's Pest (1), Blex, Overgrown Pest and Shopkeeper's Bane (2), Pest Mascot (3), Blech (4).
- Spellings: `order:pow` and `order:POW` are `order:power`, `order:tou` `order:toughness`; `order:powe`, `order:edh` and `order:edhrecrank` are ignored with "Unknown order choice “powe” was ignored" (and so on). `-order:power` is `order:power`. (`order:mv` is `order:cmc` there too; built in the #48 review, under "order: and direction:".)
- Larger: `game:paper order:power direction:desc` (33,357 cards) starts Infinity Elemental, B.F.M., Dawnsire, Sunstar Dreadnought, Yargle and Multani, Impervious Greatwurm, Emrakul, the Aeons Torn, Worldspine Wurm, Death's Shadow, Emrakul, the Promised End, Krosan Cloudscraper, The Last Ride, Ancient Stone Idol; `t:goblin order:toughness direction:desc` (547) Akki Battle Squad, Bolg, Erebor's Reckoning, Goblin Goon, Gutsplitter Gang, Boggart Mob, Bolg of the North, Champion of the Weird, Daretti, Rocketeer Engineer, Goblin Machinist, Goblin Psychopath, Lightning-Rig Crew, Mizzix, Replica Rider; `t:creature order:edhrec` (18,576) Birds of Paradise, Solemn Simulacrum, Llanowar Elves, Esper Sentinel, Elvish Mystic, Sakura-Tribe Elder, Eternal Witness, Roaming Throne, Blood Artist, Delighted Halfling, Tireless Provisioner, Storm-Kiln Artist; `t:pest unique:prints order:edhrec direction:desc` (14 printings) Overgrown Pest, Shopkeeper's Bane, Pest Mascot, Blex's three, Gorma, Blech's three, Signal Pest's.
- Ours: every search above in the same order as Scryfall's, the cards with no value where Scryfall puts them; `game:paper order:power direction:desc` 33,358 cards (one more than Scryfall's paper cards, a gap in what `game:paper` finds, not in the order) with the same first twelve, `t:goblin order:toughness direction:desc` 547, `t:creature order:edhrec` 18,576 and `t:pest unique:prints order:edhrec direction:desc` 14 with the same first twelve. In our database every card's printings agree on the EDHREC rank and on the power read. Timing (`--each`, nothing else running), with every shop's stock (no `--place`, 88,461 stock lines; Nov 2, #48 review): `game:paper order:power direction:desc include:unstocked` 1.43 s, `game:paper order:toughness include:unstocked` 1.40 s, `game:paper order:edhrec include:unstocked unique:prints` 1.48 s (100,005 printings), `t:creature order:edhrec direction:desc include:unstocked` 0.95 s, `t:creature include:unstocked` 0.97 s. (#141's own, 0.56–0.84 s, were with `--place 0,0 --miles 1`, no shops.) `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused.
- **What we do (#141):** `order:power` (`pow`), `order:toughness` (`tou`) and `order:edhrec`, lowest first unless `direction:desc` says otherwise, ties in name order as for `order:cmc`. Power and toughness are the card's own, else its front face's (`face_power` and `face_toughness`, read as the stat words read them); the rank is the printing's `edhrec_rank`. Each `ORDERS` entry in `src/db/search/order.ts` may say where a result without a value goes (`missing`): `last` in either direction when it says nothing (`name`, `cmc` and `released`, which have no result without one), `lowest` (power and toughness: first ascending, last descending) or `highest` (EDHREC rank: last ascending, first descending).

**order:rarity, order:set and order:artist** (#142; all measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query; ours from the full card database, loaded from Scryfall's Nov 2 card file, with `--place 0,0 --miles 1` and `include:unstocked`):

- `order:rarity`: highest first (the API's `auto`), in `r:`'s order (under "Rarity and EDHREC rank"). `t:pest order:rarity` lists the mythics Blex and Gorma, Blech (rare), Signal Pest (shown by mbs 131, uncommon) and Teacher's Pest, then the commons Overgrown Pest, Pest Mascot and Shopkeeper's Bane; `direction:asc` the commons first, then Signal Pest, Teacher's Pest, Blech, Blex, Gorma: ties A to Z in either direction. `!"Akroma, Angel of Wrath" unique:prints order:rarity` lists its 7 mythics, then tsb 1 (special), then lgn 1 (rare); `direction:asc` lgn, tsb, then the mythics in the same order as before, not reversed. With `unique:prints` each printing goes by its own rarity: `t:pest unique:prints order:rarity` puts Signal Pest dci 66 (rare) after Blech's three, and its mbs 131 and plst MBS-131 among the uncommons.
- `order:set`: by set code, A to Z, not by release date or set name: `t:pest order:set` lists mbs, mom, soc, sos (159, 176, 209, 238), stx; `direction:asc` the same, `direction:desc` the exact reverse. `!"Lightning Bolt" unique:prints order:set` lists 2ed, 2x2 (117, 361), 3ed, 4bb, 4ed, a25, … fbb between e01 and fca, … sum, tle; `direction:desc` the exact reverse, collector numbers too.
- In one set, collector numbers by all their digits read as one number, then as written: sld IFIYW-2 and IFIYW-7 come before sld 83 to 86, 675, 901, 1638, 1638★, 1743; plst E01-54, CLB-187, PF19-1, A25-141 (154, 187, 191, 25141, not their first run of digits, 1, 187, 19, 25); `s:plst unique:prints order:set` starts with the 1s in the order written (ARB-1, BBD-1, CSP-1, … TAFR-1, TBLC-1, TGRN-1, THB-1). `direction:desc` puts 1638★ before 1638.
- `order:artist`: by the printing's artist, A to Z by first name: `t:pest order:artist` lists Brian Valeza (Gorma), Eelis Kyttanen, Ekaterina Burmak, Filipe Pagliuso's two (Pest Mascot, Shopkeeper's Bane), Ilse Gort, Mark Zug, Stephanie Cheung; `direction:desc` the reverse, Filipe Pagliuso's two still A to Z.
- The artist goes as `a:` reads it, ignoring capitals, accents, spaces and punctuation: Alan Pollack (ala 52) before Al Davidson (mir 79), Ângelo Bortolini (otj 184) before Anna Steinbauer (znr 89), jD (som 111) between Ilse Gort and Mark Zug, rk post (neo 104) between Mark Zug and Stephanie Cheung.
- A two-faced printing goes by the whole artist Scryfall names for it, not the front face's: `a:"clint lockwood" unique:prints order:artist` lists his 31 printings A to Z, then Ojer Kaslem (alci 58, lci 318) by Clint Lockwood & Eddie Mendoza, Ojer Taq (& Josu Hernaiz), then Aclazotz, Ojer Axonil and Ojer Pakpatiq (& Viko Menezes).
- A printing with no artist comes first, and last with `direction:desc`: `(t:pest or (s:sld cn:256)) unique:prints order:artist` starts Bin Chicken (unk RB05c) and Swamp (sld 256), both with no artist, and ends with them, still A to Z, with `direction:desc`.
- Ours: `t:pest order:rarity` and `direction:asc`, `t:pest unique:prints order:set direction:desc`, `!"Lightning Bolt" unique:prints order:set` (all 64), `a:"clint lockwood" unique:prints order:artist include:extras` (all 39), `t:pest order:artist direction:desc` and the artist cases above as Scryfall's, but for the shown printing (Signal Pest by plst MBS-131, our pick: after mom with `order:set`) and one card's printings among themselves (Akroma's mythics plst, sld, c20, …, where Scryfall's go c20, a25, dvd, …; Luck Bobblehead pip 135, 1063, 663, where Scryfall's go 135, 663, 1063), which follow #138's default pick order. Timing (`--each`), with every shop's stock (no `--place`, 88,461 stock lines; Nov 2, #48 review): `t:creature include:unstocked` 0.97 s; with `order:rarity` 0.91 s, `order:set` 0.90 s, `order:artist` 0.89 s, `order:artist unique:prints` 0.92 s; `game:paper order:set direction:desc include:unstocked unique:prints` 1.51 s (100,005 printings), `order:artist` there 1.51 s, `game:paper order:rarity include:unstocked` 1.40 s. (#142's own, 0.58–0.80 s, were with `--place 0,0 --miles 1`, no shops.) `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused.
- **What we do (#142):** `order:rarity` sorts by the rarity's place in `r:`'s order (`RARITIES` in `src/db/search/rarities.ts`, shared with `r:`), highest first; `order:set` by set code, then the collector number's digits as one number, then the number as written, A to Z; `order:artist` by `folded_artist`, the artist as `a:` folds it, every face's, empty for none, so a printing with no artist comes first, A to Z. Each by the shown printing, or with `unique:prints` each printing's own, `direction:` turning all its keys; then name order, A to Z, as #140's are. None has a missing value (every printing has a rarity, a set and a folded artist), so where missing values go doesn't arise.
- **Not followed:** the shown printing is our pick (decision 69), so without `unique:prints` some cards sort by another printing's rarity, set or artist than Scryfall's; one card's printings keep #138's order among themselves.

**order:penny and order:spoiled** (#146; all measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query; ours from a copy of the full card database (Scryfall's Nov 2 card file) migrated with the two new lookup columns, with `--place 0,0 --miles 1` and `include:unstocked`; 63,833 printings carry a Penny Dreadful rank and 17,139 a preview date, every printing of a ranked card the same rank):

- `order:penny`: lowest Penny Dreadful rank first (the API's `auto`), and a card with no rank counts as above every rank, as with `order:edhrec`: last ascending, first descending, A to Z both ways. `t:pest order:penny` lists Signal Pest (364), Blech (7610), Blex (8210), Teacher's Pest (9524), then the unranked Gorma, Overgrown Pest, Pest Mascot and Shopkeeper's Bane; `direction:asc` the same; `direction:desc` Gorma, Overgrown Pest, Pest Mascot, Shopkeeper's Bane, then Teacher's Pest, Blex, Blech, Signal Pest. `game:paper order:penny` starts Path to Exile (5), Ponder (6), Counterspell (8), Brainstorm (9), Gitaxian Probe (10), Hymn to Tourach (12), Treasure Cruise, Aether Hub, Lose Focus, Cryptic Command, Hallowed Fountain, Chain Lightning; `direction:desc` starts with the unranked cards A to Z (_____, +2 Mace, 70,000 Light-Years from Home, Aang, Airbending Master, …); `t:creature order:penny` starts Malcolm, Alluring Scoundrel, Deep-Cavern Bat, Novice Inspector, Birds of Paradise.
- Spellings: `order:pd` and `order:PENNY` are `order:penny`, `-order:penny` is `order:penny`; `order:pennyrank` is ignored with "Unknown order choice “pennyrank” was ignored".
- `order:spoiled`: newest first (the API's `auto`), `direction:asc` the exact reverse. Scryfall sorts by a date of its own that it doesn't publish: not the preview date alone (only 15 of Lightning Bolt's 64 paper printings have one, yet all 64 are spread through the order), nor the release date (`t:pest order:spoiled` lists Shopkeeper's Bane, Blech (previewed 2026-04-09), Teacher's Pest, Gorma, Pest Mascot: four printings with no preview released 2026-04-24 on either side of Blech). It looks like the day Scryfall added the printing: `game:paper order:spoiled direction:asc` starts _____, Abandoned Outpost, Abandon Hope, Abandon Reason, Abattoir Ghoul, A to Z, cards all sharing one oldest date; `game:paper order:spoiled` starts Star Trek cards (trk, released 2026-11-13) A to Z, Collation Trimatrix, Combadge, Dominion Assault Force; `!"Lightning Bolt" unique:prints order:spoiled` puts p09 146 (2009) between sld 901 (2023) and gn3 83 (2022), plst CLB-187 (released 2026-10-19) between slz 63 (previewed 2026-08-26) and msc 806 (2026-06-26), and ends lea 161, pd2 17, p10 1, btd 41, ath 43, jgp 1. Previewed printings keep their preview dates' order among the rest: sld 1743 (previewed 2024-10-18, released 2024-11-04) before sld 1822 (released 2024-10-14), sos 332 (previewed 2026-04-03) after sos 113 (released 2026-04-24, no preview).
- Of the 2,016 pairs of Lightning Bolt's 64 printings, the preview date else the release date puts 1,909 in Scryfall's order (90 the other way, 17 tied); the release date alone 1,903; the preview date with the rest last only 609.
- Spellings: `order:SPOILED` is `order:spoiled`; `order:spoil` and `order:preview` are ignored with "Unknown order choice".
- Ours: `t:pest order:penny`, `direction:desc`, `order:pd`, `game:paper order:penny` and `direction:desc`, and `t:creature order:penny` as Scryfall's (the first twelve; `game:paper` 33,358 cards to Scryfall's 33,357, the known `game:paper` gap). `t:pest order:spoiled` lists Gorma, Pest Mascot, Shopkeeper's Bane, Teacher's Pest (all 2026-04-24, no preview), Blech (sos 176, previewed 2026-04-09), Signal Pest (plst MBS-131, our pick), Overgrown Pest (previewed 2023-04-04), Blex; `game:paper order:spoiled` starts Jean-Luc Picard, Luminary (pspl 14, released 2027-01-09), then the trk and trc cards, A to Z. `t:pest order:pennyrank` and `t:pest order=penny` ignored with a warning, `order:penny` alone refused (empty). Timing (`--each`, nothing else running), with every shop's stock (no `--place`): `t:creature include:unstocked` 0.98 s; with `order:penny` 0.92 s, `order:spoiled` 0.95 s, `order:spoiled unique:prints` 0.95 s; `game:paper order:penny include:unstocked` 1.46 s, `direction:desc` 1.44 s, `game:paper order:spoiled include:unstocked` 1.44 s, `game:paper order:spoiled direction:asc include:unstocked unique:prints` 1.56 s (100,005 printings). `npm run search -- --every-word`: 280 searches, 0 slow, 0 refused.
- **What we do (#146):** two lookup columns on printings, generated from the stored Scryfall object (decision 52): `penny_rank` (`penny_rank`, an integer) and `previewed_at` (`preview.previewed_at`, a day), each null when Scryfall gives none; the shape check takes the rank as a 32-bit integer and the preview date as a day, as `released_at` is. `order:penny` (`pd`) sorts by the shown printing's rank, lowest first, a card with no rank above every rank (`missing: "highest"`, as `order:edhrec`); `order:spoiled` by the shown printing's preview date, else its release date, newest first. With `unique:prints` each printing by its own. Then name order, as every order (#140).
- **Not followed:**
  - `order:spoiled` uses the release date for a printing with no preview date, where Scryfall uses a date of its own it doesn't publish, so cards from one set and old printings land in a different order (Scryfall's oldest are A to Z on one date; ours go by release date).
  - The shown printing is our pick (decision 69), so without `unique:prints` some cards sort by another printing's date than Scryfall's (Signal Pest by plst MBS-131). Every printing of a card has the same penny rank, so `order:penny` isn't affected.

**order:usd and order:shopprice** (#145; all measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query, and Scryfall's prices read from its API with curl; ours from the full card database (Scryfall's Nov 2 card file), with `--place 0,0 --miles 1` and `include:unstocked` unless it says otherwise):

- `order:usd`: dearest first (the API's `auto`), `direction:asc` the exact reverse. `t:pest order:usd` lists Blex (stx 148, $5.95), Gorma ($1.52), Blech (sos 176, $0.39), Signal Pest (mbs 131, $0.34), Teacher's Pest ($0.23), Pest Mascot ($0.22), Shopkeeper's Bane ($0.19), Overgrown Pest ($0.07); `direction:desc` the same. Each printing's price as `usd` reads it, the nonfoil, else the foil: `!"Counterspell" unique:prints order:usd` (64 printings) starts leb 55 ($919.92), sld SCTLR ($900), sld 7117, sld 7010 (foil only, $187.60), 7ed 67★ (foil only); mmq 69 goes by its $3.26 nonfoil, not its $151.35 foil.
- A printing with no price counts as below every price: last descending, first with `direction:asc`, where the API docs say "null last". `!"Counterspell" unique:prints order:usd` ends fca 4 ($1.76), sum 54, lea 54 (no `usd`, `usd_foil` or `usd_etched` on Scryfall), and `direction:asc` starts sum 54, lea 54, fca 4: the two unpriced ones in the same order both ways.
- Without `prefer:`, each card is shown by its cheapest printing, as with `prefer:usd-low`, in either direction: `(!"Counterspell" or !"Lightning Bolt" or !"Sol Ring" or !"Brainstorm" or !"Dark Ritual" or !"Swords to Plowshares" or !"Black Lotus" or !"Llanowar Elves") order:usd` (11 cards) shows Counterspell by fca 4, Lightning Bolt by sum 162, Sol Ring by fic 357, Dark Ritual by slz 159, Swords to Plowshares by frc 37, where the same search without `order:usd` shows dsc 114, msc 806, trc 499, msc 793, trc 429; with `prefer:usd-low` the same 11 in the same order. It lists Emeritus of Conflict, Emeritus of Truce, Counterspell, Swords to Plowshares, Sol Ring, Harmonized Trio, Brainstorm, Dark Ritual, Llanowar Elves, Lightning Bolt, Black Lotus (2ed 233, no price); `direction:asc` the reverse, but Dark Ritual and Llanowar Elves, tied, still in name order.
- With a `prefer:`, by the printing it shows: `prefer:usd-high` starts Sol Ring (ltc 410z), Swords to Plowshares (sld 713), Llanowar Elves (fdn 439), Counterspell (leb 55); `prefer:oldest` starts Sol Ring (lea 269), Swords to Plowshares, Lightning Bolt, Dark Ritual, Llanowar Elves (all lea) and ends Black Lotus and Counterspell (lea 232 and lea 54, no price). `!"Counterspell" order:usd prefer:best` shows dsc 114, the default pick, not fca 4.
- Spellings: `order:USD`, `sort:usd` and `-order:usd` are `order:usd`; `order:price` and `order:shopprice` are ignored with "Unknown order choice “price” was ignored" (our `shopprice` is our own word, decision 68, with no Scryfall order to compare).
- Ours: `t:pest order:usd` as Scryfall's, every card by the same printing. The 11 cards in the same order but for two gaps in our price data, not in the order: Dark Ritual first by usg 127 ($3.68), as our prices have none for slz 159, Scryfall's pick; Lightning Bolt by fca 40, as sum 162 has no price in ours (as under "prefer:usd-low, usd-high and cheapest:usd"). With `prefer:oldest` the same but Emeritus of Conflict by sos 113 (our pick) after Brainstorm (ice 61), where Scryfall's sos 332 comes before. `!"Counterspell" unique:prints order:usd direction:asc` starts sum 54 and lea 54 as Scryfall's, then pmei 2021-1, 4bb 65 and fbb 54, which have no price in our data (Scryfall's $27.99 and $54.98 for fbb 54 and 4bb 65), then fca 4, cmm 630, dmr 281, fdc 61 as Scryfall's. `order:shopprice` with the development stock (every shop, no `--place`): `!"Lightning Bolt" or !"Counterspell" or !"Sol Ring" or t:pest order:shopprice` lists Overgrown Pest ($0.08), Teacher's Pest ($0.28), Blech and Signal Pest ($0.39 each, name order), Lightning Bolt ($0.67), Sol Ring ($1.33), Gorma ($1.71), Counterspell ($2.44), Emeritus of Conflict ($2.84), Blex ($6.69), each the lowest of its shops' prices. Timing (`--each`, nothing else running), with every shop's stock (no `--place`): `t:creature order:usd include:unstocked` 1.10 s, `t:creature order:shopprice include:unstocked` 0.93 s, `t:creature include:unstocked` 0.91 s, `t:creature order:shopprice` (in stock only, 14,017 cards) 0.94 s; `game:paper order:usd include:unstocked` 1.70 s, with `unique:prints` 1.89 s (100,005 printings), `game:paper order:shopprice include:unstocked` 1.52 s, with `unique:prints` 1.61 s. `npm run search -- --every-word`: 285 searches, 0 slow, 0 refused (`order:usd` 1.70 s, `order:shopprice` 1.52 s on `game:paper include:unstocked`).
- **What we do (#145):** `order:usd` sorts by the shown printing's market price as `usd` reads it (`printingMarketPrice`: nonfoil, else foil, else etched), or with `unique:prints` each printing's own, dearest first, a result with no market price below every one (`missing: "lowest"`); without a `prefer:`, each card is shown as `prefer:usd-low` shows it, its cheapest matching printing after the fitting copy step (`pick` on its `ORDERS` entry in `src/db/search/order.ts`; decision 69). `order:shopprice` sorts by the result's lowest fitting shop price, the lowest of its shops' prices as the result lists them (copies that fit the search, at counted shops in the search area), cheapest first, a result with no fitting copy, or none with a shop price, last in either direction. Then name order, as every order (#140). Each price is looked up for the results kept, only when the search sorts by it (`lookup` on the `ORDERS` entry, a column of the engine's `kept` part), so other searches don't pay for it.
- **Not followed:**
  - The ticket's "cards with no price come last" for `order:usd`: they go below every price, last descending (the default) and first with `direction:asc`, as on Scryfall.
  - The ticket's "sorts by the shown printing's market price" left the shown printing as the default pick; without `prefer:`, ours shows the cheapest printing, as Scryfall's does.
  - `order:shopprice` is cheapest first, our own choice for "find the cheapest local copy" (decision 68); it doesn't change which printing is shown, so a card can sort by a cheaper copy of another printing than the one shown (its shops list that price).

**order:imageupdated** (#147; measured Nov 2, 2026, with `npm run scryfall:search --printings`, `game:paper` written into each query, and with curl on api.scryfall.com and scryfall.com, sending our User-Agent and an Accept header):

- The syntax guide lists `order:imageupdated` among the orders [syn], but Scryfall's search doesn't know it: `t:pest order:imageupdated`, `direction:asc` and `direction:desc` each give the 8 Pests in name order with "Unknown order choice “imageup...” was ignored" (it shortens any long value: `order:abcdefghijkl` gives “abcdefg...”); `sort:imageupdated`, `order:imageupdate`, `order:image_updated`, `order:image` and `order:updated` are unknown the same way; `!"Lightning Bolt" unique:prints order:imageupdated` is name order then Scryfall's own order of one card's printings. scryfall.com's search page answers `t:pest game:paper order:imageupdated` with the same warning, and its sort menu has no such choice.
- The API's `order=imageupdated` parameter (not the search text) does sort by `image_updated_at`, newest first: `t:pest game:paper` lists Signal Pest (mbs 131, 2026-07-13T11:16:03Z), Blex, Overgrown Pest, Gorma, Shopkeeper's Bane, Blech, Pest Mascot, Teacher's Pest (sos 238, 00:47:06Z), each step older; `dir=asc` the exact reverse; `!"Lightning Bolt" game:paper` with `unique=prints` gives all 64 printings, every step older or the same time (2 ties), slc 83 (2026-10-16T13:13:48Z) first. The times match the `image_updated_at` we store, on every printing (110,851; `YYYY-MM-DDTHH:MM:SSZ`).
- Ours (full card database): `t:pest order:imageupdated include:unstocked`, `direction:desc` and `sort:imageupdated` each give the 8 Pests in name order, `order:imageupdated` ignored with 'unknown value "imageupdated" for order:'.
- **What we do (#147):** `order:imageupdated` is an unknown order, ignored with a warning, as on Scryfall's search (Ronny, Oct 30, 2026: a word Scryfall doesn't know stays unknown here too). No lookup column is added.
- **Not followed:** the syntax guide's listing, and the API's `order=imageupdated`: our search reads only the search text (decision 73), where Scryfall doesn't take it. If Scryfall's search starts taking it, it can be built from `image_updated_at` as #146's columns were (a generated timestamp column, a shape check, an `ORDERS` entry, newest first).

**order:color** (#143; all measured Nov 2, 2026, with `npm run scryfall:search`, `game:paper` written into each query; ours from the full card database, loaded from Scryfall's Nov 2 card file, with `--place 0,0 --miles 1` and `include:unstocked`, and timed with every shop's stock):

- Three runs, each in one order of colours: first the cards whose front face isn't a land, by their colours; then the colourless ones by their colour identity; then the lands by their colour identity. The order of colours: white, blue, black, red, green; then two colours WU, UB, BR, RG, GW, WB, UR, BG, RW, GU; three WUB, UBR, BRG, RGW, GWU, WBG, URW, BGU, RWB, GUR; four WUBR, UBRG, BRGW, RGWU, GWUB; five; colourless last. Ties in name order. Lowest place first (the API's `auto`); `direction:asc` the same; `direction:desc` the exact reverse, ties still A to Z.
- Colours: `(!"Swords to Plowshares" or !Counterspell or … or !"Bonecrusher Giant") order:color` (32 cards) lists Emeritus of Truce and Swords to Plowshares (W); Ancestral Vision (colour indicator), Counterspell, Delver of Secrets (U); Dark Ritual; Bonecrusher Giant, Emeritus of Conflict, Lightning Bolt (R); Llanowar Elves; Azorius Charm (WU), Huntmaster of the Fells (RG), Kitchen Finks (GW, hybrid), Fire // Ice (UR, split), Abrupt Decay (BG), Boros Reckoner and Lightning Helix (RW); Esper Charm and Sphinx of the Steel Wind (WUB); Niv-Mizzet Reborn; then Bosh, Iron Golem, Mox Ruby, Golos, Tireless Pilgrim, Memnite, Sol Ring; then Plains, Westvale Abbey, Dryad Arbor, Forest, Breeding Pool, Arid Mesa, Command Tower. One card of each of the 26 colour sets with two or more colours (Dovin's Veto WU, Baleful Strix UB, Terminate BR, Rhythm of the Wild RG, Kutzil GW, Anguished Unmaking WB, Goblin Electromancer UR, Assassin's Trophy BG, Boros Charm RW, Growth Spiral GU, Void Rend WUB, Sauron UBR, Korvold BRG, Annie Joins Up RGW, Chulane GWU, Eerie Ultimatum WBG, Whirlwind of Thought URW, Muldrotha BGU, Ruinous Ultimatum RWB, Temur Ascendancy GUR, Breya WUBR, Yidris UBRG, Saskia BRGW, Aragorn, the Uniter RGWU, Atraxa GWUB, Leyline of the Guildpact) come in exactly that order.
- The card's colours, not its colour identity, for a coloured card: `(!"Lightning Bolt" or !"Orcish Lumberjack" or !"Ancient Grudge" or !"Alesha, Who Smiles at Death" or !"Najeela, the Blade-Blossom" or !"Ashling, the Limitless" or !"Blasphemous Act" or !"Sprouting Goblin") order:color` lists the nine red cards A to Z, whatever their colour identity (RG, RWB, WUBRG); Mosswood Dreadknight (green, colour identity BG from its adventure) sits among the green cards, before Abrupt Decay.
- Colour identity for a colourless card: `(!"Mox Pearl" or !"Mox Sapphire" or … or !"Bosh, Iron Golem") order:color` lists Mox Pearl, Mox Sapphire, Mox Jet, Bosh and Kozilek's Return (devoid) and Mox Ruby (R), Mox Emerald, Azorius Signet and Talisman of Progress (WU), Talisman of Dominance and Rakdos Signet, Golos (five), Memnite, Sol Ring. Elbrus, the Binding Blade and Throne of the Grim Captain (colourless fronts, black backs, colour identity B) sit with Mox Jet, A to Z: Mox Pearl, Elbrus, Mox Jet, Throne, Bosh.
- Lands by colour identity, a coloured land among them: Plains, Island, Swamp, Westvale Abbey (B), Mountain, Dryad Arbor (green) and Forest, the ten shock lands in the guilds' order, the ten three-colour lands in the order above, City of Brass and Command Tower (colourless) last.
- A two-faced card by its front face: Ajani, Nacatl Pariah (W // RW) and Archangel Avacyn (W // R) among the white cards; Bruce Banner (U // RG), Civilized Scholar (U // R) and Curious Homunculus (U // colourless) among the blue; Aetherblade Agent (B // UB) and Cecil, Dark Knight (B // W) among the black; Blex (G // B) among the green. A front that isn't a land puts a card with a land back among its colour (Agadeem's Awakening among the black; Akoum Warrior, Brass's Tunnel-Grinder and Dowsing Device among the red); Westvale Abbey, a land in front, among the lands.
- Larger: `game:paper order:color` (33,357 cards) starts +2 Mace, 70,000 Light-Years from Home, Aang, Airbending Master: the white cards A to Z; `direction:desc` starts Abstergo Entertainment, Abundant Countryside, Access Tunnel: the colourless lands A to Z. `t:pest order:color` lists Blex, Overgrown Pest, Shopkeeper's Bane (G), Blech, Gorma, Pest Mascot, Teacher's Pest (BG), Signal Pest; `direction:desc` Signal Pest, the BG four A to Z, then the G three.
- Spellings: `order:COLOR` is `order:color`, and `-order:color` too; `order:colors`, `order:colour`, `order:ci`, `order:identity` and `order:c` are ignored with "Unknown order choice".
- Ours: every search above in Scryfall's order. `s:clb r:rare order:color` matches Scryfall's first page (175 of 256 cards) name for name, and `s:dmu r>=rare order:color direction:desc` all 85; `game:paper order:color direction:desc` the same first 19 (33,358 cards, the known `game:paper` gap). `t:pest order:colour` and `order=color` ignored with a warning, `order:color` alone refused (empty). Timing (`--each`, nothing else running), with every shop's stock (no `--place`): `t:creature include:unstocked` 0.98–1.00 s, with `order:color` 0.96 s; `game:paper include:unstocked` 1.53 s, with `order:color` 1.54 s, `game:paper order:color direction:desc include:unstocked unique:prints` 1.61 s (100,005 printings). The same two searches without the new column: 0.92–0.99 s and 1.46–1.51 s. With the place looked up only for an `order:color` search (#48 review; two runs before, three after, nothing else running): `t:creature` 0.99 s before, 0.96–0.97 s after; `game:paper include:unstocked` 1.49–1.56 s, 1.44–1.51 s; `t:creature order:color include:unstocked` 0.93–0.95 s, 0.98–1.05 s; `game:paper order:color include:unstocked` 1.48–1.53 s, 1.52–1.53 s; every result of eight `order:color` searches and two without (`unique:prints`, `unique:art`, two-faced cards, `direction:desc`, `prefer:oldest`) in the same order. `npm run search -- --every-word`: 281 searches, 0 slow, 0 refused.
- **What we do (#143):** `order:color` sorts by one place worked out for each result kept, from its printing, and only when the search sorts by colour (`COLOUR_PLACE`, a lookup in `src/db/search/order.ts`, #48 review): a front face that isn't a land and has colours (the card's colours, or the front face's for a card whose faces have their own) by those colours; one that has none by the colour identity, after every coloured card; a front face whose type line has the word Land by the colour identity, after every colourless card. Each by its colours' place in the order above (`COLOUR_ORDER`). With `unique:prints` each printing by its own, which for a card are the same. Then name order, as every order (#140).
- **Not followed:** nothing found.

**unique:prints** (#138; all measured Nov 2, 2026, with `npm run scryfall:search`, `game:paper` written into each query; counts compared as in `docs/agents/search-words.md`, in printings with `unique:prints`; ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall | Ours |
|---|---|---|
| `!"Lightning Bolt" unique:prints` | 64 (71 with digital printings, q20's count) | 64 |
| the same with `include:extras` (`--extras` on Scryfall's side) | 74 | 74 |
| `!"Lightning Bolt" unique:prints usd>100` | 4 | 4 |
| `t:pest unique:prints` | 14 | 14 |
| `t:creature unique:prints` | 48,422 | 48,468; 48,422 with `-is:variation` |
| `game:paper unique:prints` | 99,912 | 100,005; 99,917 with `-is:variation` |

- Every matching printing is a result: `!"Lightning Bolt"` gives 2 cards, `unique:prints` 64 printings, 3 of Emeritus of Conflict // Lightning Bolt and 61 of Lightning Bolt. The 10 more with `include:extras` are 8 memorabilia printings (30a 157 and 454, ced, cei, olgc 2023, ptc et208, gb208 and mj208) and the 2 Strixhaven art-series cards (astx 76 and 76s), hidden by default on both sides. `t:creature` is 18,576 cards either way.
- Aliases: `++` and `unique:printings` are `unique:prints`, and `unique:PRINTS` works; `unique:print`, `unique:printing` and `unique:card` are ignored with "Unknown unique mode “print” was ignored" (and so on). (For #139: `unique:arts` is `unique:art`, 36 printings for `!"Lightning Bolt"`; `unique:artwork` is ignored.)
- `unique:cards` is the default: `!"Lightning Bolt" unique:cards` gives the 2 cards.
- Several: the last counts, with no warning, as with `prefer:`. `unique:prints unique:cards` gives 2, `unique:cards unique:prints` 64; `unique:prints unique:foo` 64, with foo's warning.
- `-unique:prints` is `unique:prints` (64), with no warning.
- Bad values: `unique:foo` and `unique:/prints/` are ignored with "Unknown unique mode “foo” was ignored"; `unique=prints` with "Invalid expression “unique=prints” was ignored. Unknown keyword “unique”."; `unique>prints` and `unique:` (no value) find nothing, with no warning.
- Alone: `unique:prints`, `++`, `unique:cards` and `unique:prints include:extras` are refused with "All of your terms were ignored.", as `prefer:` alone is.
- In an `or`: `t:pest or unique:prints` gives every paper printing (99,914), and `t:pest or unique:cards` and `t:pest or prefer:oldest` every paper card (33,357): Scryfall reads the option as true there. `t:pest unique:prints` gives the 14.
- The order: by name, then one card's printings in Scryfall's own pick's order, the same with `prefer:oldest` or `prefer:newest`. `!"Lightning Bolt"` lists msc 806 (the printing it shows without `unique:`), then clu 141, 2x2 117, clb 187, jmp 342, a25 141, e01 54, mm2 122, m11 149, m10 146, 4ed, sum, 3ed, 2ed, leb and lea 161, newest first; then the rest newest first, from slc 83 (2026-11-02) and plst CLB-187 down to 4bb 208 (Spanish) and fbb 162 (French); printings released the same day by collector number as a number (slz 63, 184, 305; sld 83 to 86; sta 42 before the Japanese sta 105). The first group isn't `is:default` (plst CLB-187, Scryfall's `is:default prefer:newest` printing, is in the second) nor `is:booster` (e01 and msc are in the first, plst in the second): no rule found.
- Ours on the full card database (`npm run search --place 0,0 --miles 1`, so no shop counts, with `include:unstocked`): the counts above. `++`, `unique:printings` and `-unique:prints` 64; `unique:prints unique:cards` 2 and `unique:cards unique:prints` 64, each with 1 ignored; `unique:foo`, `unique=prints` and `unique>prints` 2 cards and 1 ignored; `unique:prints` alone refused (empty). `!"Lightning Bolt" unique:prints` lists Emeritus of Conflict's sos 113, psos 113p and sos 332 as Scryfall does, then Lightning Bolt's plst CLB-187 (our default pick), fdc 163, msc 806 and the other default printings newest first, down to lea 161, then slc 83 and the rest. Timing there, with no shops: `t:creature unique:prints` 0.53 s (0.55 without `unique:`), `game:paper unique:prints` 0.67 s, `!"Lightning Bolt" unique:prints` 0.19 s. Timing with every shop's stock (no `--place`, 88,461 stock lines; Nov 2, #48 review): `t:creature unique:prints` 0.93 s, with `include:unstocked` 0.94 s (`t:creature` 0.90 s), `game:paper unique:prints` 1.44 s, with `include:unstocked` 1.49 s, `!"Lightning Bolt" unique:prints` 0.13 s. `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused (the slowest `new:artist`, 1.67 s; 1.79 s in the review).
- **What we do (#138):** with `unique:prints` each matching printing is a result of its own: its shops are those with a fitting copy of that printing, it is in stock when one has, and the total and the left-out count are in printings. Results stay in name order; one card's printings come in the default pick's order (decision 69), whatever `prefer:` says, as Scryfall's come in its own pick's order: a printing a shop has a fitting copy of first, then released before previews, English, `is:default`, newest, set code and collector number (`RESULT_ORDER` in `src/db/search/engine.ts`). `RESULT_KEYS` there says what one result stands for, by `unique:` value. `unique:` matches no printing itself and is taken out of the search wherever it sits, with a minus sign or without, as `prefer:` is; alone it is refused as an empty search; inside brackets it refuses the search (#135). Several: the last counts, and the ones before it are ignored with "a later unique: replaces it" (kind `replaced`), as with `prefer:`. A bad value, another comparison, a pattern and no value are ignored with a warning.
- **Not followed:**
  - The 46 `t:creature` printings and 88 `game:paper` printings more are our 92 variations, which Scryfall leaves out unless asked (`is:variation`: 46 creatures on both sides); the 5 left in `game:paper` were Secret Lair's sticker sheets, which Scryfall hides as funny ("Extras"), and we hide too since #158: `game:paper unique:prints -is:variation` gives 99,912 on both sides (Nov 2).
  - One card's printings: our default pick's order, not Scryfall's (decision 69), so Lightning Bolt starts with plst CLB-187, not msc 806; printings released the same day go by collector number as text (slz 184, 305, 63), not as a number.
  - Several `unique:`: each one before the last is ignored with a warning, where Scryfall says nothing; `unique>prints` and `unique:` are ignored with a warning, where Scryfall finds nothing (Ronny, Nov 1, 2026).
  - In an `or`, `unique:` (and `prefer:`) is taken out, as `include:` is, not read as true: `t:pest or unique:prints` gives the 14 Pest printings.

**unique:art** (#139; all measured Nov 2, 2026, with `npm run scryfall:search`, `game:paper` written into each query; counts compared as in `docs/agents/search-words.md`, in artworks with `unique:art`; ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall | Ours |
|---|---|---|
| `!"Lightning Bolt" unique:art` | 36 (of 64 printings) | 36 |
| `!"Lightning Bolt" unique:art usd>100` | 2 (of 4 printings) | 2 |
| `t:pest unique:art` | 15 | 15 |
| `t:creature unique:art` | 25,915 | 25,921; 25,913 with `-is:variation` |
| `game:paper unique:art` | 54,524 | 54,528; 54,515 with `-is:variation` |
| `(!"Woodland Liege" or !Beasts) unique:art` | 1 | 1 |
| `!"Legion's Landing" unique:art` | 2 (of 4 printings) | 2 |
| `!"Huatli, Poet of Unity" unique:art` | 4 | 4 |
| `(s:tust or s:tsoi) t:spirit unique:art` | 2 | 2 |
| `!Whiteout unique:art` | 2 | 2 |
| `!Punchcard unique:art` | 3 (of 13 printings) | 3 |
| `(!Whiteout or !Punchcard) unique:art` | 4 | 4 |
| `not:illustration unique:art` | 1 (of 764 printings) | 1 |
| `!"Reality Ripple" unique:art` | 1 | 2 |

- One result per artwork, whatever the card: Woodland Liege (j25 27) and the Beasts front card (fj25 37) share a picture and give 1 result, Woodland Liege's.
- A two-faced printing's artwork is every face's: Legion's Landing's xln 22, pxln 22s and plst XLN-22 share both pictures, and pxtc 22 has a back of its own, so 2 results. Huatli's art-series card (alci 27) shares lci 189's front but not its back, so 4. Lightning Bolt's art-series astx 76 (two pictures) is a result of its own, while astx 76s, whose one picture is sta 42's, is not. And a two-faced printing with one picture on both faces is apart from a one-faced printing of it: Unstable's double-faced Spirit token (tust 3) and the Spirit token tsoi 3 are 2 results, Angel likewise (31 printings repeat their front's picture on their back: 20 art-series cards, 9 double-faced tokens, 2 transform playtest cards).
- Every printing with no art, whatever its card, is one result: `!Punchcard` gives tsos 14 for its 11 printings with no art, beside tecl 13 and tmkm 22; `(!Whiteout or !Punchcard)` gives 4, Whiteout's mb2 77 (no art) folded into Punchcard's; `not:illustration` gives 1 of 764 printings.
- It shows extras, as `include:extras` does: `t:pest unique:art` gives Bin Chicken and 4 Pest tokens among its 15, `t:pest unique:cards` gives 8. Even when a later `unique:` replaces it: `t:pest unique:art unique:prints` gives 23 printings (14 without `unique:art`), `unique:art unique:cards t:pest` 11 cards, `!"Lightning Bolt" unique:art unique:prints` 74 printings, as with `--extras`. `--extras` changes no `unique:art` count. It shows content-warning printings too, which `include:extras` doesn't: `!"Pradesh Gypsies" unique:art` gives 1, `!"Pradesh Gypsies"` 0; `!Crusade unique:art` 3, `!Crusade unique:prints` 0; `is:contentwarning unique:art` 9. Variations stay hidden: `!"Reality Ripple"` gives mir 87, not 87†.
- Which printing stands for an artwork: Scryfall's own pick, the oldest mostly (Signal Pest mbs 131 over plst MBS-131, the Pest token tstx 5 over plst TSTX-5, tblc 34, totp 4 and teoc 9; lea 161 over 30a 157; sta 42 over astx 76s), but msc 806 and clb 187 for Lightning Bolt. The order: by name, then one card's artworks in Scryfall's pick's order (msc 806, clb 187, m10 146, lea 161, then newest first, as with `unique:prints`), with olgc 2023 and astx 76 last.
- Aliases: `@@`, `unique:arts` and `unique:ART` are `unique:art` (36); `unique:artwork` is ignored with "Unknown unique mode “artwork” was ignored" (2 cards). `-unique:art` is `unique:art` (36). `unique=art` is ignored ("Unknown keyword “unique”"), `unique>art` finds nothing; alone, inside brackets and in an `or` as `unique:prints` ("Display options may not be specified inside parentheses." for `(unique:art)`, `(@@)`).
- Ours on the full card database (`npm run search --place 0,0 --miles 1`, with `include:unstocked`): the counts above. `@@`, `unique:arts`, `unique:ART` and `-unique:art` 36; `unique:artwork`, `unique=art` and `unique>art` ignored with a warning (2 cards, 8 Pests); `t:pest unique:art unique:prints` 14 printings, `t:pest unique:prints unique:art` 15, each with 1 ignored; `unique:art` alone refused (empty). `t:pest unique:art` gives the 15 artworks Scryfall gives, shown by our pick (plst MBS-131, teoc 9). Timing there, with no shops: `game:paper unique:art` 0.79 s (0.49 s keyed by `illustration_ids` alone; 2.6 s when the stored card was read for every printing to tell a repeated back), `t:creature unique:art` 0.65 s. With every shop's stock both were refused past the 5-second limit: the key was a row of the IDs and the flag, which Postgres can't hash, so it looked up each artwork's shops one by one; as one text (`(<built-in function id>, <built-in function id>)false`) the same results come back with every shop's stock (no `--place`, 88,461 stock lines; Nov 2, #48 review): `game:paper unique:art` 1.52 s, with `include:unstocked` 1.54 s, `t:creature unique:art` 0.85 s, with `include:unstocked` 0.86 s, `game:paper order:cmc unique:art include:unstocked` 1.51 s; `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused (the slowest `new:artist`, 1.79 s).
- **What we do (#139):** with `unique:art` each artwork among the matching printings is one result: the printings with the same illustration IDs (`illustration_ids`, every face's, #116) and the same answer to whether the back repeats the front's picture, whatever their card, the two written as one text; every printing with no art is one result. Its printing is our pick (decision 69) among them: one a shop has a fitting copy of first, then the default pick, or `prefer:`'s; its shops are those with a fitting copy of any of them; the counts are in artworks. Extras are shown, as with `include:extras` (decision 59), even by a `unique:art` a later `unique:` replaces, as on Scryfall (Ronny, Nov 2, 2026; built showing none). The rest is as `unique:prints`: one card's artworks in the default pick's order, the last `unique:` counts (`RESULT_KEYS` in `src/db/search/engine.ts`).
- **Not followed:**
  - The 2 `t:creature` artworks fewer than Scryfall without our 92 variations (and the 9 in `game:paper`) are content-warning printings' (Pradesh Gypsies and Stone-Throwing Devils; with Cleanse, Crusade's three, Imprison, Invoke Prejudice and Jihad, the 9), which `unique:art` shows on Scryfall and we never show (decision 49). The variations add 8 and 13 here, as Scryfall hides them unless asked ("unique:prints"); Reality Ripple's 87† is one.
  - The printing shown for an artwork is our pick, not Scryfall's: Lightning Bolt's Alpha art shows 30a 157, its Mystical Archive art the art-series astx 76s (by set code, released the same day as sta 42), Signal Pest's plst MBS-131.

**Finishes** (#107; all measured Nov 1, 2026, with `npm run scryfall:search`; counts are cards, Scryfall's with `game:paper`; ours from the full card database with `include:unstocked` and an area that holds no shop, `--place 0,0 --miles 1`, so every card is tested on its printings, as Scryfall's are):

| Search | Scryfall | Ours | Ours, made-up stock |
|---|---|---|---|
| `is:foil` (and `has:foil`) | 29,260 | 29,262 | 29,262 |
| `is:nonfoil` | 33,266 | 33,267 | 33,267 |
| `is:etched` (and `is:etch`) | 1,074 | 1,074 | 1,074 |
| `-is:foil` (and `not:foil`) | 15,234 | 15,238 | 26,992 |
| `-is:etched` | 33,357 | 33,358 | 33,358 |
| `(is:etched or t:goblin)` | 1,603 | 1,603 | 1,603 |
| `is:etched -is:foil` | 881 | 881 | 881 |
| `is:foil is:nonfoil` | 28,507 | 28,508 | 28,508 |
| `is:foil -is:nonfoil` | 7,874 | 7,878 | |
| `!"Wasteland" is:foil`, `!"Mox Opal" is:nonfoil` | 1, 1 | 1, 1 | |

- **Each finish word asks whether a printing comes in that finish**, from its `finishes`: `!"Wasteland" is:foil` finds the card through its foil printings, `!"Mox Opal" is:nonfoil` through its nonfoil ones (the sld 1072 printing is etched only). `is:etch` is `is:etched`; `has:` and `not:` follow `is:`. `-is:foil -is:nonfoil -is:etched` finds nothing on either side.
- **Why the counts differ by a few.** Variations: `is:foil -is:nonfoil year>=2000 year<2005 st:expansion` gives 5 there and 8 here, the 3 more being variations (Seafloor Debris ody 325†, Zombify ody 171†, Embermage Goblin ons 200★), which Scryfall leaves out unless a search asks for them and our card file keeps. With `-is:variation`, `-is:foil` gives 15,234 here too. The one card more on the other counts is in the card file itself: `game:paper` gives 33,357 there and 33,358 here (in 2026's printings: `year>=2026` 4,881 and 4,882), so it isn't the finish words'.
- **The made-up stock column** is `npm run search` with `include:unstocked` and no area (88,461 made-up lines at 16 listed shops): a card in stock is found through its copy, so `-is:foil` also finds the cards with a nonfoil copy of a printing that comes in foil. The made-up stock holds each printing in its first finish, so the other words give the same counts.
- **What we do (#107):** the fitting copy rule (decisions 65, 68 and 74; `src/db/search/copies.ts`): the whole search is tested against each pair of a printing and one of its copies at a counted shop, and a card is in stock when one pair passes; a finish word tests the copy's finish. A card with no fitting copy, shown with `include:unstocked` and counted when left out, is tested on its printings, where a finish word asks whether the printing comes in that finish, as on Scryfall. A card's shops are those with a fitting copy, each with the lowest shop price among them. `-is:foil` and `or` work pair by pair: `-is:foil` finds a shop's nonfoil copy of a printing that comes in foil. **Not followed:** nothing; Scryfall has no stock, so the pairs are ours.

**Languages** (#108; all measured Nov 1, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`: ours on the printings alone with `--place 0,0 --miles 1`, and with the made-up stock and no area):

| Search | Scryfall | Ours | Ours, made-up stock |
|---|---|---|---|
| `game:paper` | 33,357 | 33,358 | |
| `lang:ja` (and `lang:jp`, `lang:japanese`, `language:ja`, `LANG:JA`, `lang=ja`, `lang:"ja"`) | 30,853 | 420 | 253 (420 with `include:unstocked`) |
| `lang:en` (and `lang:english`) | 33,357 | 33,358 | |
| `lang:any` (and `lang:all`, `lang:ANY`) | 33,358 | 33,358 | 25,277 |
| `-lang:any` | 0 | 0 | |
| `-lang:en` | 31,586 | 1,332 | 900 (1,332) |
| `-lang:ja` | 33,358 | 33,358 | |
| `lang:ja or lang:fr` | 31,337 | 813 | |
| `lang:es` (and `lang:sp`, `lang:spa`) | 30,199 | 772 | 470 |
| `lang:ph` (and `lang:phy`, `lang:phyrexian`) | 33 | 33 | |
| `lang:cs` (and `lang:zhs`, `lang:zh`, `lang:"simplified chinese"`) | 23,990 | 40 | |
| `lang:ja lang:fr` | 0 | 0 | |
| `lang!=ja`, `lang>ja` | 0, no warning | ignored, with a warning | |
| `lang:/ja/` | ignored: "Unknown regular expression keyword “lang”" | ignored | |
| `lang:xx`, `lang:japan`, `lang:j`, `lang:fra` | ignored: "Unknown language `xx`" | ignored | |

- **Spellings.** Scryfall takes each language's code, the code printed on cards (`jp`, `sp`, `kr`, `cs`, `ct`, `ag`), its name, a three-letter code and some locales, ignoring capitals, spaces, underscores and hyphens (`lang:"Simplified Chinese"`, `lang:simplified_chinese`, `lang:ja_jp`, `lang:ja-jp`, `lang:jajp` and `lang:"japan ese"` are read; `lang:ja1` isn't). Measured beyond the names: `eng`, `enus`; `spa`, `eses`; `fre`, `frfr`; `deu`, `ger`, `dede`; `ita`, `itit`; `por`, `ptbr`, `br`; `jpn`, `jap`, `jajp`; `kor`; `rus`, `ruru`; `zh`, `zhcn`, `cn` (Simplified Chinese); `chi`, `zhtw`, `tw` (Traditional Chinese); `heb`, `ara`, `san`, `phy`, `greek`. Turned away as unknown: `fra`, `zho`, `chinese`, `lat`, `kl` (though Scryfall's language list, https://scryfall.com/docs/api/languages, gives it as Klingon's printed code), `kokr`/`ko_kr`, `ptpt`, `engb`, `esmx`, `zhhans`, `zhhant`, `chs`, `cht`, `dwa`, `qua`, `klg`, `tl`, `japn`, `fren`, `span`, `esp`. `lang:tlh` and `lang:klingon` are read and find nothing.
- **`lang:any`** finds a card in any language, and `-lang:any` nothing. A negated `lang:` drops Scryfall's English default: `-lang:ja` finds every card with a printing in another language, English included, and `-lang:en` those with one not in English.
- **Why the counts differ.** Our card file holds one language per printing, English or the only printed language (decision 65; spec #35, "Counts that will differ"), so on the printings alone `lang:ja` finds the 420 cards whose Japanese printing has no English one, where Scryfall finds every card printed in Japanese. With stock, a shop's Japanese copy of an English printing counts for `lang:ja`; the made-up stock gives each line its printing's language, so its counts stay under the printings'.
- **What we do (#108):** `lang:` is a copy word (`src/db/search/languages.ts`; decision 65): it tests the language of a shop's copy, by the fitting copy rule, so `is:foil lang:ja` needs one Japanese foil copy, and `-lang:en` and `or` work pair by pair. Without `lang:`, copies in any language count. A card with no fitting copy is tested on its printing's own language. Every spelling measured above is read (`src/lib/search/languages.ts`); `lang:any` and `lang:all` match every copy and printing. `in:` with a language and `new:language` stay ignored for lack of every-language data. **Not followed:** `lang!=ja` and `lang>ja` are ignored with a warning, as `s!=` is, where Scryfall finds nothing (Ronny, Nov 1, 2026: keep the warning); a spelling Scryfall reads that wasn't measured is unknown here.

**Prices** (#109; all measured Nov 1, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, ours with an area that holds no shop, so every card is tested on its printings):

| Search | Scryfall | Ours |
|---|---|---|
| `usd>100`, `usd>=100` | 847, 850 | 770, 772 |
| `usd>1000`, `usd>1000.`, `usd>999.5` | 100, 100, 101 | 79, 79, 80 |
| `usd<0.1`, `usd<=0.1` | 4,043, 4,834 | 4,055, 4,826 |
| `usd>.5` | 13,730 | 13,628 |
| `usd>=0` | 33,037 | 32,975 |
| `!"Lightning Bolt" e:m10 cn:146` with `usd=1.93`, `usd:1.93`, `usd>=1.93`, `usd<=1.93`, `usd>1.9`, `usd<1.95` | 1 each | 1 each |
| the same with `usd!=1.93`, `usd>5` | 0, 0 | 0, 0 |
| `!"Paleoloth" e:con cn:88 usd<8` / `usd>8` | 0 / 1 | 0 / 1 |
| `!"Sylvan Tutor" e:j20 cn:8 usd>40`, `!"Claim the Firstborn" e:sld cn:2837 usd>0` | 1, 1 | 1, 1 |

- **One price per printing: the nonfoil, else the foil, else the etched** (Scryfall's `prices.usd`, falling back when it's missing). Lightning Bolt m10 146 ($1.93 nonfoil, $13.00 foil) isn't found by `usd>5`, so it isn't "any" price; Paleoloth con 88 ($14.78 nonfoil, $3.48 foil) isn't found by `usd<8`, so it isn't the lowest either, as the FAQ's "the lowest price we know about" suggested. A foil-only printing (Sylvan Tutor j20 8, $49.71) and one with no nonfoil price (Claim the Firstborn sld 2837, $22.56 foil) use the foil price. Full table in #109's comment.
- **Values.** Every comparison and a decimal work (`usd>.5`, `usd>1000.`). `usd:abc` and `usd=abc` are ignored with "Unknown keyword “usd”"; `usd>abc` finds nothing, with no warning, as `!"Sol Ring" edhrec>abc` does. A plus sign: `usd=+1` is ignored and `usd>=+0` finds nothing (as #76 found). `usd<5z` splits (Lightning Bolt has no z, so nothing; `usd<5l` finds it). A minus sign is broken as for other number words: `-usd<5` finds the $1.93 printing, `-(usd<5)` doesn't.
- **Why the counts differ.** Our prices are MTGJSON's TCGplayer market prices (Oct 29, 2026), not Scryfall's own feed, and 11,539 of our printings have none: 196 of the 299 serialized printings, and printings like Swords to Plowshares fbb 41, sum 41 and 4bb 52. So the high-priced counts run short (`usd>1000` misses Swords to Plowshares, Cyclonic Rift, Mox Jet and others through such printings), while the cheap end is within a few dozen.
- **What we do (#109):** `usd` and our own `shopprice` are copy words (the fitting copy rule, under "Finishes"; decisions 65 and 68). On a copy, `usd` tests the printing's market price in the copy's finish, so `is:foil usd<5` needs a foil copy whose foil price is under $5; a copy whose finish has no market price meets no `usd` term. A card with no fitting copy is tested on the printing's one price, nonfoil, else foil, else etched, as on Scryfall (Ronny, Nov 1, 2026: match Scryfall; spec #35 said any). `shopprice` compares the copy's shop price; a copy with no shop price never meets it, so `-shopprice<5` keeps it (Ronny, Nov 1, 2026). A card with no fitting copy never matches `shopprice`, with a minus sign or without (Ronny, Nov 1, 2026), so `-shopprice<5 include:unstocked` lists only cards with a fitting copy: 5,904 on the full card database, not every card's 33,358, and none left out without `include:unstocked` (27,454 before); another part of an `or` can still find such a card. Both take every comparison and a decimal, split where the number ends and take no plus sign (#75, #76); a minus sign means "not". **Not followed:** `usd>abc` finds nothing on Scryfall; we ignore it with the warning `"abc" isn't a number`, as for every number word (`edhrec>abc` too). Prices Scryfall has and MTGJSON doesn't, above, which no route we use gives us.

**Shops** (#110; our own word, so nothing to measure on Scryfall. Shown Nov 1, 2026, on the full card database with its made-up stock, 88,461 lines at 16 listed shops):

| Search | No area | 10 miles around downtown Tulsa |
|---|---|---|
| `shop:planar-games-tulsa` (and `shop:PLANAR-GAMES-TULSA`, `shop:planar`) | 4,227 | 4,227 |
| `shop:"gaming hoard"` (13.0 miles out) | 4,201 | 0, warning "The Gaming Hoard is 13.0 miles away, outside the 10-mile search area" |
| `shop:games` (6 shops' names, one, Brick & Board, outside the area) | 16,025 | 14,397 |
| `-shop:planar-games-tulsa` | 24,712, none left out (8,646 before the review fixes) | |
| `-shop:planar-games-tulsa include:unstocked` | 24,712 (33,358, every card, before the review fixes) | |
| `-shop:planar-games-tulsa or t:goblin include:unstocked` | 24,840: the unstocked goblins too | |
| `shop:planar-games-tulsa is:foil` | 602 | |
| `shop:nowhere`, `shop:nowhere t:goblin` | 0, warning "no shop matches "nowhere"" | |
| `shop:nowhere or t:goblin` | 429, as `t:goblin`, with the warning | |
| `shop:owasso` (only in slugs, never whole) | 0, warning | |
| `shop!=planar`, `shop:/x/` | ignored | |

- **What we do (#110):** `shop:` is a copy word (`src/db/search/shops.ts`; decisions 68 and 74), under the fitting copy rule (under "Finishes"): a card counts only through copies at the shops it names, so `shop:planar-games-tulsa is:foil` needs a foil copy at that shop, and `-shop:` and `or` work pair by pair. A card with no fitting copy never matches `shop:`, with a minus sign or without (Ronny, Nov 1, 2026), so `-shop:planar-games-tulsa include:unstocked` lists only cards with a copy at another counted shop; another part of an `or` can still find such a card (`-shop:x or t:goblin` finds unstocked goblins through `t:goblin`). The shop lookup (`lookUpShops`, `src/db/shops.ts`, which M5's as-you-type list will use) finds the listed shops whose slug is the text or whose name holds it, ignoring case; the text is plain text, not a pattern. A text may name several shops (`shop:games`); copies at any of them count. With a search area, only shops inside it count. Two warnings keep the term in the search, unlike an ignored word's: a text naming no listed shop says so (`shop:nowhere t:goblin` finds nothing, `shop:nowhere or t:goblin` the goblins), and one naming listed shops only outside the area gives each one's distance. A text naming a shop inside the area gets no warning, though it may name others outside it. `shop:` takes `:` and `=` only, and no pattern, as `lang:`.

**Function tags by slug** (#117; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, ours with an area that holds no shop; tags loaded from Scryfall's Nov 1 Oracle Tags file. More of Scryfall's tag answers are in `docs/research/scryfall-tags.md` §8):

| Search | Scryfall | Ours |
|---|---|---|
| `game:paper` | 33,357 | 33,358 |
| `otag:pseudo-dethrone` (and `function:`, `oracletag:`, `otag=`) | 12 each | 12 each |
| `otag:blood-artist-ability game:paper` | 38 | 38 |
| `-otag:blood-artist-ability game:paper` | 33,319 | 33,320 |
| `otag:brainstorm game:paper`, `otag:synergy-sacrifice-self game:paper` | 16, 13 | 16, 13 |
| `otag:pseudo-dethrone or otag:brainstorm` | 28 | 28 |
| `otag:typal-eye` (no taggings, no children) | 0, no warning | 0, no warning |
| `otag:zzz-no-such-tag`; `t:pest or otag:zzz-no-such-tag` | 0, no warning; 8 | ignored, with a warning; 8 |
| `otag!=blood-artist-ability`, `otag>…`, `otag<…` | 0, no warning | ignored, with a warning |
| `otag:/dethrone/` | ignored: "Unknown regular expression keyword “otag”" | ignored |
| `otag:sacrifice-matters`, `otag:fetchland` | 136, 56 (child tags included; 129, 55 with `game:paper`, see "Child tags") | 129, 55 (child tags included, #119; see "Child tags") |

- **What we do (#117):** `otag:`, `function:` and `oracletag:` (`src/db/search/tags.ts`; decision 57) find the cards a function tag with that exact slug tags, through their oracle IDs, so every printing of the card; a tagging of a card we hold no printing of finds nothing. `-otag:` finds every other card. Names, child tags (`otag:sacrifice-matters`) and hidden tags follow in #119–#122. `otag:` takes `:` and `=` only, and no pattern. **Not followed:** a tag name we don't have is ignored with a warning, where Scryfall finds nothing and gives none (decision 57; `docs/agents/search-words.md` step 2), and so are `otag!=`, `otag>` and `otag<`, which Scryfall answers with nothing. A known tag with no taggings finds nothing, with no warning, as on Scryfall.

**Child tags** (#119; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, ours with an area that holds no shop; tags loaded from Scryfall's Nov 1 Oracle Tags file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `otag:sacrifice-matters` (no taggings of its own; 3 children) | 129 | 129 |
| `-otag:sacrifice-matters` | 33,228 | 33,229 |
| `otag:fetchland` (7 descendants) | 55 | 55 |
| `otag:painland` (4 descendants) | 52 | 52 |
| `otag:tutor-enchantment` (descendants over 3 levels) | 37 | 37 |
| `otag:death-trigger` (11 descendants) | 1,571 | 1,571 |
| `otag:removal`; with `year>=2026` | 6,377; 843 | 6,378; 844 |
| `otag:blood-artist-ability`, `otag:typal-eye` | 38, 0 | 38, 0 |

- **What we do (#119):** a tag search finds the cards of the tags it names and of every tag under them, down to the deepest level (`searchedTags` in `src/db/search/tags.ts`, walking `child_ids`; decision 57), so `otag:sacrifice-matters`, which tags nothing itself, finds its children's cards. A tag reached through two parents counts once, and a loop in the tag tree, which Scryfall's files don't hold (`docs/research/scryfall-tags.md` §4), ends the walk instead of hanging it. Weights and annotations aren't kept (decision 72), so they change nothing, as on Scryfall, where weak taggings count. The walk takes the tag kind, so art tags (#118) use it unchanged. The one card more on `-otag:sacrifice-matters` and `otag:removal` is `game:paper`'s, in 2026's printings (under "Finishes").

**Art tags by slug** (#118; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, ours with an area that holds no shop; tags loaded from Scryfall's Nov 1 Art Tags file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `art:squirrel` (and `atag:`, `arttag:`, `art=`; 9 children) | 188 each | 188 each |
| `art:squirrel`, `--unique prints --extras` | 460 printings | 460 printings |
| `-art:squirrel` | 33,214 | 33,215 |
| `art:animal` (no taggings of its own; 1,147 descendants); `-art:animal` | 9,724; 25,335 | 9,725; 25,336 |
| `art:azcanta`, `art:atzal` (back faces' pictures only) | 1 each | 1 each |
| `art:azcanta`, `--unique prints` | 4 printings | 4 printings |
| `art:pterodon` (4 of 5 taggings weak) | 5 | 5 |
| `(art:squirrel or art:pterodon)`, `(art:pterodon or otag:brainstorm)` | 191, 21 | 191, 21 |
| `art:sundial`, `art:sun-dial` (two tags, one squashed name) | 8 each | 8 each (by name, #120) |
| `art:chipmunk` (alias of `squirrel`) | 188 | 188 |
| `art:"kolaghan's clan"` (alias), `art:kolaghanclan` | 46 each | 46 each |
| `art:doppelgänger`, `art:doppelganger` (label `doppelgänger`) | 103 each | 103 each |
| `art:絶対領域` (alias of `zettai-ryoiki`) | 226 | 226 |
| `art:brainstorm` (a slug both kinds use) | 2 | 2 |
| `art:heartwood` (old slug), `art:pseudo-dethrone` (a function tag) | 0, no warning | ignored, with a warning |
| `art:heartwood-location` (`heartwood` until Oct 28, 2026; measured Nov 2) | 5 | 5 |
| `art:zircon` (no taggings, no children) | 0, no warning | 0, no warning |
| `art:zzz-no-such-tag` | 0, no warning | ignored, with a warning |
| `art!=squirrel`, `art>squirrel`, `art<squirrel` | 0, no warning | ignored, with a warning |
| `art:/squirrel/` | ignored: "Unknown regular expression keyword “art”" | ignored |

- **What we do (#118):** `art:`, `atag:` and `arttag:` (`src/db/search/tags.ts`; decision 57) find the printings whose pictures an art tag with that exact slug, or a tag under it, tags: a printing's own illustration ID or any face's (`illustration_ids`, #116), so `art:azcanta` finds Search for Azcanta through its back face, and only the printings with that picture, not the card's others. `-art:squirrel` finds every printing without such a picture, so a card with a squirrel picture on one printing and another picture on the next is found both ways, as on Scryfall (33,214 is more than 33,357 less 188). The tagged printings are found once for the whole search, not printing by printing (over 5 seconds for `art:squirrel` that way; about 1.2 seconds now). Tags are found by name as for `otag:` (`namedTags`, #120; see "Tag names"), so `art:chipmunk` and `art:"kolaghan's clan"` work, and `art:sundial` searches both `sundial` and `sun-dial`. A tag renamed in the tag file keeps its ID, and the tag import overwrites its slug and label, so its old slug isn't remembered: `art:heartwood` is a name we don't have, as on Scryfall (#121, tested through the import). **Not followed**, as for `otag:`: a tag name we don't have, and `art!=`, `art>` and `art<`, are ignored with a warning, where Scryfall finds nothing and gives none. `-art:squirrel`, `art:animal` and `-art:animal` each find one card more than Scryfall, as `game:paper` itself does (33,358 to 33,357); not checked card by card.

**Tag names** (#120; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`; the art-tag names are in `docs/research/scryfall-tags.md` §8):

| Search | Scryfall | Ours |
|---|---|---|
| `otag:"dethrone effect"` (alias), `otag:Pseudo_Dethrone`, `otag:pseudodethrone`, `otag:"pseudo dethrone"` | 12 each | 12 each |
| `otag:"Blood Artist Ability"` (label), `otag:bloodartistability` | 40 each (38 with `game:paper`, as above) | 38 each |
| `otag:"modal-1/3"` (alias of `charm`), `otag:modal13`, `otag:charm` | 115 each | 114 each (child tags included, #119; Scryfall leaves `game:paper` off) |
| `otag:SacrificeMatters`, `otag:"sacrifice matters"`, `otag:"thank you for your sacrifice"` | 136 each (129 with `game:paper`, see "Child tags") | 129 each (child tags included, #119) |
| `-otag:"dethrone effect" game:paper` | 33,345 | 33,346 |
| `otag:"dethrone effect" or otag:"blood artist ability"` | 52 (2 not in paper, as above) | 50 |
| `otag:pseudo-dethron` (part of a name) | 0, no warning | ignored, with a warning |
| `otag:"-"` (no letters) | 0, no warning | ignored, with a warning |
| `otag:doppelganger`, `otag:絶対領域` (art-tag names); `art:doppelganger`, `art:pseudo-dethrone` | 0, 0; 104, 0 | ignored, with a warning; 103 (`game:paper`, as Scryfall's; #118), ignored, with a warning |

- **What we do (#120):** a tag is found by its slug, its label or any alias, of its own kind only (`namedTags`, `src/db/search/tags.ts`; decision 57). Both the name and the searched value are lower-cased, split into letters and accents (Unicode NFD) and stripped of everything but letters and digits, letters in any alphabet, so `doppelgänger` and `doppel-ganger` are both `doppelganger` and `絶対領域` stays as it is; the whole name must match, not part of it. The comparison runs in the `pg_c_utf8` collation, so PGlite (C locale) and Postgres (en_US) give the same answers. **Not followed:** a value that names no tag of its kind, or has no letters or digits, is ignored with a warning, as in #117.

**Hidden tags** (#122; Scryfall measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, ours with an area that holds no shop and, under "Ours, hidden", `npm run search -- --hide` for `squirrel` (`963f4924-…`, 148 taggings of its own, 9 children) and `sundial` (`dce46046-…`), which Scryfall doesn't hide):

| Search | Scryfall (`game:paper`) | Ours | Ours, hidden |
|---|---|---|---|
| `art:squirrel`, `art:chipmunk` (its alias) | 188 each | 188 each | ignored: "the art tag "squirrel" is hidden" (and "chipmunk") |
| `t:pest or art:squirrel` | not measured | not measured | 8, the Pests, `art:squirrel` ignored |
| `art:animal` (squirrel is a child); `-art:animal` | 9,724; 25,335 | 9,725; 25,336 | 9,686; 25,379 (squirrel's own pictures drop out, its children's stay) |
| `art:sundial`, `art:sun-dial` (two tags, one name) | 8 each | 8 each | 1 each (`sun-dial`'s card), no warning |

- **What we do (#122; decision 63):** `data/hidden-tags.json` lists the tags switched off, each by its Scryfall tag ID with a one-line reason, checked when first read (`src/lib/hidden-tag-file.ts`); it starts empty, as Scryfall names no tag apps should hide (`docs/research/scryfall-tags.md` §7 asks only that apps can). The search takes the list beside its text (`hiddenTags`, defaulting to the file's), so tests and `npm run search -- --hide` hide tags without the file. A hidden tag loses its names: a search naming only hidden tags is ignored with the warning "the art tag "squirrel" is hidden", and of tags sharing a name only the others are searched, with no warning. It loses its own taggings when a broader tag is searched, but the tags under it still count (`searchedTags` walks through it), so `art:animal` still reaches squirrel's children. **Not followed:** Scryfall hides nothing; this is ours, as Scryfall asks.

**Print counts** (#123; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards; Scryfall's printing lists paged through its API by set and collector number; ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall (`game:paper`) | Ours | Ours since #166 |
|---|---|---|---|
| `paperprints=1` | 13,834 | 13,841 | 13,834 |
| `prints=1` | 12,714 | 13,841 | 12,714 |
| `papersets=1` | 17,057 | 17,059 | 17,057 |
| `sets=1` | 15,708 | 17,059 | 15,708 |
| `paperprints>=50`; `prints>=50` | 28; 30 | 28; 28 | 28; 30 |
| `paperprints>100`; `prints>100` | 7; 8 | 7; 7 | 7; 8 |
| `papersets>=30`; `sets>=30` | 56; 61 | 56; 56 | 56; 61 |
| `illustrations=1` | 25,267 | 25,500 | |
| `illustrations>=10` | 99 | 99 |
| `illustrations=0` | 4 | 4 |

- `prints`, `sets`, `paperprints`, `papersets` and `illustrations` count across every printing of the card, whatever the rest of the search matches: `t:pest paperprints>1` gives 3 cards. Each takes every comparison, `:` as `=`: `!"Sol Ring" paperprints=141`, `paperprints:141`, `>=141`, `<=141`, `>140.5` and `<141.5` find it; `paperprints!=141` and `<141` don't. A value that isn't a number is ignored: `t:pest prints:abc` gives the 8 Pests and "Unknown keyword “prints”" (each word names itself), and `prints:/1/` "Unknown regular expression keyword “prints”". The plus sign and the split (`prints=1e`) are as above (#75, #76). `t:pest -paperprints>1` gives all 8 Pests with no warning, as other negated number words do; we read it as "not", as above.
- Which printings count. **Paper:** Scryfall's `prints` and `sets` count digital printings too (`!"Lightning Bolt" paperprints=69` and `papersets=42`, as ours, but `prints` is between 76 and 80, and `sets=42` finds nothing), and `paperprints` and `papersets` don't. **Variations:** left out of `prints`: `!"Shivan Dragon" paperprints=49`, though Scryfall lists 50 paper printings, 5ed 267† a variation; `!"Reality Ripple" paperprints=1` and `!"Case File Auditor" paperprints=1`, each with a variation. No card has a variation alone in a set, so whether `sets` counts them can't be seen. **Extras:** counted: `!"Shivan Dragon"` gives 44 printings without extras and 50 with them and its variation, and its 49 counts the 5 extras. **Languages:** a printing in another language counts: Sol Ring's 141 has fbb 274 (French) and ltc 408–410z (Quenya); `!"Sol Ring" papersets=72`, as ours. **Content warnings:** every printing of the 7 cards with one carries it, and Scryfall's `!Crusade` finds nothing, so whether they'd count can't be seen. **Missing printings:** our card file has none, so nothing to measure; Scryfall no longer lists them.
- `illustrations` counts one artwork a printing, its front face's for a two-faced one: `!"Legion's Landing" illustrations=1` (pxtc 22's back has art of its own; 2 counting both faces), `!"Treasure Map" illustrations=2` (3 counting both faces), `!"Search for Azcanta" illustrations=2`, `!"Delver of Secrets" illustrations=6` (12 counting both faces). A variation's art counts, `!"Reality Ripple" illustrations=2` and `!"Case File Auditor" illustrations=2`, and a printing with no art adds none: `!"Whiteout" illustrations=1`, mb2 77 having no art; `!"Terramorphic Expanse" illustrations=13`, with 66 printings in 55 sets (sld 585 has no art). Digital printings' art counts: `!"Grim Monolith" illustrations=2`, its second artwork only on an MTGO promo (prm 61567), and `!"Doc Ock's Tentacles" illustrations=2`, its second on om1 167.
- **Digital printings, measured again (#166; Nov 2, 2026, with `npm run scryfall:search`, against Scryfall's Nov 2 card file, `default-cards-20261102220652`).** Scryfall's `prints` and `sets` count every digital printing: `!"Shivan Dragon" prints=53` (49 paper and 4 on Magic Online or Arena alone: prm 36232 and 62535, me4 136, j21 788) and `sets=41` (38 and those three sets), `!Whiteout prints=3` and `sets=3` (its me2 185 on Magic Online), `!"Acid Rain" prints=2` and `sets=2` (me4 36). Digital variations are left out, as paper ones: `!"Grafted Identity" prints=6`, its 5 paper printings and prm 93940, not mid 57† (on Arena, a variation); `!Vizzerdrix prints=6` and `paperprints=6`, not its 8ed S5a and 9ed S7a (Magic Online variations); `!"Supportive Parents" prints=2`. **Paper counts go by the set:** `paperprints` and `papersets` count a digital printing when its set isn't a digital one (the set list's `digital: false`): `!"Mardu Hateblade" paperprints=2` (ktk 16y, on Arena alone, in Khans of Tarkir), `papersets=1` and `sets=1`; `!"Oracle of the Alpha" prints=3`, `sets=3` and `papersets=2`, its mbc 64 on Arena alone in a paper set (Mystery Booster Commander Edition) and ydmu 4 in a digital one (Alchemy: Dominaria); `!"Acid Rain" paperprints=1`, `!Whiteout paperprints=2`, `!"Supportive Parents" paperprints=1` (om1, a digital set). Every one of Scryfall's 9,168 digital printings in the card file is marked `digital`, Kemba's Outfitter's yone 2 as much as Mardu Hateblade's ktk 16y, so the printing's own flag can't tell them apart; only 35 of them are in a paper set.
- **What we do (#123, #166):** all of the above, from the printings search reads (`cardsWhose`, `src/db/search/card-printings.ts`; the conditions in `print-counts.ts`): never one with a content warning (decision 49) or one Scryfall no longer lists (decision 77); variations left out of `prints`, `sets`, `paperprints` and `papersets`; `illustrations` counts the distinct first entry of `illustration_ids` (#116), the printing's own or its front face's. Since #166, `prints`, `sets` and `is:unique` also count the digital-only printings the Scryfall import reads and skips (decision 31's note): it keeps each one's oracle ID, set and variation flag in `digital_printing`, rebuilt from each card file it reads, and `cardsWhoseEveryGame` counts them beside ours; `paperprints` and `papersets` count those in a set of `card_set`, which holds Scryfall's sets but the digital ones. They are never shown or searched. On the full card database every count in the table matches Scryfall's (with #158's Sticker sheet fix; before it, `papersets=1` and `sets=1` found Sticker sheet too, one card more each). Timing: each 0.3–0.7 s, `prints>1 illustrations=1 sets=1` 0.6 s; `npm run search -- --every-word`: 321 searches, 0 slow, 0 refused. **Not followed:** `illustrations` still counts paper printings' art alone (below). The differences before #166:
  - Scryfall's `prints` and `sets` counted digital printings, which we didn't keep: 1,127 more cards were `prints=1` here than on Scryfall, and 1,351 more `sets=1`.
  - `paperprints=1` found 7 cards Scryfall's doesn't (Cranial Archive, Empty the Pits, Mardu Blazebringer, Mardu Hateblade, Oracle of the Alpha, Rakshasa Deathdealer, Snowhorn Rider): each has an Arena-only printing in a paper set (Mardu Hateblade: ktk 16y, on Arena alone, in Khans of Tarkir), which Scryfall's `paperprints` counts, by its set, as #166 measured above; every one of Scryfall's 13,834 is ours too.
  - `illustrations=1` finds 234 cards Scryfall's doesn't, whose other art is on digital printings alone (Grim Monolith, Doc Ock's Tentacles), and misses 1 it finds: Scryfall counts 1 for Nine-Lives Familiar, though its paper printings carry two (fdn 66 and fdn 321), and `illustrations=2` doesn't find it. Not explained.
  - `papersets=1` found 2 cards Scryfall's doesn't: Oracle of the Alpha, as above (its Arena-only mbc 64 is in a paper set; `!"Oracle of the Alpha" papersets=2` finds it; counted since #166), and Sticker sheet, which our search showed without `include:extras` and Scryfall's doesn't (`!"Sticker sheet"` found 1 card here and none there): a difference in what counts as an extra, not in the count, gone since #158. Every one of Scryfall's 17,057 is ours too.

**Printed in** (#124; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards, ours with an area that holds no shop; Scryfall's set list fetched from its API the same day):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `in:lea`; `-in:lea` | 289; 33,068 | 289; 33,068 (33,069 before #158's Sticker sheet fix; rerun Nov 2, 11:59 PM, both sides) |
| `in:zendikar`, `in:m11`, `in:"Magic 2011"`; `in:ktk`; `in:ced`; `in:sld` | 234; 254; 291; 1,794 | 234; 254; 291; 1,794 (`in:sld` 1,795 before #158; rerun Nov 2, 11:59 PM, both sides) |
| `in:core`; `in:expansion`; `in:commander`; `in:funny`; `in:from_the_vault` | 3,577; 25,034; 6,318; 794; 156 | 3,577; 25,034; 6,318; 794; 156 |
| `in:masters`; `in:duel_deck`; `in:promo`; `in:starter`; `in:memorabilia` | 9,254; 1,307; 6,072; 802; 932 | 7,692; 1,248; 5,341; 612; 920 |
| `in:box` | 5,635 | 3,037 |
| `in:planechase`, `in:Planechase`, `in:hop`, `s:planechase`; `st:planechase` | 146; 274 | 146; 274 |
| `in:archenemy`, `in:ARCHENEMY`, `in:arc`; `st:archenemy` | 141; 234 | 141; 234 |
| `in:planechase -in:hop`; `in:archenemy -in:arc` | 0; 0 | 0; 0 |
| `in:paper`; `-in:paper` | 33,357; 0 | 33,358; 0 |
| `in:mtgo`; `-in:mtgo` | 31,357; 2,000 | 30,554; 2,804 |
| `in:arena`; `-in:arena` | 15,723; 17,634 | 13,942; 19,416 |
| `in:sega`; `in:astral` | 2; 0 | 0; 0 |
| `in:rare`; `-in:rare`; `in:rare -r:rare` | 10,814; 22,543; 1,312 | 10,729; 22,629; 1,228 |
| `in:mythic`; `-in:mythic`; `in:mh3 in:mythic` | 2,391; 30,966; 26 | 2,345; 31,013; 26 |
| `in:special`; `in:bonus` | 244; 9 | 244; 0 |
| `in:common`; `in:uncommon` | 11,362; 10,986 | 11,208; 10,737 |
| `s:sld r:rare`; `s:sld r:rare in:rare`; `s:sld r:mythic in:mythic` | 1,357; 883; 370 | 1,357; 879; 370 |

- `in:` finds a card through every one of its printings once any printing was in that set, set type or game, or at that rarity: `!"Shivan Dragon" in:lea` gives all 44 of its printings with `--unique prints`, and `in:mh3 in:mythic` the cards with a printing in mh3 and a mythic printing anywhere. It takes a set's code or whole name, whatever its capitals (`in:LEA`, `in:"Limited Edition Alpha"`; `in:zendi` finds nothing), every set type with or without its underscores (`in:dueldeck` is `in:duel_deck`), the games `paper`, `mtgo`, `arena`, `sega` and `astral`, and a rarity's whole name (`in:RARE`; `in:r`, `in:m` and `in:s` find nothing, with no warning). `in=lea` is `in:lea`; `in!=lea` finds nothing; `in>rare` and `in<rare` find 1 card, Shinra Reinforcements, with no warning, as the plain word `inrare` does: Scryfall drops the `>` and reads a name holding "inrare" (`in>lea` and `inlea` both find Jurin, Leading the Charge; `in>zzz` nothing); `in:/lea/` is ignored ("Unknown regular expression keyword “in”"). A value naming nothing finds nothing, with no warning: `t:pest or in:zzz` gives the 8 Pests. A language is read (`in:ru` 15,965, `in:japanese` 30,855). A set's name comes before a set type: `in:planechase` (and `in:Planechase`) gives `in:hop`'s 146 cards, hop being the set named Planechase, not `st:planechase`'s 274, and `in:archenemy` gives `in:arc`'s 141, not 234. Those are the only two: of the 1,066 sets on Scryfall's set list (fetched Nov 2, 2026), no other has a code or name that is a game, set type, rarity or language, so where a set falls among those four can't be measured beyond these two.
- **Which printings a rarity counts.** Not every printing: `!"Abrade" in:rare` finds nothing, though Abrade has three rare printings, all in sld, and `in:uncommon` finds it; so too `!"Access Tunnel"` (rare only in pw26, a promo set), `!"Bottle Gnomes"` (f03), `!"Auramancer"` (dci), `!"Power Depot"` and `!"Muldrotha, the Gravetide"` (masterpieces, eos and fca), `!"Dragon Whelp"` (drb, From the Vault) and `!"Dark Banishing"` (olep, memorabilia). Other box sets count: `!"Beta Ray Bill"` (slc), `!"Eternity Vessel"` (slz) and `!"Bull Elephant"` (mgb) are found, as are rare printings in commander (`!"Past in Flames"`, who, a promo printing), spellbook (`!"Young Pyromancer"`, ss3), duel deck (gs1), planechase, starter, eternal, funny (`!"Topsy Turvy"`, unh), core and masters sets (`!"Funeral Charm"`, plst). Leaving out sld and those four set types brings `in:special` to Scryfall's 244 (370 counting them) and `s:sld r:mythic in:mythic` to its 370; `in:rare` would be 11,637 counting them. A set or set type counts all its printings: `in:sld`, `in:pw26` (24) and `in:drb` (15) match `s:`.
- **Why the counts differ.** Our card file holds paper printings only (decision 31), and Scryfall's `in:` reads digital ones too, as #123 found for `prints`: `in:masters` misses the cards whose masters printing is on Magic Online alone (vma, tpr, me1–me4), `in:starter` those in Arena's starter sets (ana, anb), `in:arena` and `in:mtgo` cards on those games only through digital printings (Mardu Hateblade's ktk 16y), `in:sega` its 2 Dreamcast cards, and the rarity counts those with a digital printing at that rarity: `in:bonus` finds 9 cards there (Ancestral Recall, Black Lotus, Mox Emerald, …) and none here, as our card file has no bonus printing (`r:bonus -is:digital` finds nothing on Scryfall; under "Rarity and EDHREC rank"). The one card more on `in:paper`, `-in:lea` and `in:sld` is `game:paper`'s, in 2026's printings (under "Finishes"). Not explained: Scryfall's `in:box` finds cards with no box printing in any game (`!"Abattoir Ghoul" st:box` finds nothing with `--all-games`, yet `in:box -in:sld -in:plst` finds it); and `in:lea -s:lea` and `in:lea s:lea` give 290 there, one more than `in:lea`.
- **What we do (#124):** `in:` (`src/db/search/printed-in.ts`) reads the value as a set by code or name first, then a game, a set type, then a rarity by its whole name, and finds the printings whose card's printings, all of them whatever the search matches (`cardsWhose`, #123: no content warning, none missing), include one there. A rarity leaves out printings in promo, masterpiece, From the Vault and memorabilia sets and in sld, as measured above. `-in:` finds the cards with none. `in:` takes `:` and `=` and no pattern. **Not followed:** a value naming no set, set type, game or rarity (`in:zzz`, `in:r`, `in:zendi`) and `in!=` are ignored with a warning, where Scryfall finds nothing (step 2 of `docs/agents/search-words.md`); `in>` and `in<` are ignored with a warning too, where Scryfall reads a name word (`in>rare` finds Shinra Reinforcements, above), which no searcher typing `in>` means; `in:` with a language stays ignored for lack of every-language data (decision 65, under "Languages"); `in:alpha` is ignored here, though Scryfall's `in:alpha` and `s:alpha` find lea's 289 (a set nickname of Scryfall's own, which our `s:` doesn't read either); digital printings, above.

**Reprints and first prints** (#125; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards unless they say printings (`--unique prints`); ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:reprint`, `has:reprint`, `-is:firstprint` | 16,075 (56,834 printings) | 16,076 |
| `not:reprint`, `-is:reprint`, `is:firstprint` | 33,346 (43,078 printings) | 33,347 |
| `is:firstprint is:reprint`; `not:reprint -is:firstprint` | 0; 0 printings | 0 |
| `is:unique`, `is:onlyprint` | 15,708 (20,015 printings) | 17,059; 15,708 since #166 |
| `-is:unique` | 17,649 | 16,299; 17,649 since #166 |
| `is:unique paperprints>1` | 2,994 | 3,218; 2,994 since #166 |
| `-is:unique paperprints=1` | 1,120 | 0; 1,120 since #166 |
| `is:paperart` | 33,357 (99,912 printings; 108,778 with `--all-games`) | 33,358 |
| `-is:paperart` | 0 (0 with `--all-games` and `--extras`) | 0 |

- **`is:firstprint` is exactly `not:reprint`**, both ways, in paper (43,078 printings each, none in one and not the other) and with `--all-games --extras` (49,598 each). It reads Scryfall's `reprint` flag on the printing, not the card's release dates, so a tie between printings released the same day is whatever the flag says: `!"Trophy Mage" is:firstprint` finds aer 48 alone, though paer 48 came out the same day (Jan 20, 2017) and is a reprint; `!"Abhorrent Overlord" is:firstprint` finds ths 75 alone, its prerelease promo pths 75★ six days older and a reprint; `!"Aang, Airbending Master" is:firstprint` finds both its tle printings (74 and 171, the same day); `!"Leyline Axe" is:firstprint --extras` finds 5, its four fdn printings and the art-series afdn 49, all the same day, but not pfdn 129s. In our card file 7,179 cards have more than one new printing, 491 have a reprint older than their first new printing, and 29 have no new printing at all (Steam Vents // Steam Vents, ecl 348; the Jumpstart theme cards), so `is:firstprint` finds no printing of those; `!"Shivan Dragon" is:firstprint` finds lea 174.
- **`is:unique` is exactly `sets=1`**, both ways (`is:unique sets>1` and `-is:unique sets=1` give 0 cards; with `--all-games --extras`, 25,695 printings each): a card printed in one set alone, however many times in it (`!"Aang, Airbending Master" is:unique` finds its 2 tle printings; `!"Brine Hag" is:unique` finds it, `!Whiteout is:unique` doesn't). Scryfall's `sets` counts digital sets, so `papersets=1 -is:unique` gives 1,349 cards and `-is:unique paperprints=1` 1,120 (Acid Rain, Adarkar Sentinel: each printed once in paper, in leg and ice, and again in a digital set, me4 and me2). A digital printing in the card's own set adds no set: `!"Mardu Hateblade" is:unique` finds it, and `!"Acid Rain" is:unique` doesn't (#166, Nov 2, 2026).
- **`is:paperart` finds every printing**, digital ones too (`is:digital is:paperart` gives all 8,866 digital printings, `-is:digital is:paperart` all 99,912 paper ones), and one with no art (`!Whiteout is:paperart` finds both its printings, mb2 77 having no art); `-is:paperart` and `not:paperart` find nothing, with `--all-games --extras` too.
- None takes a value; `has:` and `not:` work as for every `is:` word.
- **What we do (#125):** all of the above, in `src/db/search/reprints.ts`: `is:reprint` reads the printing's `reprint` flag and `is:firstprint` is its opposite; `is:unique` is `sets=1` (`setCount` and `cardsWhoseEveryGame` in `card-printings.ts`, from the printings search reads: never a content-warning or missing one, so a card whose other set's printing is missing becomes unique); `is:paperart` is true of every printing, as all ours are paper printings (decision 31). Since #166 `is:unique` counts digital sets too, as `sets` does ("Print counts"): ours gives Scryfall's counts, all four rows above, 0.6 s on the full card database (before #166 it found 1,351 more cards, not counting digital sets). **Not followed:** `is:reprint`'s 1 card more (16,076 to 16,075) is the variation Diplomatic Relations eoe 177†, which carries the reprint flag where eoe 177 doesn't, and which Scryfall hides unless a search asks for variations (`is:reprint -is:variation` gives 16,075 on both sides). The other counts differed by the 1 card `game:paper` itself did (33,358 here to 33,357; "Print counts", Sticker sheet), until #158 counted Sticker sheet as an extra (`game:paper` 33,357 on both sides, Nov 2). (Corrected Nov 2 by #154/#156's side-by-side check: this line put `is:reprint`'s one card down to Sticker sheet too, but Sticker sheet isn't a reprint: `is:reprint -!"Sticker sheet"` still gives 16,076 here.) Timing on the full card database: `is:reprint` and `is:firstprint` 1.7–1.9 s each when the flag was read from the stored card object, 0.6–0.7 s since it has a lookup column of its own (`reprint`, #42 review), `is:unique` 0.6 s, `is:paperart` 1.2 s; `npm run search -- --every-word`: 249 searches, 0 slow, 0 refused.

**New printings** (#126; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards unless they say printings; Scryfall's whole `new:art`, `new:frame`, `new:rarity`, `new:flavor` and `-new:artist` printing lists (`--unique prints --extras`, `game:paper`) were paged through its API and compared one by one with ours; ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `new:art`; `-new:art` | 33,292; 18,095 | 33,338; 18,047 |
| `new:artist`; `-new:artist` | 33,356; 1,217 | 33,357; 1,206 |
| `new:art -new:artist` | 1,156 | 1,206 |
| `new:rarity`; `-new:rarity` | 33,159; 19,171 | 33,349; 19,021 |
| `new:flavor`; `-new:flavor` | 21,291; 23,459 | 21,289; 23,473 |
| `new:frame`; `-new:frame` | 33,145; 18,110 | 33,339; 18,032 |
| `new:art is:reprint` | 5,746 | 5,747 |
| `new:flavor e:m15 is:reprint` (the guide's example) | 28 | 28 |
| `rarity:common e:ima new:rarity` (the guide's example) | 28 | 28 |
| Printings: `new:art`; `new:frame`; `new:rarity`; `new:flavor`; `-new:artist` | 51,513; 43,018; 37,683; 27,860; 2,716 | 51,904; 44,093; 39,121; 27,938; 2,673 |
| Printings in both lists | | 51,285; 42,764; 37,356; 27,725; 2,596 |

- **The first printing at a value.** Each word finds, for each value a card has had, the one printing that was the card's first with it, among all its printings whatever the rest of the search matches: `!"Shivan Dragon" new:art` gives 11 of its 54 printings (lea 174, 7ed 218, drb 13, prm 62535, slc 1993, sld 716, p30h 4★, p30t 2, sld 1709, sld 2759 and 7180), `new:frame` 4 (lea 174 in 1993, 5ed 267 in 1997, 8ed 221★ in 2003, m15 281 in 2015; the inverted frame is a frame effect, not a frame), `new:rarity` 2 (lea 174, rare; fdn 206, its first uncommon), `new:flavor` 7 (lea 174, 7ed 218, p9ed 219 in Russian, ps11 120 in Spanish, m20 335, sld 1709, sld 2759). A printing with no value is never new: `!Whiteout new:art` finds ice 275, not mb2 77, which has no art; `!Whiteout new:flavor` nothing. The art is the front face's (`illustration_id`, as `illustrations` counts it). Two printings out the same day with different values are both new (sld 2759 and 7180, two artworks).
- **The oldest by release date**, for `new:art`, `new:frame` and `new:flavor`, whatever Scryfall's `reprint` flag says: `!"Abhorrent Overlord" new:frame` finds pths 75★, a reprint six days older than the new ths 75; `!"Diregraf Ghoul" new:frame` finds pisd 97 (2003 frame), out six days before isd 97, also in the 2003 frame; `!"Silver Drake" new:art` finds pmei 2000-2, a year before pls 125. So `is:firstprint` (the flag, "Reprints and first prints") is not the first at anything.
- **`new:rarity` puts the new printing first**, whatever its date ("reprint cards printed at a new rarity for the first time", the guide says): `!"Diregraf Ghoul" new:rarity` finds isd 97, not pisd 97; `!"Silver Drake" new:rarity` pls 125, not pmei 2000-2; `!"Abhorrent Overlord" new:rarity` ths 75, not pths 75★. Then the oldest.
- **Printings out the same day** with the same value: Scryfall counts exactly one first (none of 10,212 such artworks in our card file has two of its printings in Scryfall's `new:art` list). The lowest Scryfall ID alone is that one for 51% of them. Of the orders tried, the one that matches most goes by the `reprint` flag (new first: `!"Spellbook Vendor" new:art` finds woe 31, not the reprints pwoe 31p and 31s, the same day, with lower IDs; `!"Trophy Mage" new:art` aer 48, not paer 48), then the number in the collector number (`!"Nissa, Worldsoul Speaker" new:art` finds drc 13, not drc 29; `!"Doubling Season" new:art s:fdn` fdn 428, not 438), then not a variation (`!"Storm Crow" new:art s:por` finds por 69, not por 69d), then the Scryfall ID (7ed 218 before 218★, 8ed 221★ before 221): 10,004 of the 10,212 artworks (98%). The same order matches `new:frame` and `new:flavor` best; adding "not a promo" made `new:frame` worse (42,557 printings in both lists, from 42,764). `new:rarity`'s ties go by not a promo first: `!"Shelob, Child of Ungoliant" new:rarity` finds ltr 230, though `new:art` and `new:frame` find pltr 230s, all three new and out the same day; with "not a promo" before the collector number, 7,215 of 7,248 rarity ties match (99.5%), 6,962 without. The 2% left (half of them `new:art` in Streets of New Capenna, where Scryfall counts the promo psnc 240s first and not the new snc 240) weren't explained.
- **Flavour text** is compared on its letters and digits alone, whatever their case: `!"Shivan Dragon" new:flavor` leaves out 5ed 267, whose "most dragons" was lea 174's "most Dragons", and `!"Diabolic Machine" new:flavor` finds drk 101 alone, 4ed 314 breaking its line before the speaker's name where drk 101 has a space. Only the front face's counts: `!"Jade Seedstones" new:flavor` finds nothing, its flavour text being on the back; `!"Legion's Landing" new:flavor` finds xln 22, its front face's. (Read in small letters from every face, 490 printings were new here and not on Scryfall, in no list of its; from the front face with spaces folded, 271; letters and digits alone, 88, most of them memorabilia such as ovnt and pcel.)
- **Art-series cards and card fronts are never new**: `layout:art_series new:art`, `new:frame`, `new:rarity`, `new:flavor` and `-new:artist` give nothing (`--extras`), nor `layout:front_card new:art`. Tokens, emblems and planes are (`layout:token new:art` gives 1,544 of 3,089 tokens).
- **`new:artist` doesn't find the first printing by each artist.** The guide's example `new:art -new:artist` is "new art by the same artist", and that is what `-new:artist` mostly finds: `!"Shivan Dragon" new:artist` gives 52 of its 54 printings, all but sld 7180 (Ian Miller's second artwork, out the same day as sld 2759) and prm 62535 (Donato Giancola's second, digital); `!Whiteout new:artist` finds all three, mb2 77 with no art among them. In paper, `-new:artist` gives 2,578 printings, 2,498 of them `new:art`. The other 80 aren't new art and weren't explained: some are new printings out the same day as another with their art (woe 327 beside woe 31, dmu 434 beside dmu 174), some reprints (Boros Signet clu 220, though rvr 251 before it has the same art and artist and is `new:artist`).
- **Digital printings count**: `!"Shivan Dragon" new:art` finds prm 62535 (Magic Online, 2017), not dmr 135 (paper, 2023), with the same art; `!Whiteout new:rarity` finds the digital me2 185, its first common, not mb2 77. Our card file holds paper printings only (decision 31).
- **Values and comparisons:** `new:rarity`, `art`, `artist`, `flavor` and `frame` (any case: `new:ART`); `new=art` as `new:art`; `new!=art` and `new>art` find nothing; `new:abc` and `new:flavour` are ignored ("Checking if cards have a new “abc” is not supported"), and `new:/art/` ("Unknown regular expression keyword “new”"). `!"Shivan Dragon" -new:art` finds the card through its other printings. `new:language` finds `lea 174` and `fbb 177` (French) of Shivan Dragon's printings.
- **What we do (#126):** all of the above, in `src/db/search/new-printings.ts`: each word is the first printing of the card with each value (`firstWith`), from the printings search reads (never a content-warning or missing one), leaving out art-series cards and card fronts; the oldest first, and of a day's ties the order above (`BY_DATE`); `new:rarity` the new printing first, then the oldest, then not a promo (`NEW_FIRST`). `new:art` reads the front face's art; `new:flavor` the front face's flavour text in small letters, its letters and digits alone; `new:frame` the frame; `new:artist` is true unless the printing is new art by an artist (as `a:` reads the name, every face's) the card had before. `new:language` stays ignored for lack of every language's printings (#108). **Not followed:** `new!=art` and `new>art` are ignored with a warning (`new: takes only ":", "="`) where Scryfall finds nothing. Scryfall counts digital printings, which we don't load, so ours finds as new 401 printings whose art, 1,085 whose frame, 1,446 whose rarity and 88 whose flavour text Scryfall counts first on a printing we don't have: a digital one, in each case checked (`!"Shivan Dragon" new:art` finds dmr 135 here; Skullclamp's second art came first on vma 281, Hymn to Tourach's on prm 43634). Of the day's ties, ours and Scryfall's pick differ for 218 artworks, 244 frames, 319 rarities and 125 flavour texts; `-new:artist`'s 80 printings above aren't followed (`-new:artist` here finds 2,673 printings, 2,596 of them Scryfall's). Timing on the full card database, each alone with `include:unstocked`: `new:art`, `new:frame` and `new:flavor` 1.0–1.1 s, `new:rarity` 1.5 s (it reads every printing's flag from the stored card object), `new:artist` 1.7 s (two firsts); all five in one search 4.3 s, marked slow. Since the reprint flag has a lookup column of its own (#42 review), `new:art`, `new:frame` and `new:rarity` take 0.7–0.8 s, `new:flavor` 1.1 s, `new:artist` 1.5 s, and all five in one search 2.0 s (4.5 s before, both on one copy of the full card database); `npm run search -- --every-word`: 254 searches, 0 slow, 0 refused.

**Land nicknames** (#127; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards unless they say printings (`--unique prints`, then with `--extras`); ours from the full card database, loaded from Scryfall's Nov 2 card file, with its Nov 2 Oracle Tags file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:fetchland`, `has:fetchland` | 10 (106 printings; 111 with extras) | 10 (106; 111) |
| `is:dual` | 10 (59 printings; 112 with extras) | 10 (59; 112) |
| `is:shockland` | 10 (201 printings; 201 with extras) | 10 (201; 201) |
| `is:checkland` | 10 (248 printings; 248 with extras) | 10 (248; 248) |
| `is:painland` | 10 (215 printings; 248 with extras) | 10 (215; 248) |
| `not:fetchland`, `-is:fetchland` | 33,347 | 33,348 |
| `is:fetchland t:basic` | 0 | 0 |
| `is:shockland s:ecl` | 10 printings | 10 printings |
| `is:fetch`, `is:shock` | ignored: "Checking if cards are “fetch” is not supported" | ignored: unknown value |
| `is:/fetch/` | ignored: "Unknown regular expression keyword “is”" | ignored |

- **Each list is its cycle tag's cards, exactly.** Scryfall's 10 cards for each word are the 10 the matching cycle tag holds in the Oracle Tags file, each through its child tags where it has them: `is:fetchland` is `cycle-fetchland` (Onslaught's 5 and Zendikar's 5, `cycle-ons-fetchland` and `cycle-zen-fetchland`), `is:dual` `cycle-abu-dual-land` (the 10 Alpha duals; the wider `cycle-dual-land` holds 55 child tags), `is:shockland` `cycle-rav-shockland`, `is:checkland` `cycle-checkland` (`cycle-m10-checkland` and `cycle-isd-checkland`), `is:painland` `cycle-painland` (`cycle-ice-painland` and `cycle-apc-painland`); every name compared with Scryfall's list of names.
- **A card is matched through all its printings**, reversible ones too: `is:shockland s:ecl` finds the 5 Lorwyn Eclipsed shocklands and their 5 reversible printings named "Steam Vents // Steam Vents" and so on (ecl 348), whose two sides share the card's oracle ID. With extras, the memorabilia printings are found as well: the World Championship decks (wc97–wc04), Pro Tour Collector Set (ptc), the gold-bordered Collectors' Editions (ced, cei), 30th Anniversary Edition (30a) and the Legacy Championship and Eternal Weekend prizes (olgc, olep).
- No value or pattern: `has:` and `not:` work as for every `is:` word.
- **What we do (#127):** all of the above. The lists are in `data/land-lists.json`, one entry each: the nickname (the `is:` word's own value, not an alias), the cycle tag it was first filled from, and the card names, checked when the file is read (`src/lib/land-list-file.ts`). `src/db/search/land-lists.ts` finds the printings of the cards whose full name is on the list, by the card (its oracle ID), so the reversible printings come too. `npm run search -- --every-word` names each listed card no searchable printing has, and fails then: a typo or a renamed card. **Not followed:** `is:fetch` and other values Scryfall doesn't know are ignored as unknown values. `not:fetchland` differed by the 1 card `game:paper` itself did ("Print counts", Sticker sheet), until #158: 33,347 on both sides (Nov 2). Timing on the full card database: each word 0.45 s, `not:fetchland` 1.5 s; `npm run search -- --every-word`: 291 searches, 0 slow, 0 refused, 0 land list names matching no card.

Eight more land nicknames (#128; measured Nov 2, 2026, as above):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:bikeland`, `is:cycleland`, `is:bicycleland` | 10 (129 printings; 129 with extras) | 10 (129; 129) |
| `is:bondland`, `is:crowdland`, `is:bbdland`, `is:battlebondland` | 10 (73 printings; 73 with extras) | 10 (73; 73) |
| `is:bounceland`, `is:karoo`, `has:karoo` | 17 (254 printings; 254 with extras) | 17 (254; 254) |
| `is:canopyland`, `is:canland` | 6 (35 printings; 35 with extras) | 6 (35; 35) |
| `is:creatureland` | 50 (308 printings); with extras 53 cards, 322 printings | 50 (308); 53, 322 |
| `is:fastland` | 10 (76 printings; 76 with extras) | 10 (76; 76) |
| `is:filterland` | 22 (261 printings; 265 with extras) | 22 (261; 265) |
| `is:gainland` | 15 (244 printings; 244 with extras) | 15 (244; 244) |
| `not:karoo`, `-is:bounceland` | 33,340 | 33,341 |
| `is:bike`, `is:filter` | ignored: "Checking if cards are “bike” is not supported" | ignored: unknown value |

- **Four lists are a cycle tag's cards:** `is:bikeland` is `cycle-dual-cycling-land` (Amonkhet's 5, through `cycle-akh-dual-cycling-land`, and 5 later ones), `is:bondland` `cycle-bondland` (`cycle-bbd-bond-land` and `cycle-cmr-bond-land`), `is:canopyland` `cycle-horizon-land`, `is:fastland` `cycle-fastland` (`cycle-som-fastland` and `cycle-kld-fastland`).
- **Four follow Scryfall's cards, as no cycle tag holds them:**
  - `is:bounceland`: Ravnica's 10 (`cycle-rav-bounceland`), Visions' 5 (`cycle-vis-karoo-land`), Arid Archway and Guildless Commons. The Oracle tag `bounceland`, which isn't a cycle tag, holds exactly these 17.
  - `is:creatureland`: the Oracle tag `creatureland` (not a cycle tag; `cycle-dual-creatureland`, `cycle-ulg-creatureland` and `cycle-afr-creatureland` under it) less 5 cards Scryfall's list leaves out: Ba Sing Se, Hostile Hostel // Creeping Inn, Shifting Woodland, The Belligerent and Useless Island and Westvale Abbey // Ormendahl, Profane Prince. Our list holds 52 names: two are playtest cards Scryfall finds only with extras (The Goblin Sparring Grounds, unk RL01f, and The Magical City, New, unk RL01b). With extras, Scryfall's 53 cards are those 52 and the Mutavault token card (tecl 11), named as the land is, which ours finds by its name too. `is:manland` gives the same 50 cards (`is:manland -is:creatureland` and `is:creatureland -is:manland` find none), as the tag's aliases say (`man land`, `manland`). So `manland` is `creatureland`'s alias in `words.ts`, not a rule of its own (#131).
  - `is:filterland`: `cycle-hybrid-filterland` (Shadowmoor's and Eventide's 10), `cycle-ody-filterland` (Odyssey's 5 and Fallout's 5), Crystal Quarry and Cascading Cataracts. The Oracle tag `filterland` holds these 22 and 51 more cards that filter mana another way (Cabal Coffers, Nykthos, Shrine to Nyx, the Homelands trilands, the Time Spiral storage lands and others).
  - `is:gainland`: Khans of Tarkir's 10 (`cycle-ktk-gainland`) and Zendikar's 5 refuges (`cycle-zen-refugeland`). Scryfall leaves out `cycle-msh-gainland` (the 10 Marvel ones) and `cycle-tmt-gainland` (the 5 Ninja Turtles ones), which the Oracle tag `gainland` holds beside them and 24 more.
- Each alias finds what its word does; with extras, the memorabilia printings come too, as for #127's lists.
- **What we do (#128):** all of the above, as for #127's lists: one entry each in `data/land-lists.json`, with `tag` for the four filled from a cycle tag and none for the four that follow Scryfall's cards. **Not followed:** `is:bike` and other values Scryfall doesn't know are ignored as unknown values; `not:karoo` differs by the 1 card `game:paper` itself does. Timing on the full card database: each word 0.45–0.56 s, `not:karoo` 1.6 s; `npm run search -- --every-word`: 304 searches (with #130's words), 0 slow, 0 refused, 0 land list names matching no card.

The last nine land nicknames (#129; measured Nov 2, 2026, as above):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:pathway`, `has:pathway` | 10 (50 printings; 50 with extras) | 10 (50; 50) |
| `is:scryland` | 10 (279 printings; 279 with extras) | 10 (279; 279) |
| `is:surveilland` | 10 (41 printings; 41 with extras) | 10 (41; 41) |
| `is:shadowland`, `is:snarl` | 10 (191 printings; 191 with extras) | 10 (191; 191) |
| `is:slowland` | 10 (128 printings; 128 with extras) | 10 (128; 128) |
| `is:storageland` | 12 (41 printings; 41 with extras) | 12 (41; 41) |
| `is:tangoland`, `is:battleland` | 10 (217 printings; 217 with extras) | 10 (217; 217) |
| `is:tricycleland`, `is:trikeland`, `is:triome` | 10 (47 printings; 47 with extras) | 10 (47; 47) |
| `is:triland` | 10 (180 printings; 180 with extras) | 10 (180; 181 with extras) |
| `not:triland`; `-is:storageland` | 33,347; 33,345 | 33,348; 33,346 |
| `is:storage`, `is:tri`, `is:scry`, `is:snarls`, `is:triomes` | ignored: "Checking if cards are “storage” is not supported" | ignored: unknown value |

- **Seven lists are a cycle tag's cards:** `is:pathway` is `cycle-pathway` (`cycle-znr-pathway` and `cycle-khm-pathway`), `is:scryland` `cycle-block-ths-scry-land` (Theros block's 10 temples), `is:surveilland` `cycle-dual-surveil-land` (Murders at Karlov Manor's 10; Scryfall leaves out the 5 of `cycle-sos-surveil-dual` and the 5 of `cycle-spm-surveil-dual`), `is:shadowland` `cycle-reveal-land` (`cycle-soi-reveal-land` and `cycle-stx-reveal-land`), `is:slowland` `cycle-slowland` (`cycle-mid-slowland` and `cycle-vow-slowland`), `is:tangoland` `cycle-tangoland` (Battle for Zendikar's 5, through `cycle-bfz-tangoland`, and 5 later ones) and `is:triland` `cycle-triple-tapland` (`cycle-ala-shardland` and `cycle-ktk-wedgeland`, the Shards of Alara and Khans of Tarkir three-colour taplands). `cycle-triland`, the triple-tapland tag's parent, holds 35 cards: these 10, the 10 triomes, the Homelands trilands (`cycle-hml-triland`), Invasion's sac-lands (`cycle-inv-sacland`) and Planeshift's lairs (`cycle-pls-lair`). Scryfall's `is:triland` finds only the 10.
- **Two follow Scryfall's cards, as no cycle tag holds them:**
  - `is:storageland`: Fallen Empires' 5 (`cycle-fem-storage-land`), Time Spiral's 5 (`cycle-tsp-storage-land`), Crucible of the Spirit Dragon and Mage-Ring Network. The Oracle tag `storage-land`, which isn't a cycle tag, holds these 12 and 8 more: Mercadian Masques' 5 (`cycle-mmq-storage-land`), Throne of Makindi, City of Shadows and Mirrodin's Core.
  - `is:tricycleland`: Ikoria's 5 triomes (`cycle-iko-triome`) and Streets of New Capenna's 5 (`cycle-snc-triland`). The tags `tricycle-land` (a child of `cycle-triland`, its slug not a cycle tag's, holding these 10 through those two child tags) and `triome` hold exactly these 10.
- Each alias finds what its word does.
- **What we do (#129):** all of the above, as for #127's lists: one entry each in `data/land-lists.json`, with `tag` for the seven filled from a cycle tag and none for `storageland` and `tricycleland`. **Not followed:** with extras, `is:triland` finds 1 printing more than Scryfall's: Savage Lands fmsc 55, a memorabilia front card (`layout:front_card`) named as the land, with its own oracle ID. Ours finds every printing of a listed name; Scryfall's `!"Savage Lands"` finds it too, but its `is:triland` doesn't, though its `is:creatureland` finds the Mutavault token card (tecl 11) named as that land (#128). No other front card is named as a listed land. `is:storage` and other values Scryfall doesn't know are ignored as unknown values; `not:triland` and `-is:storageland` differ by the 1 card `game:paper` itself does. Timing on the full card database: each word 0.44–0.51 s, `not:triland` 1.5 s; `npm run search -- --every-word`: 313 searches, 0 slow, 0 refused, 0 land list names matching no card.

**Commander roles** (#130; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards, ours with an area that holds no shop; ours from the full card database, loaded from Scryfall's Nov 2 card file; the `is:brawler` and `is:duelcommander` rows measured again on both sides Nov 3, 2026, for #168, Scryfall's counts as on Nov 2, and the `restricted:` rows added; ours then on Default Cards `default-cards-20261102220652`, imported Nov 3, 12:05 AM):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:commander`, `has:commander`, `is:COMMANDER` | 3,809 | 3,809 |
| `not:commander`, `-is:commander` | 29,548 | 29,550 |
| `is:commander -t:creature`; `is:commander -t:legendary` | 117; 0 | 117; 0 |
| `is:commander -f:commander`; `is:commander banned:commander` | 312; 0 | 312; 0 |
| `t:legendary t:creature -is:commander` | 42 | 42 |
| `is:brawler`, `is:brawlcommander`, `has:brawler` | 2,306 | 2,306 (2,315 before #168) |
| `not:brawler` | 31,051 | 31,052 |
| `is:brawler -is:commander`; `is:commander -is:brawler` | 228; 1,731 | 228; 1,731 |
| `f:brawl t:legendary t:creature -is:brawler`; `f:brawl t:planeswalker -is:brawler` | 26; 5 | 26; 5 |
| `restricted:competitivebrawl`; `f:brawl restricted:competitivebrawl`; `restricted:competitivebrawl is:brawler` | 11; 9; 0 | 11; 9; 0 |
| `is:duelcommander` | 3,439 | 3,438 (3,465 before #168) |
| `not:duelcommander` | 29,918 | 29,920 |
| `is:duelcommander -is:commander`; `is:commander -is:duelcommander` | 7; 377 | 6; 377 |
| `f:duel t:legendary t:creature -is:duelcommander` | 57 | 57 |
| `restricted:duel`; `restricted:duel is:duelcommander` | 27; 0 | 27; 0 |
| `is:oathbreaker`; `not:oathbreaker` | 295; 33,062 | 295; 33,063 |
| `f:oathbreaker t:planeswalker -is:oathbreaker`; `t:planeswalker -is:oathbreaker` | 15; 27 | 15; 27 |
| `is:partner`, `has:partner`, `is=partner` | 228 | 228 |
| `not:partner` | 33,129 | 33,130 |
| `is:partner -kw:partner` | 104 | 104 |
| `is:partners`, `is:edhcommander` | ignored: "Checking if cards are “partners” is not supported" | ignored |

- **`is:commander`** finds the cards that can be your commander: those whose front face is a legendary creature (`t:legendary t:creature -is:commander` is the 42 flip and transforming cards whose front isn't one, such as Akki Lavarunner, and meld results such as Brisela, Voice of Nightmares), a legendary Vehicle or Spacecraft with power and toughness (Esika's Chariot, Starship Enterprise; not The Eternity Elevator or Deep Space 9, which have none), a Background (Agent of the Iron Throne), a card whose rules text says "~ can be your commander" (Daretti, Scrap Savant; `o:"can be your commander" -is:commander` finds nothing) or a planeswalker that is a creature off the battlefield (Grist, the Hunger Tide). Every one is legendary (`is:commander -t:legendary` finds nothing). A card banned in Commander isn't one (Griselbrand), but one legal nowhere is (Acornelia, Fashionable Filcher, from an Un-set; the Star Trek cards not yet out).
- **`is:brawler`** (`is:brawlcommander`) finds the same leaders and any planeswalker (Teferi, Hero of Dominaria), but no Background, legal in Brawl: `is:brawler -f:brawl` and `is:brawler t:background` find nothing. Scryfall leaves out 9 more, legal in Brawl: Ragavan, Nimble Pilferer; Light-Paws, Emperor's Voice; Old Stickfingers; Rusko, Clockmaker; Spider-Man 2099; Yuriko, the Tiger's Shadow; Ajani, Nacatl Pariah; Tamiyo, Inquisitive Student; and Wrenn and Six. #130 thought no field in the card data marks them; #168 found they are the cards restricted in Competitive Brawl, which there means banned as commander (Wizards' list, [magic.wizards.com/en/banned-restricted-list](https://magic.wizards.com/en/banned-restricted-list), read Nov 3, 2026: 12 cards, of which Nadu, Winged Wisdom and Oko, Thief of Crowns are banned in Brawl and Tajic, Legion's Valor has no paper printing). Scryfall applies that list to `is:brawler`, though Brawl's own list has no such section: `restricted:competitivebrawl is:brawler` finds nothing.
- **`is:duelcommander`** finds the same leaders, no Background unless it is a creature (Faceless One), legal in Duel Commander: `is:duelcommander -f:duel` finds nothing, and `is:duelcommander -is:commander` the 7 cards banned in Commander but not in Duel Commander (Griselbrand). Scryfall leaves out 27 more, legal there: Duel Commander's list of cards banned as commander (Derevi, Empyrial Tactician; Edgar Markov; Geist of Saint Traft; Oloro, Ageless Ascetic; Shorikai, Genesis Engine; The Fantasticar; Dihada, Binder of Wills; Minsc & Boo, Timeless Heroes; and 19 others), exactly the 27 on the format's published list ([duelcommander.org/banlist](https://www.duelcommander.org/banlist/), last updated July 27, 2026, read Nov 3). #130 thought no field marks them; #168 found the card data gives each as restricted in Duel Commander (`restricted:duel` gives the 27, and `restricted:duel is:duelcommander` nothing). It finds The Eternity Elevator, a Spacecraft with no power or toughness, which `is:commander` and `is:brawler` don't.
- **`is:oathbreaker`** finds the planeswalkers in front, legal in Oathbreaker: `is:oathbreaker -t:planeswalker` and `-f:oathbreaker` find nothing; `f:oathbreaker t:planeswalker -is:oathbreaker` is the 15 cards with a planeswalker back only (Jace, Vryn's Prodigy) or a battle in front, and Urza, Planeswalker, a meld result.
- **`is:partner`** finds the legendary cards that pair with another commander: those with Partner (its variants such as Friends forever too, which the card data lists as Partner), Partner with, Choose a Background or Doctor's companion, every Background, and the Time Lord Doctors a Doctor's companion pairs with (The First Doctor; `t:doctor -is:partner` gives 27 other Doctors, such as The Doctor, EMH). The 10 cards with Partner with that aren't legendary (Chakram Slinger) aren't (`kw:partner -is:partner`).
- None takes a value; `has:` and `not:` work as for every `is:` word; capitals don't matter.
- **What we do (#130):** all of the above, in `src/db/search/commander-roles.ts`, each a rule from the card's front type line, rules text (`~ can be your commander`; `As long as ~ isn't on the battlefield, it's a … creature`), keywords, meld role and legalities (`src/db/search/legality.ts`, shared with `f:`). **What we do (#168):** `is:brawler` leaves out a card restricted in Competitive Brawl, and `is:duelcommander` one restricted in Duel Commander: the two lists of cards banned as commander, read from the card's legalities as Scryfall gives them (Ronny, Nov 2, 2026, asked for Scryfall's cards; #130 had counted them in, as no field seemed to mark them). So no list is kept in the repository: a later change to either list reaches us with the next card import. **Not followed:** The Eternity Elevator as `is:duelcommander`, one card against the rule its other two words follow (Ronny, Nov 2, 2026: no one-card exception). `is=partner` is `is:partner` here, as on Scryfall (Ronny, Nov 2, 2026; built ignoring `is=` with a warning). The other counts differ by the 1 or 2 cards `game:paper` itself does ("Print counts"). Timing on the full card database: `is:commander` 0.8 s, `not:commander` 1.2 s, `is:brawler` 0.6 s, `is:duelcommander` 0.7 s, `is:oathbreaker` and `is:partner` 0.3 s; `npm run search -- --every-word`: 291 searches, 0 slow, 0 refused.
**Card shapes** (#131; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards, ours with an area that holds no shop; ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:frenchvanilla`, `has:frenchvanilla`, `is:FRENCHVANILLA` | 1,089 (2,761 printings); with extras 1,366 | 1,090 (2,775); 1,366 |
| `not:frenchvanilla` | 32,268 | 32,269 |
| `is:frenchvanilla -is:vanilla`; `is:vanilla -is:frenchvanilla` | 1,089; 362 | 1,090; 362 |
| `is:frenchvanilla -t:creature`; `is:frenchvanilla t:land`; `is:frenchvanilla -kw:flying` | 0; 0; 775 | 0; 0; 775 |
| `is:frenchvanilla t:token`, with extras | 272 | 272 |
| `is:modal`, `has:modal` | 820 (2,349 printings); with extras 888 | 820 (2,350); 888 |
| `not:modal` | 32,537 | 32,538 |
| `is:modal o:"choose one"`; `is:modal -o:"choose one"`; `o:"choose one" -is:modal` | 691; 129; 48 | 691; 129; 48 |
| `is:modal kw:spree`; `kw:spree -is:modal`; `is:modal kw:escalate`; `is:modal t:siege` | 21; 0; 9; 1 | 21; 0; 9; 1 |
| `is=modal` | 820 | 820 |
| `is:etb`, `has:etb` | 7,780; with extras 8,066 | 7,780; 8,065 |
| `not:etb` | 25,577 | 25,578 |
| `is:etb -o:"enters"`; `o:"enters" -is:etb` | 641; 0 | 641; 0 |
| `is:etb -fo:"enters"`; `not:etb fo:"enters"`; `is:etb t:land` | 0; 0; 721 | 0; 0; 721 |
| `is:companion`, `has:companion`, `is=companion` | 10 (85 printings); with extras 13 | 10 (85); 12 |
| `not:companion` | 33,347 | 33,348 |
| `is:companion -kw:companion`; `kw:companion -is:companion` | 0; 0 | 0; 0 |

- **`is:frenchvanilla`** finds the creatures (any face; no land: `is:frenchvanilla t:land` finds nothing) whose rules text is keyword abilities alone. Scryfall's rule, worked out by comparing its 1,089 cards' names with every creature's rules text, reminder text included: the front face has rules text, and every line of every face starts with one of the card's keywords (as the card data lists them), followed by the line's end, a cost of mana symbols (Cycling {2}; then the line's end, reminder text, " — " as in Prototype {1}{B} — 1/1, or a comma and no second cost), an em dash (Escape—{3}{R}{G}, Exile three other cards …; Ward—Pay 2 life.), a comma (Flying, protection from red) or reminder text. So a vanilla creature isn't one (`is:frenchvanilla -is:vanilla` is all 1,089), nor these, each checked on Scryfall: a keyword's longer phrase starting a line (Black Knight's "Protection from white", Frogmite's "Affinity for artifacts", and lines starting "Partner with" or "Enchant"); a number after the keyword (Arcbound Worker, "Modular 1"; Bushido, Soulshift, Rampage, Fading, Toxic, Backup and other number keywords likewise, though Arcbound Wanderer's "Modular—Sunburst" is one); a semicolon (Bayou Dragonfly, "Flying; swampwalk"; Kjeldoran Skycaptain); a line of reminder text alone (Boros Recruit's hybrid reminder, Vault Skirge's Phyrexian one); an activated keyword ability (Geyser Leaper, "Waterbend {4}: …"; Yue, the Moon Spirit, "Waterbend {5}, {T}: …"); an Adventure creature, whose spell has other text (Amethyst Dragon // Explosive Crystal); and Djinn of Fool's Fall ("Flying", "Plot {3}{U}"), which has the shape: Scryfall doesn't count Plot. A later face with no rules text is passed over (with extras, the double-faced token Soldier // Soldier, tgk1 2: Lifelink, then nothing), a front face with none isn't (Goblin // Soldier, tgk1 4).
- **`is:modal`** finds the cards with a line of modes, on any face: a line starting with a bullet "•" (the Charms and Commands, Barrensteppe Siege, Battle of Hoover Dam; the Fate Reforged Sieges have none), Spree's "+ {1} — …" (`kw:spree -is:modal` finds nothing) or a paw-print cost (Season of Gathering's "{P}{P} — …"). A card that chooses one of some cards (Blackmail, "you choose one of them") isn't (`o:"choose one" -is:modal`, 48 cards); one with modes and no "choose one" is (`is:modal -o:"choose one"`, 129: "Choose two —", "Choose one or both —", the Seasons). Every one of the 820 names matches.
- **`is:etb`** is exactly `fo:enters`: the rules text, reminder text included, says "enters" (`is:etb -fo:"enters"` and `not:etb fo:"enters"` find nothing). `is:etb -o:"enters"` is the 641 cards with it in reminder text alone (Accomplished Automaton's Fabricate, Arcbound Worker's Modular).
- **`is:companion`** is exactly `kw:companion`: the 10 cards with the Companion keyword (Lurrus of the Dream-Den), not Doctor's companion (Ace, Fearless Rebel).
- None takes a value; `has:` and `not:` work as for every `is:` word; capitals don't matter. `is:manland` is `is:creatureland`'s alias (#128's "Eight more land nicknames"), not a rule.
- **What we do (#131):** all of the above, in `src/db/search/card-shapes.ts`, each a rule from the card's type line, rules text with reminder text (`face_full_oracle_text`) and keywords (`folded_keywords`). **Not followed:** `is:frenchvanilla` finds Scavenger Regent, whose reversible printing (Scavenger Regent // Exude Toxin // Scavenger Regent, two creature sides, "Flying" and "Ward—Discard a card.") has no Adventure spell, where Scryfall reads the card's Adventure; with extras, `is:companion` misses The Companion of the Wilds (unk), a playtest card whose "Old Companion —" isn't in its keywords, and `is:etb` 1 card. `is=modal` and `is=companion` are `is:modal` and `is:companion` here, as on Scryfall (Ronny, Nov 2, 2026; built ignoring them). The printing counts differ as for every search ("Print counts": `kw:flying t:creature` gives 9,151 printings there, 9,161 here), and the `not:` counts by the 1 card `game:paper` itself does. Timing on the full card database: `is:frenchvanilla` 1.0 s, `not:frenchvanilla` 1.8 s, `is:modal` 0.4 s, `is:etb` 0.6 s, `is:companion` 0.1 s; `npm run search -- --every-word`: 308 searches, 0 slow, 0 refused, 0 land list names matching no card.

**Printing nicknames** (#132; all measured Nov 2, 2026, with `npm run scryfall:search`; counts compared as in `docs/agents/search-words.md`, in cards, ours with an area that holds no shop; ours from the full card database, loaded from Scryfall's Nov 2 card file):

| Search | Scryfall (`game:paper`) | Ours |
|---|---|---|
| `is:scryfallpreview`, `has:scryfallpreview` | 6 (7 printings); with extras 7 printings | 4 (4) |
| `not:scryfallpreview` | 33,356 | 33,357 |
| `is:scryfallpreview s:slz` | 0 | 0 |
| `is:ff`, `has:ff`, `is:FF` | 741 (1,194 printings) | 741 (1,199) |
| `not:ff`; `not:ff t:dragon` (`t:dragon` 428) | 33,022; 426 | 33,023; 426 |
| `is:ff s:fin`; `is:ff -s:fin`; `s:fin -is:ff`, `s:fic -is:ff`, `s:fca -is:ff` | 312; 445; 0 | 312; 445; 0 |
| `is:ff s:pfin cn:10s`; `is:ff t:token`; `is:extra is:ff` | 0; 23; 26 | 0; 23; 26 |
| `is:fbb`, `has:fbb` | 534 (1,001 printings) | 532 (997) |
| `is:fbb s:fbb`, `s:4bb`, `s:ren`, `s:rin`, `s:bchr` (printings) | 307, 378, 122, 69, 125: every printing of each | the same, less 4 with a content warning |
| `is:fbb -s:fbb -s:4bb -s:ren -s:rin -s:bchr`; `is:fbb lang:en` | 0; 0 | 0; 0 |
| `not:fbb`, `-is:fbb`, `-has:fbb` | 38,402, every card with extras | 38,395, every card with extras |
| `-is:fbb t:dragon` (`t:dragon` 428, with extras 467) | 467 | 467 |
| `is:fwb` | 295 (917 printings: Revised in German, French and Italian) | ignored |
| `not:fwb` | 33,357 | ignored |
| `is:extra`, `has:extra`, `is:EXTRA` | 6,030 (10,847 printings), with or without extras | 6,022 (10,820) |
| `not:extra`, `-is:extra`, with or without extras | 33,357 | 33,358 |
| `is:extra t:token`; `is:extra -t:token`; `is:extra is:funny`; `is:extra st:memorabilia` | 837; 5,193; 939; 3,781 | 837; 5,185; 938; 3,780 |
| `is:extra t:dungeon`; `is:extra s:plst`; `is:extra s:unk` | 1; 72; 521 | 1; 72; 521 |
| `is:contentwarning`; `is:contentwarning -is:extra`; `is:extra -is:contentwarning` | 7; 0; 6,023 (10,822 printings) | none searched (decision 49); 6,022 (10,820) |
| `is=extra` | 6,030 | 6,022 |

- **`is:scryfallpreview`** finds 7 printings: Archmage's Charm (h1r 7), Dig Through Time (uma 50), Goblin Cratermaker (grn 103 and its List printing, plst GRN-103), Kraul Stinger (war 165), Snarespinner (war 176) and Whirlwind Denial (sta 23). Scryfall's card data names Scryfall as the preview source of 325 printings of 111 cards, 321 of them Secret Lair's slz, previewed in August 2026, which `is:scryfallpreview s:slz` doesn't find; the other 4 are the ones above whose preview link is a Scryfall card page. The other 3 (uma 50, grn 103, plst GRN-103) have no preview in the card data at all. So Scryfall's search reads a list of its own, not the card data's preview.
- **`is:ff`** finds every printing with a promo type naming a Final Fantasy game (`ffi` to `ffxvi`): every printing of fin, fic and fca (`s:fin -is:ff` finds nothing), Secret Lair's Final Fantasy printings (Lightning Bolt sld 1871), the promos' (rfin, pmei, pf25, sch, pw25, ppro, pss5, pspl), and the tokens; not the fin prerelease promos, which carry none (Cloud, Midgar Mercenary pfin 10s). It doesn't show the tokens, which are extras (`is:extra is:ff` does).
- **`is:fbb`** finds every printing of the five foreign black-bordered sets, fbb (Revised), 4bb (Fourth Edition), ren (Renaissance), rin (Rinascimento) and bchr (Chronicles in Japanese), and no other: not El-Hajjâj's German Fourth Edition printing (4ed 134†), black-bordered too. It shows every extra, as `is:token` does, negated too: `t:goblin or is:fbb` gives 1,103 cards with or without extras (`t:goblin` 547, 576 with extras), ours 1,101 (the 2 with a content warning), and `not:fbb` is every card with extras.
- **`is:fwb`** finds Revised's printings in German, French and Italian (`is:fwb -s:3ed` finds nothing; `s:3ed -lang:en` is the same 917 printings). Scryfall's English card file, which we load, holds only Revised's English printings.
- **`is:extra`** finds the extras Scryfall hides by default, and shows them; negated, it finds the rest, with the extras still hidden (`not:extra` is the 33,357 cards a search shows with or without them). It finds Rules Lawyer by its judge promo (j17 9) and its Unfinity List printing, not its Unstable one, and no Dungeon but one (`is:extra t:dungeon`, 1). It finds the 7 cards with a content warning too (Cleanse, Crusade, …), so Scryfall counts them among the extras.
- None takes a value; `has:` and `not:` work as for every `is:` word; capitals don't matter.
- **What we do (#132):** `is:scryfallpreview`, `is:ff`, `is:fbb` and `is:extra`, in `src/db/search/printing-nicknames.ts`: Scryfall as the preview source with a Scryfall card page as the link; a promo type `ff` and a Roman numeral; the five set codes; and `extraPrinting`, the extras search hides (`src/db/search/extras.ts`, decision 59). `is:extra` and `is:fbb` show the extras, negated too, like `is:token` (`EXTRA_IS_WORDS` in `extras.ts`). `is:fwb` is ignored with a warning (decision 56): it needs Scryfall's card file in every language, as `lang:` and `is:englishart` do. **Not followed:** `is:scryfallpreview`'s 2 cards with no preview in the card data (Dig Through Time, Goblin Cratermaker), a list we can't read. `is:fbb` and `is:extra` miss the cards with a content warning, which search leaves out (decision 49): 2 for `is:fbb` (Crusade, Pradesh Gypsies), 7 for `is:extra`; `is:extra` missed 1 more, Secret Lair's Sticker sheet, which our extras rule didn't count as an extra until #158 (Nov 2: 6,023 here, 6,030 there, the 7 content warnings alone). Scryfall's `is:extra is:funny` gives 939 to our 938, as our `is:funny` misses Sticker sheet ("Kinds of set"). (Corrected Nov 2 by #154/#156's side-by-side check: this line said "a card `is:funny` misses", naming the sticker sheet and Baldur's Gate Wilderness from "Kinds of set"; it is Sticker sheet alone.) `is=extra` is `is:extra` here, as on Scryfall (Ronny, Nov 2, 2026; built ignoring it). The printing counts differ as for every search ("Print counts": `s:fin` gives 594 printings there, 598 here), and the `not:` counts by the 1 card `game:paper` itself does. Timing on the full card database: `is:scryfallpreview` 0.4 s (1.9 s before it read the preview date column first), `not:scryfallpreview` 1.1 s, `is:ff` 0.3 s, `not:ff` 1.0 s, `is:fbb` 0.01 s, `not:fbb` 0.5 s, `is:extra` 0.5 s, `not:extra` 0.9 s; `npm run search -- --every-word`: 321 searches, 0 slow, 0 refused, 0 land list names matching no card.

**Multi-face cards** (all measured):

| Search | Cards | What it shows |
|---|---|---|
| `!"Westvale Abbey" t:/land.*creature/` | 1 (q12) | `t:` matches the whole type line "Land // Legendary Creature — Demon", across both faces |
| `!"Westvale Abbey" pow=9` | 1 (q13) | Power is read from the back face too |
| `!"Westvale Abbey" -t:creature` | 0 (q14) | A negated word rejects the card if any face matches |
| `!"Ulvenwald Captive" c:c` | 1 (q15) | Colour matches either face (green front, colourless back) |
| `!"Westvale Abbey" o:/token(.\|\n)*indestructible/` | 0 (q38) | Rules text is searched one face at a time; a pattern can't run from one face into the other |
| `!"Fire // Ice" mv=2` | 0 (q37) | Mana value is the whole card's (4 for this split card), not each half's |
| `!"Lightning Bolt"` | 2 (q19) | An exact name matches one face's name |

**One stat against another** (#161; all measured Nov 2, 2026, near midnight, with `npm run scryfall:search`; ours from the full card database, loaded from Scryfall's Nov 2 card file, just after midnight; counts compared as in `docs/agents/search-words.md`):

- **A stat against another stat tests every pair of faces.** `pow>tou` compares any face's power with any face's toughness: Akki Lavarunner // Tok-Tok, Volcano Born (a flip card, 1/1 and 2/2) has no face with more power than toughness, but `!"Akki Lavarunner" pow>tou` finds it (Tok-Tok's 2 against Akki's 1), and so does `pow<tou`; `!"Nightmare Moon" pow>tou` finds Nightmare Moon // Princess Luna (6/6, back 4/4) by its front's 6 against its back's 4; `!"Bushi Tenderfoot" pow<tou` finds it (1/1 and 3/4). `!"Hinterland Logger" pow<tou` (2/1, back 4/2) finds nothing: no power is below a toughness. Loyalty too: `!"Nissa, Vastwood Seer" loy>pow` and `pow<loy` find it (a 2/2, back loyalty 3), as `!"Kytheon, Hero of Akros" loy>pow` does; `loy>pow` gives 13 cards, `pow>loy` none.
- **A stat against a number tests each face**, as before: `!"Westvale Abbey" pow=9` finds it (its back), `pow=7` doesn't.
- **`pt` is the front face's total, not each face's, and isn't added across faces.** `!"Akki Lavarunner" pt=2` finds it, `pt=3` and `pt=4` don't (nor `pt>2`); `!"Delver of Secrets" pt=2` finds it, `pt=3`, `pt=4` and `pt=5` don't (1/1, back 3/2); `!"Ulvenwald Captive" pt=3` finds it, `pt=6`, `pt=7` and `pt=10` don't (1/2, back 4/6); `!"Nightmare Moon" pt=12` finds it, `pt=8` doesn't; `!"Bruce Banner" pt=2` finds it, `pt=16` doesn't. A card whose front has no stats has no total: `!"Westvale Abbey" pt>=0` and `pt=16`, `!"Invasion of Zendikar" pt>=0` and `pt=8` find nothing. A card's own stats count (`!"Bonecrusher Giant" pt=7`). So `pt>=0` gives 18,738 cards where `pow>=0` gives 18,819 and `tou>=0` 18,822; with `is:transform`, 248 against `pow>=0`'s 330.
- **`pt` against another stat** compares the front total with any face's: `!"Ulvenwald Captive" pt<pow` and `pt<tou` find it (3 against the back's 4 and 6), `!"Bruce Banner" pow>pt` and `tou>pt` (the Hulk's 8 against Bruce Banner's 2), `!"Nissa, Vastwood Seer" pt>loy` (4 against 3), `!"Kytheon, Hero of Akros" pt=loy` (2/1 against 3); `!"Akki Lavarunner" tou>pt`, `!"Ulvenwald Captive" pt=tou` and `!"Westvale Abbey" pt>pow` find nothing.
- **A stat against itself is ignored:** `!"Akki Lavarunner" pow>pow`, `pow!=pow`, `pow=pow`, `pow>power` and `pt<powtou` each find it with "Invalid expression “pow>pow” was ignored. The sides of your comparison must be different." (naming the term); `!"Lightning Bolt" pow=pow` finds both Lightning Bolts.
- `!"Akki Lavarunner" -pow>tou` finds it: Scryfall drops a negated stat word (under "Sets, collector numbers, set types and oracle IDs", "Not followed"); ours finds nothing.
- **Ours beside Scryfall's**, each the same on both sides: `pow>tou` 3,919, `pow>tou t:creature` 3,857, `pow>tou -t:creature` 62, `pow>tou is:transform -t:token` 171, `pow>tou is:mdfc -t:token` 23, `pow>tou is:flip` 15, `pow>tou is:adventure` 35, `pow>tou is:meld` 5, `pow<tou` 5,251, `pow=tou` 9,992, `pt>=0` 18,738, `pow>=0` 18,819, `tou>=0` 18,822, `pt>=10` 1,965, `pt>tou` and `tou<pt` 17,697, `pt=tou` 1,083, `pow>loy` 0, `loy>pow` 13, and with `is:transform`, `is:mdfc` and `is:flip`, `pt>=0` 248, 50 and 20; every card search above gives Scryfall's answer but `-pow>tou`. Before #161 ours gave `pow>tou` 3,810, `pow<tou` 5,152 and `pow=tou` 9,959.
- **What we do (#161):** all of the above (`statCondition` in `src/db/search/stats.ts`): a stat against another stat tests every pair of the card's values, the card's own and each face's (`face_power`, `face_toughness`, `face_loyalty`); against a number, each value; `pt` is one value, the card's own power and toughness, else its first face's, added. A stat against itself, by any spelling, is ignored with a warning (`pow: the two sides compare the same stat`), negated too. A negated stat word still means "not". **Ticket statement corrected:** #161 asked whether `pt` adds across faces; it doesn't, nor does it read the back face at all, which ours did before.

## 3. Defaults

**Left out unless asked.**

- Extras. The guide: vanguards, planes, schemes, phenomena and cards from "memorabilia" sets are hidden "by default"; naming their type (`t:`) or their set shows them, and `include:extras` shows "absolutely every card" [syn-extras]. The API: `include_extras` covers "extra cards (tokens, planes, etc)" and is off by default [search]. The FAQ: oversized and joke cards are "on the site, but hidden from search results by default" [faq-hidden]. Measured: `t:pest` gave 8 cards (q17, where an extra unknown word was dropped), `t:pest include:extras` gave 11, adding two Pest tokens and the playtest card Bin Chicken (q26), and `t:pest t:token` gave the 2 tokens (q27). Naming the type is enough to show tokens.
- Joke ("funny") cards: only some are hidden. The guide says Un-cards, holiday cards and other funny cards "are findable with `is:funny` or mentioning their set" [syn-extras]; the FAQ says the same for holiday cards [faq-hidden]. Measured: `t:creature mv=3` gave 4,751 cards and `t:creature mv=3 -is:funny` gave 4,680, so 71 funny cards are in the default results (q23, q24). `t:creature mv=3 is:funny` gave 171 (q33), so 100 more are hidden. By set, the 171 are: Unknown Event playtest cards 74, Unstable 20, Unhinged 18, Unsanctioned 13, Mystery Booster 2 playtest cards 13, Unfinity 10, Mystery Booster playtest cards 2021 8, Unglued 7, Secret Lair 2, Ponies: The Galloping 1, Heroes of the Realm 3, a MagicFest 2026 playtest promo 1, Happy Holidays 1. The Un-sets plus Secret Lair and Ponies add up to exactly 71; two of them (Alexander Clamilton, Angelic Harold) are on the default first page; and Bin Chicken, a playtest card, is hidden (q01 against q26). So Un-set cards show by default, while playtest, holiday and Heroes of the Realm cards don't (inferred from these counts, then measured set by set: §2, "Extras").
- Online-only cards are shown: `-is:digital` removed 117 cards from `t:creature mv=3` (q25).
- Other languages: hidden unless `lang:` or the API's `include_multilingual` asks for them [search], [syn-lang].
- Rare variants such as the "Hairy Runesword": hidden unless the API's `include_variations` is on [search].
- The website does more than the API [search-lux]. When nothing matches it retries with `include:extras` and then `lang:any`; a search for only a set opens that set's page (with `unique:prints`); it suggests wider searches (with `o:changeling` or `unique:prints`, for example); with price words it may "swizzle" results to the cheapest printings; and it helps with spelling. The API does none of this.

**One result per card or per printing.** One per card: `unique=cards` is the default and "removes duplicate gameplay objects (cards that share a name and have the same functionality)"; `prints` returns every printing and `art` one per artwork [search]. Measured: `!"Lightning Bolt"` gave 2 cards, and 71 printings with `unique:prints` (q19, q20), digital ones included; 64 in paper (Nov 2, 2026: §2, "unique:prints").

**Which printing stands for a card.**

- Not documented. The form's "Prefer" menu defaults to `best`, labelled "Prefer No Preference" [adv]; `prefer:` changes it [syn-display].
- Measured: across 930 results from 10 of the searches, 850 (91%) showed the same printing as the Oracle Cards file, whose printings are "an attempt to return the most up-to-date recognizable version of the card" [bulk]. Examples that differ: Abrupt Decay shown from RTR (Oracle Cards: MM3), Abzan Charm from KTK (Oracle Cards: DMC). Lightning Bolt was MSC 806 (2026) in both.
- When a word filters printings, the printing shown is one that matched. Measured: `!"Lightning Bolt" usd>100` showed the Beta printing ($349.64), and `usd<1` showed MSC 806 ($0.82) (q21, q22). A 2017 post says price sorts on the website show the cheapest printings unless the search filters on printing details [b-cheapest].

**Default sort.** By name, A to Z, with direction `auto` [search]. Measured: the name order ignores spaces, punctuation, accents and case, so "Agents of HYDRA" comes before "Agent Venom", which comes before "A Good Day to Die" (q02). All 34 result pages saved here (3,140 cards) are in that order.

## 4. Nicknames: every `is:`, `not:` and `has:` word

Scryfall has no single list of these words. The tables join the guide [syn], the advanced form's 110 "criteria", each with a one-line description [adv], and words Scryfall uses in blog posts and FAQs. `is:` and `has:` are interchangeable (measured: `is:watermark` and `has:watermark` both gave 4,701, q31, q32), and `not:x` is `-is:x` [syn-neg]. "Documented" below means a sentence on the guide or a one-line description in the form; none comes with an exact rule. The last column says whether the card object has what's needed ([cards]; value counts measured in Default Cards).

**Card layout and faces**

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `split`, `flip`, `transform` (`tdfc`), `meld`, `leveler`, `mdfc` (`modaldfc`), `dfc`, `doublesided`, `adventure`, `class`, `prepare`, `augmentation` (blog: `augment`), `reversible`, `token`, `artseries`, `planar` | Documented [syn-faces], [adv], [layouts], [reqfmt] | Yes: `layout` and `card_faces` |
| `meldpart`, `meldresult` | Documented [syn-faces] | Yes: `all_parts[].component` |

**Rules ideas**

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `spell`, `permanent`, `historic`, `party` ("Clerics, Rogues, Warriors, or Wizards"), `outlaw` ("Assassins, Mercenaries, Pirates, Rogues, or Warlocks"), `bear` ("2/2/2"), `vanilla`, `frenchvanilla`, `modal`, `etb` ("an ETB effect"), `manland` (form: "Creature Land"), `companion` | One-liners [syn-spells], [adv] | Mostly: `type_line`, `oracle_text`, `keywords`, `power`, `toughness`, `cmc`. The exact tests (for `modal`, `etb`, `manland` or `frenchvanilla`, say) aren't published. Ours for `frenchvanilla`, `modal`, `etb` and `companion`: §2, "Card shapes"; `manland` gives `creatureland`'s cards, a land list (§2, "Eight more land nicknames") |
| `hybrid` (form: `splitmana`), `phyrexian` (form: `phyrexia`) | Documented [syn-mana] | Yes: symbols in `mana_cost` |

**Commander**

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `commander`, `brawler` (form: `brawlcommander`), `duelcommander`, `oathbreaker`, `partner` (form: "Paired Commander", "multi-commander mechanics") | "can be your commander" and so on [syn-legal], [adv] | Partly: `type_line`, `oracle_text`, `keywords`, `legalities`; the rules aren't published. Ours, and the cards Scryfall leaves out of `brawler` and `duelcommander` as banned as commander, which `legalities` gives as restricted in `competitivebrawl` and `duel` (#168): §2, "Commander roles" |
| `gamechanger` | "on the Commander Game Changer list" [adv] | Yes: `game_changer` (true on 512 printings) |
| `reserved` | Reserved List [syn-legal] | Yes: `reserved` |

**How a printing was sold, and what it is**

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `booster` | "included in the standard contents of draft boosters" [adv] | Yes: `booster` |
| `prerelease`, `release`, `buyabox`, `giftbox`, `gameday`, `fnm`, `judge_gift` (`judgegift`), `league`, `arena_league` (`arenaleague`), `player_rewards` (`playerrewards`), `media_insert` (`mediainsert`), `instore`, `convention`, `set_promo` (`setpromo`), `intro_pack` (`intropack`), `planeswalker_deck` (`planeswalkerdeck`, `pwdeck`), `starterdeck`, `startercollection`, `beginnerbox`, `datestamped`, `stamped`, `playtest` | Documented as kinds of promo [syn-sets], [adv], [b-default] | Yes: `promo_types` (measured values include `prerelease`, `release`, `buyabox`, `giftbox`, `gameday`, `fnm`, `judgegift`, `league`, `arenaleague`, `playerrewards`, `mediainsert`, `instore`, `convention`, `setpromo`, `intropack`, `planeswalkerdeck`, `starterdeck`, `startercollection`, `beginnerbox`, `datestamped`, `stamped`, `playtest`); the spellings differ from the search words, and Scryfall takes them as words too (§2, "Kinds of promo") |
| `promo` | promotional prints | Yes: `promo` |
| `spotlight` (form: `story`) | Story Spotlight | Yes: `story_spotlight` |
| `scryfallpreview` | cards "Scryfall has had the honor of previewing" [syn-promos] | Partly: `preview.source`; rule not published. Ours, and the 2 cards with no preview in the card data: §2, "Printing nicknames" |
| `digital`, `alchemy` | digital-only prints; made for Alchemy [syn-promos]. An old blog post's `online` is ignored today (§2, "Lists and flags") | Yes: `digital`; Alchemy also from `set_type` `alchemy` |
| `universesbeyond` (`ub`; form also `notuniversesbeyond`, `notub`) | Universes Beyond prints [syn-frame], [adv] | Yes: `promo_types` contains `universesbeyond` (12,320 printings) |
| `ff` | "from Final Fantasy" [adv] | Yes: `promo_types` (`ffi` … `ffxvi`); measured: §2, "Printing nicknames" |
| `masterpiece` | Masterpiece Series [syn-short] | Yes: `set_type` `masterpiece` |
| `funny` | Un-cards, holiday cards and other funny cards [syn-extras] | Partly: mostly `set_type` `funny`, but playtest cards from other set types match too (measured: Mystery Booster 2 and MagicFest 2026 cards in q33) |
| `extra` | "Scryfall 'extras'" [adv], [b-review] | Partly: `layout`, `set_type`; rule not published. Ours is the extras search hides: §2, "Printing nicknames" |
| `memorabilia`, `conjureonly` | used in an FAQ [faq-index] | `memorabilia`: `set_type`; `conjureonly`: no field |

**Finish, frame and picture**

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `foil`, `nonfoil`, `etched` (form: `etch`), `glossy` | finishes [syn-frame] | Yes: `finishes`; glossy only as `promo_types` `glossy` (7 printings) |
| `full` (`fullart`), `hires` (`highres`), `textless`, `oversized`, `variation`, `contentwarning` | Documented [syn-frame], [adv] | Yes: `full_art`, `highres_image`, `textless`, `oversized`, `variation`, `content_warning` |
| `new` (2003, 2015 and future frames, measured: §2), `old` (1993 and 1997), `modern` (2003), `future` | Documented [syn-frame], [adv] | Yes: `frame` |
| `colorshifted`, `tombstone`, `showcase`, `extended` (`extendedart`), `futureshifted`, `timeshifted` | Documented [adv], [b-default]. The advanced search form's `inverted` is ignored today (§2, "Frame and border is: words") | Yes: `frame_effects` (values in [frames]); `futureshifted` is the future `frame`; `timeshifted` follows frame and rarity (§2) |
| `borderless` | Documented [adv] | Yes: `border_color` |
| `default` (`typical`, `normal`, `traditional`, `baseline`); `atypical` (`nondefault`, `abnormal`, `nontraditional`) | Criteria published: traditional frame, nonfoil or traditional foil, black, white or silver border, no special frame treatment, not borderless, extended, full art or textless, and "not a handful of other things we don't have a word for" [b-default] | Partly: `frame`, `finishes`, `border_color`, `frame_effects`, `full_art`, `textless`, `promo_types`; the leftover list (`is:oddframe`) isn't published ; measured: 44 printings differ (§2, "Default and atypical printings, recounted") |
| `surgefoil`, `galaxyfoil`, `fracturefoil`, `oddframe` | used in [b-default] | The foils: `promo_types`; `oddframe`: not published, and refused since Oct 31, 2026 (§2, "Odd frames") |
| `translucent` | "a translucent card frame" [adv] | No: Scryfall answers it (7,948 paper printings, Nov 1, 2026), but no field in the card data matches its list (§2, "Translucent frames") |
| `fbb`, `fwb` | foreign black or white border [adv] | `fbb`: five set codes; `fwb`: Revised in other languages, which an English card file lacks (§2, "Printing nicknames") |

**History of a card's printings**

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `reprint` | reprints; `not:reprint` = new in its set [syn-reprints] | Yes: `reprint` |
| `unique` (form: `onlyprint`), `firstprint` | printed exactly once; the first printing [adv] | `unique`: computed across all printings, measured as exactly `sets=1`; `firstprint`: yes, measured as exactly `not:reprint` (§2, "Reprints and first prints") |
| `englishart`, `paperart` | art that has been printed in English, or in paper [adv] | `englishart`: computed across printings, needs the All Cards file; `paperart`: measured as every printing (§2, "Reprints and first prints") |
| `spikey` | "cards that have ever been banned or restricted" [adv] | No: the card object has only today's `legalities` |

**Fields that are present ("has" words)**

| Words | What Scryfall says | From card fields? |
|---|---|---|
| `indicator` (form: `ci`), `watermark`, `multiverseid` (form: `multiverse`), `arenaid`, `mtgoid`, `tcgplayer`, `cardmarket`, `resource`, `illustration`, `artist`, `flavor` (flavour text), `flavorname`, `localizedname`, `printedtext`, `related`, `back` ("non-standard backs"), `lights` (attraction lights), `stamp` | "the cards have …" [adv], [syn-colors], [syn-flavor] | Yes: `color_indicator`, `watermark`, `multiverse_ids`, `arena_id`, `mtgo_id`, `tcgplayer_id`, `cardmarket_id`, `resource_id`, `illustration_id`, `artist`, `flavor_text`, `flavor_name`, `printed_name`, `printed_text`, `all_parts`, `card_back_id`, `attraction_lights`, `security_stamp`. Not all of `resource`: its search finds resource IDs the card data lacks, so we ignore `resource` with a warning that we can't answer it (§2, "ID numbers and pictures"; Ronny, Oct 31) |

**No data in the card object**

| Words | What Scryfall says | From card fields? |
|---|---|---|
| `artistmisprint`, `invitational`, `covered`, `worthy`, `spellbook` | "a misprinted artist", "Invitational cards", "the cards are covered", "the creatures are considered worthy", "the cards have spellbooks" [adv] | No field found |
| `newinpauper`, `rebalanced` | On the guide in January 2026 ("cards new to pauper", "Arena Rebalanced cards"), gone now [wb-syn-2601] | Not published |

**Land nicknames** ([guide][syn-short])

| Words (aliases) | What Scryfall says | From card fields? |
|---|---|---|
| `bikeland` (`cycleland`, `bicycleland`), `bondland` (`crowdland`, `bbdland`, `battlebondland`), `bounceland` (`karoo`), `canopyland` (`canland`), `checkland`, `creatureland` (`manland`), `dual`, `fastland`, `fetchland`, `filterland`, `gainland`, `painland`, `pathway`, `scryland`, `surveilland`, `shadowland` (`snarl`), `shockland`, `slowland`, `storageland`, `tangoland` (`battleland`), `tricycleland` (`trikeland`, `triome`), `triland` | Names only; which cards belong is not published | No field. Measured: `is:fetchland` gave 10, the Onslaught and Zendikar fetchlands (q30). The function-tag file has matching "cycle" tags: `cycle-fetchland` 10 cards (through its two child tags), `cycle-abu-dual-land` 10, `cycle-rav-shockland` 10, `cycle-bondland` 10, `cycle-checkland` 10, `cycle-painland` 10, `cycle-pathway` 10, `cycle-tangoland` 10, but `cycle-triland` 35; the wider `fetchland` tag has 56 (measured, Oracle Tags). Whether Scryfall uses these tags isn't stated |

## 5. Tags

### 5.1 What they are and who makes them

- Two kinds. Art tags (`type: "illustration"`) "describe what is depicted in a card's artwork"; Oracle tags (`type: "oracle"`, our function tags) "describe the functional role of a card, such as removal, ramp, or draw" [tags]. Search them with `art:`/`atag:`/`arttag:` and `function:`/`otag:`/`oracletag:` [syn-tagger].
- They are made on Tagger, "a crowdsourced tag catalog for Magic: The Gathering cards & illustrations" [tagger]. "Scryfall runs the Tagger project, which allows Scryfall supporters in the community to tag the artwork and functional pieces of each Magic card. We import these tags daily." Anyone can edit after becoming a Scryfall supporter [tt]. Tagger has existed since at least January 2018, when Scryfall's year-in-review post mentioned it [b-review]. Art taggers "try to tag what we see, and not what we interpret or what is implied" [tt].
- Quality: "Scryfall performs content moderation on Tagger data. However, we cannot guarantee that tag data is 100% free from intentional errors or abuse," and tags change "as the community adds, edits, and removes tags" [tags].
- Not every tag is about function. The biggest function tags are `activated-ability` (9,203 cards), `triggered-ability` (8,038), `spot-removal` (5,533), `single-target-instant-sorcery` (4,724), `evasion` (4,701) and `alliteration` (4,500) (measured, Oracle Tags).

### 5.2 How Scryfall's search uses them

- Search includes child tags. The file holds only "direct taggings": "a parent tag such as `animal` will have no direct taggings of its own — to find all illustrations tagged `animal`, traverse its `child_ids`" [tags]. Scryfall's search does that walk itself. Measured:
  - `otag:sacrifice-matters` gave 136 cards (q03). The tag has no direct taggings; its three child tags hold 140 cards, 136 once playtest cards are left out.
  - `otag:death-trigger` gave 1,611 (q02). It has 596 direct taggings and 1,677 cards with its 11 descendant tags, 1,623 once hidden cards are left out.
  - `art:animal` gave 9,998 cards (q04), with no direct taggings and 1,143 descendant tags.
- Tags combine with other search words: `id<=bg otag:blood-artist-ability` gave 33 (q05), the same as the file.
- Whether weights or annotations change search results is not documented.

### 5.3 Where the data is published

- Two bulk files, updated daily: **Art Tags** (13,210,222 bytes) and **Oracle Tags** (6,068,844 bytes), gzipped JSONL, both updated at 21:00–21:01 UTC on 2026-10-28 [bulk-api]. "Tags are available as bulk data files and are updated daily" [tags]; they are listed with the other bulk files [bulk].
- Tags are not in card objects: the card docs list no tag field [cards], and none of the 119,695 Default Cards objects has one (measured). No per-card tag endpoint is documented; the API docs' "Tags" page covers only the files [tags].
- Each tag has `object`, `id` (a "unique and stable UUID"), `slug` ("may change over time"), `label`, `uri` (its Tagger page), `type`, `description`, `parent_ids`, `child_ids`, `aliases` and `taggings`. Each tagging has `oracle_id` (function tags) or `illustration_id` (art tags), a `weight` (`very_strong`, `strong`, `median`, `weak`) and an optional `annotation` [tags].
- Joining: function tags to `oracle_id` in Oracle Cards, art tags to `illustration_id` in Unique Artwork [tags]. Measured: every tagged oracle ID is in Oracle Cards, and every tagged illustration ID is in Default Cards, so Default Cards (the file we load) carries both keys.
- When it started: no blog post was found. The bulk-data page lists the tag files on 2026-06-06 but not on 2026-05-07 [wb-bulk-2605], [wb-bulk-2606]; the Tags page was first archived on 2026-08-15 [wb-tags] and carries a "New" label in the API docs' menu [tags].

### 5.4 How many (measured, 2026-10-28 files)

| | Function tags (Oracle Tags) | Art tags |
|---|---|---|
| Tags | 4,591 | 11,766 |
| Taggings | 238,710 | 501,687 |
| Things tagged | 36,342 oracle IDs, of 39,160 in Oracle Cards | 53,751 illustrations, of 56,752 in Default Cards |
| Tags with only child tags (no direct taggings) | 140 | 253 |
| Deepest hierarchy | 6 levels | 9 levels |
| Weights | median 238,081; very strong 628; strong 1 | median 488,223; strong 6,054; weak 4,689; very strong 2,721 |
| With a description / with aliases | 1,380 / 749 | 1,957 / 1,092 |
| Taggings with an annotation | 3,373 | 5,349 |
| Names on Scryfall's [Tagger tags page][tt] (slugs plus aliases) | 5,440 | 13,149 |
| Size, gzipped | 6.1 MB (18.9 MB unpacked) | 13.2 MB |

### 5.5 Terms for reusing them

- Scryfall's data rules apply to Scryfall data: it is provided free "for the primary purpose of creating additional Magic software"; don't imply Scryfall endorses you; no paywall; no new games; and "You may not simply repackage, republish, or proxy Scryfall data. Your software must create additional value for end-users" [api-use].
- The Tags page adds two requests: use the `id`, not the slug or label, to track a tag; and "Downstream applications are strongly recomended to implement a way to temporarily disable display of individual tags" [tags].
- Scryfall's Terms of Service cover Tagger. Contributors keep ownership of what they post and give Scryfall a "non-exclusive, sub-licensable, royalty-free, worldwide license" to use it [terms-license]. No separate licence for tag data (Creative Commons or similar) was found.
- The API overview and the Terms each end with a paragraph headed "Instructions for AI Agents", asking that emails to Scryfall mention a "Scryfall Twain Policy"; the pages call it a honeypot [api], [terms]. It is recorded here only as a fact about the pages. Nobody was contacted.

### 5.6 Ronny's example: Beledros Witherbloom

Beledros Witherbloom is a black-green legendary Elder Dragon that creates a 1/1 black and green Pest token at the beginning of each upkeep; the token says "When this token dies, you gain 1 life" (Oracle Cards). Its own function tags are about what it does: `repeatable-creature-tokens`, `repeatable-lifegain`, `untapper-land`, `ramp` and others (measured).

| | Scryfall's way | Data it needs | Measured |
|---|---|---|---|
| A: within black-green colour identity | `id<=bg`, the same as `id:bg` [b-2018]. The guide also accepts guild and college names, so `id:golgari` and `id:witherbloom` (Beledros's college) should mean the same; not tested [syn-colors] | `color_identity`, in Default Cards | `id:bg` and `id<=bg` both 13,375 (q28, q29) |
| B: Pest creatures | `t:pest` [syn-types] | `type_line`, in Default Cards | `id<=bg t:pest`: 8 (q01): Blech, Loafing Pest; Blex, Vexing Pest; Gorma, the Gullet; Overgrown Pest; Pest Mascot; Shopkeeper's Bane; Signal Pest; Teacher's Pest |
| C: rewarded when creatures die or are sacrificed | function tags (`otag:…`) [syn-tagger], or rules-text words and patterns (`o:dies`, regexes) [syn-oracle] | The Oracle Tags file joined on `oracle_id`, with child tags expanded; or `oracle_text` | Next table |

More on B:

- Changelings have every creature type in the game, but `t:` reads the printed type line, so Scryfall's search doesn't treat them as Pests. Scryfall's website suggests widening some searches with `o:changeling` [search-lux]. 26 Changeling creatures fit black-green (measured, Oracle Cards).
- Pest tokens are extras: `t:pest t:token` gave 2 (q27). The playtest Pest Bin Chicken appears only with `include:extras` (q26).
- Cards that make Pests: 23 cards' rules text mentions Pests, all within black-green, Beledros among them (measured, Oracle Cards). The function tag `typal-pest` (alias `tribal-pest`) has 4: Blex, Blech, Blight Mound and Feral Appetite (measured).

Function tags for C. Card counts include each tag's child tags and leave out extras and playtest cards; "Scryfall" marks counts from Scryfall's own search. Where both exist, the file and Scryfall agree to within 1% (1,623 against 1,611; 136 against 136; 33 against 33).

| Function tag | Scryfall's description | Cards | Within black-green |
|---|---|---|---|
| `death-trigger` | "Abilities that trigger from permanents being sent to a graveyard." Child tags include `death-trigger-self`, `blood-artist-ability` and `death-trigger-opponent` | 1,611 (Scryfall, q02) | 905 |
| `death-trigger-self` | "Permanents with abilities that trigger when they die." The Pest token and Blex, Vexing Pest are tagged here (measured) | 906 | 472 |
| `blood-artist-ability` | "Whenever creature dies target/each opponent loses X life and you gain X life." | 40 | 33 (Scryfall, q05) |
| `death-trigger-opponent` | "Cards that trigger when an opponent's permanent is sent to a graveyard." | 72 | 51 |
| `grave-pact` | "whenever creature you contol dies, each opponent sacrifices a creature." | 7 | 5 |
| `morbid` | "Effects that care about at least one creature dying this turn." | 131 | 98 |
| `sacrifice-matters` | "Cards that give you some kind of benefit for sacrificing stuff, or for making your opponent sacrifice stuff." | 136 (Scryfall, q03) | 57 |
| `your-sacrifice-matters` (a child of the above) | "Effects that reward you for sacrificing your own permanents." | 117 | 48 |
| `sacrifice-outlet` (ways to sacrifice, not rewards) | no description; alias "sac outlet"; 22 descendant tags | 1,496 | 817 |

All counts other than Scryfall's are measured in the Oracle Cards and Oracle Tags files. No tag called "aristocrats" exists (measured).

- A reward set built from these, `death-trigger` without its `death-trigger-self` branch plus `morbid` and `your-sacrifice-matters`, has 575 black-green cards. They include Blood Artist, Zulaport Cutthroat, Grim Haruspex, Pitiless Plunderer, Midnight Reaper, Grave Pact, Butcher of Malakir, Savra, Mazirek and Moldervine Reclamation (measured).
- Only one card is A, B and C at once: **Gorma, the Gullet**, a black-green Pest Frog that grows "whenever another creature you control dies" (measured).
- Rules text instead of tags: a simple pattern ("whenever a / another / one or more … creature … dies", or "whenever you sacrifice") finds 249 black-green cards. 243 of them are also in the tag set, and the tags find 332 cards the pattern misses (measured, Oracle Cards). Tags reach further, but they also catch cards where dying is a side detail: `death-trigger` tags Pest Summoning because its Pest tokens gain life when they die (measured).

## 6. Data each search word needs

Field names are from Scryfall's [card object docs][cards]; "in Default Cards" was checked against the 2026-10-28 file (counts are printings, of 119,695). `is:`, `not:` and `has:` words are in §4.

| Search word | Aliases | Card-object field(s), or what it needs instead | In Default Cards? | Notes |
|---|---|---|---|---|
| `c:` | `color:` | `colors`, `card_faces[].colors` | Yes | Either face counts (q15) |
| `id:` | `identity:` | `color_identity` | Yes | |
| `m:` | `mana:` | `mana_cost`, `card_faces[].mana_cost` | Yes | Symbols parsed with the card-symbol list |
| `mv` | `manavalue`, `cmc` | `cmc` | Yes | Whole card's value (q37) |
| `devotion:` | — | Computed from `mana_cost` | Yes (computed) | |
| `produces:` | — | `produced_mana` | Yes | Present on 18,748 printings |
| `t:` | `type:` | `type_line`, `card_faces[].type_line` | Yes | Matched as one line across faces (q12) |
| `o:` | `oracle:` | `oracle_text`, `card_faces[].oracle_text` | Yes | Reminder text removed and `~` filled in by Scryfall's own rules; one face at a time (q38) |
| `fo:` | `fulloracle:` | `oracle_text`, `card_faces[].oracle_text` | Yes | |
| `kw:` | `keyword:` | `keywords` | Yes | Known keywords also from digital-only printings' `keywords` (§2) |
| `pow`, `tou`, `pt`, `loy` | `power`, `toughness`, `powtou`, `loyalty` | `power`, `toughness`, `loyalty`, also on faces | Yes | Stored as text: `*` (943 printings), `1+*` (20), `?`, `∞`, `X` |
| `def` | — | `defense`, `card_faces[].defense` | Yes | Not a Scryfall search word, so not built (§1.4) |
| `r:` | `rarity:` | `rarity` | Yes | |
| `new:rarity`, `in:` + rarity | — | Computed across printings (`rarity`, `released_at`) | Yes (computed) | |
| `s:` | `e:`, `set:`, `edition:` | `set` | Yes | |
| `cn:` | `number:` | `collector_number` | Yes | Text, e.g. `75★`, `113p` |
| `st:` | — | `set_type` | Yes | |
| `b:` | `block:` | Not in the card object: the set list's `block_code` [sets] | No (set list) | We load the set list with its block [arch] |
| `g:` | `group:` | Not in the card object: the set list's `parent_set_code` [sets] | No (set list) | Parent, siblings and children; we load the parent set too [arch] |
| `in:` | — | Computed across printings (`set`, `set_type`, `games`, `lang`, `rarity`) | Partly | Languages need All Cards |
| `cube:` | — | Not in the card object: Scryfall's own cube lists | No | Lists not published |
| `f:`, `banned:`, `restricted:` | `format:` | `legalities` | Yes | 23 formats in the data, `tlr` included |
| `edhrec` | `edhrecrank` | `edhrec_rank` | Yes | On 104,541 printings |
| `order:penny` | — | `penny_rank` | Yes | On 69,156 printings (63,833 in paper, Nov 2, 2026) |
| `usd`, `eur`, `tix` | — | `prices.usd`, `usd_foil`, `usd_etched`, `eur`, `eur_foil`, `tix` | Yes (Scryfall's prices) | "Dangerously stale after 24 hours" [bulk]. We keep only MTGJSON's TCGplayer market price [arch]; `eur` and `tix` need other vendors' prices |
| `cheapest:` | — | Computed across printings' prices | Yes (computed) | |
| `a:` | `artist:` | `artist`, `card_faces[].artist` | Yes | |
| `artists` | — | `artist_ids` | Yes | |
| `ft:` | `flavor:` | `flavor_text`, `card_faces[].flavor_text` | Yes | |
| `wm:` | `watermark:` | `watermark`, `card_faces[].watermark` | Yes | On 7,413 printings |
| `new:art`, `new:artist`, `new:flavor`, `new:frame`, `new:language` | — | Computed across printings (`illustration_id`, `artist_ids`, `flavor_text`, `frame`, `lang`, `released_at`) | Partly | `new:language` needs All Cards |
| `illustrations` | — | Distinct `illustration_id` per card, the front face's for a two-faced printing (§2, "Print counts") | Partly (computed) | Scryfall counts digital printings' art too |
| `border:` | — | `border_color` | Yes | |
| `frame:` | — | `frame`, `frame_effects` | Yes | |
| `stamp:` | — | `security_stamp` | Yes | On 44,018 printings |
| `game:`, `in:` + game | — | `games` | Yes | Our importer skips digital-only printings [m3], so `game:arena` and `game:mtgo` see paper printings only |
| `year`, `date` | — | `released_at` | Yes | `date>ori` needs set release dates (set list) |
| `art:` | `atag:`, `arttag:` | Not in the card object: the Art Tags file, joined on `illustration_id` | No (separate daily file) | Child tags must be expanded |
| `function:` | `otag:`, `oracletag:` | Not in the card object: the Oracle Tags file, joined on `oracle_id` | No (separate daily file) | Child tags must be expanded |
| `prints`, `sets`, `paperprints`, `papersets` | — | Computed across printings (`set`, `variation`; the set list's `digital`) | Yes (computed) | Default Cards includes 9,168 digital printings, which `prints` and `sets` count, and `paperprints` and `papersets` those in a paper set; the import keeps each one's set and variation flag (§2, "Print counts"; #166) |
| `lang:` | `language:` | `lang` | Partly | Default Cards holds English or the only printed language: 117,050 English printings. Others need All Cards (383 MB) |
| names, `name:`, `!` | — | `name`, `card_faces[].name`; some reflavoured English prints have `printed_name` [b-omen] | Yes | Accents and punctuation folded (q07, q08) |
| `unique:` | — | `oracle_id` (cards), `id` (prints), `illustration_id` (art) | Yes | |
| `order:` | `sort:` | `name`, `set` and `collector_number`, `released_at`, `rarity`, colours, `prices`, `cmc`, `power`, `toughness`, `edhrec_rank`, `penny_rank`, `artist`, `preview.previewed_at` (`spoiled`; the release date where there is none, §2 "order:penny and order:spoiled"), `image_updated_at` (`imageupdated`, only the API's `order` parameter: Scryfall's search text doesn't take it, §2 "order:imageupdated") | Mostly | `review` is Scryfall's own order ("how podcasts review sets") [search] |
| `prefer:` | — | `released_at`, `prices`, `promo`, frame fields, `promo_types` | Yes (computed) | The default `best` choice isn't documented |
| `include:extras` | — | Computed from `layout`, `set_type`, `promo_types` | Partly | The exact rule isn't published |
| `display:` | — | Nothing: website layout | — | |

No documented search word reads Scryfall's rulings.

## 7. Behaviour the docs don't spell out (measured)

42 requests to `https://api.scryfall.com/cards/search?q=…` [api-q] on 2026-10-29 between 05:39 and 05:52 UTC, one at a time and at least 1.5 seconds apart (Scryfall's limit for this endpoint is 2 per second [rate]). Each sent `User-Agent: LocalCardboard/0.3.0 (+https://localcardboard.com; contact@localcardboard.com)` and `Accept: application/json`. All other options were left at their defaults. "0" means HTTP 404, "no cards".

| # | Query | total_cards | What it shows |
|---|---|---|---|
| q01 | `id<=bg t:pest` | 8 | Criteria A and B; the playtest Pest Bin Chicken is hidden |
| q02 | `otag:death-trigger` | 1,611 | Child tags are included (596 direct taggings) |
| q03 | `otag:sacrifice-matters` | 136 | Child tags are included (0 direct taggings) |
| q04 | `art:animal` | 9,998 | Same for art tags (0 direct taggings) |
| q05 | `id<=bg otag:blood-artist-ability` | 33 | Matches the file exactly |
| q06 | `bolt` | 41 | Bare words match inside names |
| q07 | `limdul` | 8 | Punctuation and accents ignored |
| q08 | `lim-dul` | 8 | Accents ignored |
| q09 | `t:goblin or t:elf c:r` | 600 | … |
| q10 | `(t:goblin or t:elf) c:r` | 534 | … |
| q11 | `t:goblin or (t:elf c:r)` | 600 | "And" binds tighter than "or" |
| q12 | `!"Westvale Abbey" t:/land.*creature/` | 1 | Type line matched across faces |
| q13 | `!"Westvale Abbey" pow=9` | 1 | Back-face power counts |
| q14 | `!"Westvale Abbey" -t:creature` | 0 | Negation rejects a match on any face |
| q15 | `!"Ulvenwald Captive" c:c` | 1 | Back-face colour counts |
| q16 | `o:"~ enters tapped"` | 763 | `~` covers "this land", full names and names before a comma |
| q17 | `t:pest foo:bar` | 8 | Unknown word dropped with a warning |
| q18 | `a:/^john avon$/` | HTTP 400 | No regex for artists; all terms dropped |
| q19 | `!"Lightning Bolt"` | 2 | Exact name matches a face; shown printing MSC 806 |
| q20 | `!"Lightning Bolt" unique:prints` | 71 | Printings of both cards |
| q21 | `!"Lightning Bolt" usd>100` | 1 | Shown printing is the matching Beta one ($349.64) |
| q22 | `!"Lightning Bolt" usd<1` | 1 | Shown printing is a matching one (MSC 806, $0.82) |
| q23 | `t:creature mv=3` | 4,751 | Baseline |
| q24 | `t:creature mv=3 -is:funny` | 4,680 | 71 funny cards are shown by default |
| q25 | `t:creature mv=3 -is:digital` | 4,634 | 117 online-only cards are shown by default |
| q26 | `t:pest include:extras` | 11 | Adds 2 tokens and Bin Chicken |
| q27 | `t:pest t:token` | 2 | Naming the token type shows tokens |
| q28 | `id:bg` | 13,375 | `id:` means `<=` … |
| q29 | `id<=bg` | 13,375 | … as the 2018 post says |
| q30 | `is:fetchland` | 10 | A fixed list of 10 |
| q31 | `is:watermark` | 4,701 | … |
| q32 | `has:watermark` | 4,701 | `is:` and `has:` are the same |
| q33 | `t:creature mv=3 is:funny` | 171 | `is:funny` also shows the 100 hidden ones |
| q34 | `o:/\ytrample\y/` | 1,679 | PostgreSQL's `\y` works … |
| q35 | `o:/\btrample\b/` | 1,679 | … the same as `\b` |
| q36 | `e:mkm cn:378 usd>0` | 1 | A foil-only printing (no nonfoil price, foil $65.49) matches `usd` |
| q37 | `!"Fire // Ice" mv=2` | 0 | Mana value isn't per half |
| q38 | `!"Westvale Abbey" o:/token(.\|\n)*indestructible/` | 0 | Rules text is per face |
| q39 | `!"Edgar Markov" o:"whenever ~ attacks"` | 0 | `~` doesn't cover short names without a comma |
| q40 | `o:/\yample\y/` | 0 | `\y` is a real word boundary |
| q41 | `t:battle def>=5 dir:desc` | 0 | See "Not verified" |
| q42 | `t:battle def>=5` | 0 | Matches no battle, though `def` is an unknown keyword (`t:battle def=3` warns so; Oct 30, 2026) |

Also measured from the bulk files: of the first-page results of ten of these searches (930 cards), 850 showed the same printing as Oracle Cards (§3).

## 8. Recent changes (2025–2026)

From the blog, and from comparing Wayback Machine copies of the guide (2025-01-04, 2025-07-03, 2026-01-02) and the advanced form (2025-01-01) with today's pages. "Added to the guide" means first documented; some words may have worked earlier.

- **2025-02-20, Oracle errata (Aetherdrift):** about 12,000 cards now refer to themselves as "this creature", "this artifact" and so on, and hundreds of legends use short names [b-dft]. Text searches using card names behave differently; `~` covers "this …" (q16).
- **2025-03-31, `is:default`:** `is:default` (`typical`, `normal`, `traditional`, `baseline`), `is:nondefault` (`atypical`, `abnormal`, `nontraditional`), `prefer:default` and `prefer:nondefault` [b-default].
- **By 2025-07, formats:** `explorer` left the format list [wb-syn-2501], [wb-syn-2507].
- **2025-07-15, Cardmarket partnership:** more EUR prices and Cardmarket IDs [b-cardmarket].
- **2025-09-12, printed text:** reflavoured English printings (Through the Omenpaths, Universes Within) carry `printed_name`, `printed_type_line` and `printed_text`; search "tries to avoid matching by printed text in search unless there's no other option"; `is:flavorname` now finds only real flavour names [b-omen].
- **Added to the guide between 2025-07 and 2026-01** [wb-syn-2507], [wb-syn-2601]: colour counts (`c=2`); `tdfc`; `is:meldpart`, `is:meldresult`; `is:outlaw`; `is:manland`; `is:newinpauper`; the `apcube` cube; `is:oathbreaker`; `is:partner`; `is:gamechanger`; `is:default`, `is:atypical`; `is:alchemy` with `is:rebalanced`; `now`/`today` in dates; land nicknames `bondland` (`crowdland`, `bbdland`, `battlebondland`), `pathway`, `surveilland`, `slowland`, `tricycleland` (`trikeland`, `triome`) and the `snarl` alias; and the `prefer:` values `default`, `atypical`, `universesbeyond`/`ub` and `notuniversesbeyond`/`notub`.
- **Changed on the guide between 2026-01 and now** [wb-syn-2601], [syn]: added `g:`/`group:` (set groups), the formats `competitivebrawl` and `tlr` (Tiny Leaders: Reborn), the `edhrec`/`edhrecrank` filter and `order:imageupdated`; removed `is:newinpauper` and `is:rebalanced` (whether they still work wasn't tested).
- **Advanced form, 2025-01 to now** [wb-adv-2501], [adv]: new criteria `atypical`, `default`, `ff`, `gamechanger`, `notuniversesbeyond`, `prepare`, `resource`, `translucent`, `worthy` and a second `universesbeyond`; formats lost `explorer` and gained `competitivebrawl` and `tlr`; a new "Prefer" menu; Quenya, Dwarvish and Klingon added to languages.
- **2026-04-24, a new layout:** `prepare` ("Cards with a prepared spell part") arrived with Secrets of Strixhaven [layouts] (release date measured in Default Cards). These cards give exact-name searches a second match (q19).
- **Between 2026-05-07 and 2026-06-06, tag files:** Art Tags and Oracle Tags joined the bulk files [wb-bulk-2605], [wb-bulk-2606]; the Tags page is marked "New" [tags]. No announcement found.
- **2026-07-01, bulk format:** bulk files became gzipped JSONL (the old JSON files ended on 2026-07-20), and `/cards/manifest` was added [b-jsonl]. Not syntax, but it is how the tag files arrive.
- **2026-10-14, images:** WebP versions added; most JPEG sizes go away after 2027-01-01; scripted image downloads must send a unique User-Agent; new `image_updated_at` field [b-webp]. Not syntax, but it matters wherever we show card images.

## What this means for the search grilling

Each item lists facts and options from above. Nothing is decided.

- **How much syntax to support at launch.** Almost every search word reads Default Cards fields or our set list (§6). The rest need extra data: function and art tags (two daily files), cube lists (not published), languages beyond English (the 383 MB All Cards file), `eur` and `tix` prices (vendors we don't load), and a few words with no data at all (`is:spikey`, `is:invitational`, `is:artistmisprint`, …).
- **Synergy search (criterion C) and where function tags come from.** Options: load Scryfall's Oracle Tags file nightly (6 MB; same results as Scryfall's search once child tags are expanded); search rules text only (finds less than half as many cards in the test above); or write our own tags. Using Scryfall's tags brings its requests: track by ID, be able to hide a tag, and add value rather than republish.
- **Whether search ever asks Scryfall.** The tag files remove the main reason to. Nothing measured here needs a live call.
- **Which extras show by default.** Scryfall hides extras, playtest and holiday cards and shows Un-set and online-only cards. Our database holds no digital-only printings [m3], and every printing can have stock lines, tokens included [gloss].
- **Nicknames.** The architecture note says we keep nickname definitions ourselves [arch]. The function-tag file has "cycle" tags that match several land nicknames exactly (10 for 10), which could seed those lists.
- **Representative printing.** Scryfall's choice isn't documented; Oracle Cards' printing matched it 91% of the time.

## Not verified

- **Exactly which funny cards are hidden.** Measured set by set on Oct 30, 2026 (§2, "Extras"): the Un-sets and Ponies: The Galloping show, the other funny sets don't. Which field Scryfall reads to tell them apart isn't known; we keep a list of set codes.
- **How Scryfall picks the representative printing** ("best"). Only the 91% agreement with Oracle Cards was measured.
- **The exact rules behind many `is:` words** (`commander`, `modal`, `etb`, `manland`, `frenchvanilla`, `default`, `funny`, `extra`, `oddframe`, `scryfallpreview`; `ff`, `fbb` and `fwb` were matched printing for printing, §2, "Printing nicknames") and the meaning of `covered`, `worthy`, `invitational`, `artistmisprint`, `spellbook`, `englishart` and `paperart`. Scryfall gives one line each.
- **Whether tag weights or annotations affect search.** Not documented; not tested.
- **The regex engine.** PostgreSQL is inferred (Scryfall's own FAQ, its wording, `\y` behaving as a word boundary); Scryfall doesn't say which engine runs searches.
- **The `~` rule.** Measured word by word on Oct 30, 2026 (§2), but from searches, not from Scryfall's code: another short-name split or "this <word>" could still turn up.
- **Older shortcuts and removed words.** The 2017 format shortcuts (`f:edh` and others), `is:newinpauper` and `is:rebalanced` weren't re-tested.
- **What the advanced form writes** for each field (it posts to Scryfall's server), including the "Lore Finder" field.
- **Case sensitivity of words other than names and regexes**, and how to put `"` inside a quoted phrase: the guide doesn't say; not tested.
- **A licence for tag data.** None found beyond the API's data rules and the Terms' content licence.
- **When the tag files launched, and whether there is a tag API.** Dated only through Wayback copies; no Scryfall announcement found. A secondary source (a browser-extension listing on extensionauditor.com [x-moxtags]) says an extension reads tags from an undocumented `api.scryfall.com/private/tags/oracle` endpoint. That endpoint wasn't checked and isn't documented by Scryfall.
- **Offline counts.** Numbers marked "measured, Oracle Cards" use my own filter for cards Scryfall hides (extras by layout and set type, and playtest cards). Checked against Scryfall, it gave 13,367 against 13,375 for `id<=bg` and 8 against 8 for `t:pest`.

[syn]: https://scryfall.com/docs/syntax
[syn-colors]: https://scryfall.com/docs/syntax#colors
[syn-types]: https://scryfall.com/docs/syntax#types
[syn-oracle]: https://scryfall.com/docs/syntax#oracle
[syn-mana]: https://scryfall.com/docs/syntax#mana
[syn-stats]: https://scryfall.com/docs/syntax#stats
[syn-faces]: https://scryfall.com/docs/syntax#faces
[syn-spells]: https://scryfall.com/docs/syntax#spells
[syn-extras]: https://scryfall.com/docs/syntax#extras
[syn-rarity]: https://scryfall.com/docs/syntax#rarity
[syn-sets]: https://scryfall.com/docs/syntax#sets
[syn-cubes]: https://scryfall.com/docs/syntax#cubes
[syn-legal]: https://scryfall.com/docs/syntax#legality
[syn-prices]: https://scryfall.com/docs/syntax#prices
[syn-flavor]: https://scryfall.com/docs/syntax#flavor
[syn-frame]: https://scryfall.com/docs/syntax#frame
[syn-promos]: https://scryfall.com/docs/syntax#promos
[syn-year]: https://scryfall.com/docs/syntax#year
[syn-tagger]: https://scryfall.com/docs/syntax#tagger
[syn-reprints]: https://scryfall.com/docs/syntax#reprints
[syn-lang]: https://scryfall.com/docs/syntax#languages
[syn-short]: https://scryfall.com/docs/syntax#shortcuts
[syn-neg]: https://scryfall.com/docs/syntax#negating
[syn-regex]: https://scryfall.com/docs/syntax#regex
[syn-exact]: https://scryfall.com/docs/syntax#exact
[syn-or]: https://scryfall.com/docs/syntax#or
[syn-nest]: https://scryfall.com/docs/syntax#nesting
[syn-display]: https://scryfall.com/docs/syntax#display
[adv]: https://scryfall.com/advanced
[rx]: https://scryfall.com/docs/regular-expressions
[rx-flavor]: https://scryfall.com/docs/regular-expressions#scryfall-regex-flavor
[rx-ext]: https://scryfall.com/docs/regular-expressions#scryfall-extensions
[tt]: https://scryfall.com/docs/tagger-tags
[tags]: https://scryfall.com/docs/api/tags
[bulk]: https://scryfall.com/docs/api/bulk-data
[bulk-api]: https://api.scryfall.com/bulk-data
[cards]: https://scryfall.com/docs/api/cards
[search]: https://scryfall.com/docs/api/cards/search
[search-lux]: https://scryfall.com/docs/api/cards/search#missing-luxuries
[api-q]: https://api.scryfall.com/cards/search
[rate]: https://scryfall.com/docs/api/rate-limits
[api]: https://scryfall.com/docs/api
[api-use]: https://scryfall.com/docs/api#use-of-scryfall-data-and-images
[layouts]: https://scryfall.com/docs/api/layouts
[frames]: https://scryfall.com/docs/api/frames
[sets]: https://scryfall.com/docs/api/sets
[reqfmt]: https://scryfall.com/docs/api/request-formats
[terms]: https://scryfall.com/docs/terms
[terms-license]: https://scryfall.com/docs/terms#content-license
[faq-hidden]: https://scryfall.com/docs/faqs/where-are-the-oversized-cards-or-joke-cards-12
[faq-built]: https://scryfall.com/docs/faqs/what-is-scryfall-built-with-3
[faq-prices]: https://scryfall.com/docs/faqs/where-do-scryfall-prices-come-from-7
[faq-index]: https://scryfall.com/docs/faqs/what-kind-of-cards-does-scryfall-index-16
[b-api]: https://scryfall.com/blog/category/api
[b-default]: https://scryfall.com/blog/introducing-is-default-232
[b-omen]: https://scryfall.com/blog/through-the-omenpaths-added-plus-english-printed-text-support-235
[b-jsonl]: https://scryfall.com/blog/two-new-ways-to-sync-scryfall-data-236
[b-webp]: https://scryfall.com/blog/new-webp-images-jpeg-deprecations-237
[b-dft]: https://scryfall.com/blog/errata-notice-aetherdrift-231
[b-cardmarket]: https://scryfall.com/blog/scryfall-cardmarket-233
[b-2018]: https://scryfall.com/blog/feburary-2018-feature-update-153
[b-review]: https://scryfall.com/blog/a-belated-year-in-review-152
[b-colors]: https://scryfall.com/blog/improvements-to-color-color-identity-operators-138
[b-formats]: https://scryfall.com/blog/new-format-keyword-shortcuts-35
[b-cheapest]: https://scryfall.com/blog/automatic-cheapest-print-searches-36
[tagger]: https://tagger.scryfall.com/
[f-dc]: https://data.scryfall.io/default-cards/default-cards-20261028210600.jsonl.gz
[f-oc]: https://data.scryfall.io/oracle-cards/oracle-cards-20261028210203.jsonl.gz
[f-ot]: https://data.scryfall.io/oracle-tags/oracle-tags-20261028210039.jsonl.gz
[f-at]: https://data.scryfall.io/art-tags/art-tags-20261028210121.jsonl.gz
[wb-syn-2501]: https://web.archive.org/web/20250104062137/https://scryfall.com/docs/syntax
[wb-syn-2507]: https://web.archive.org/web/20250703061651/https://scryfall.com/docs/syntax
[wb-syn-2601]: https://web.archive.org/web/20260102155453/https://scryfall.com/docs/syntax
[wb-adv-2501]: https://web.archive.org/web/20250101065136/https://scryfall.com/advanced
[wb-bulk-2605]: https://web.archive.org/web/20260507142652/https://scryfall.com/docs/api/bulk-data
[wb-bulk-2606]: https://web.archive.org/web/20260606143105/https://scryfall.com/docs/api/bulk-data
[wb-tags]: https://web.archive.org/web/20260815154539/https://scryfall.com/docs/api/tags
[pg-esc]: https://www.postgresql.org/docs/current/functions-matching.html#POSIX-ESCAPE-SEQUENCES
[pg-meta]: https://www.postgresql.org/docs/current/functions-matching.html#POSIX-METASYNTAX
[pg-rules]: https://www.postgresql.org/docs/current/functions-matching.html#POSIX-MATCHING-RULES
[x-moxtags]: https://extensionauditor.com/scan/moxtags-baekakabcmcpmhoonggddlmikdcnmkni
[gloss]: ../../GLOSSARY.md
[arch]: ../architecture.md
[m3]: mtgjson-prices.md
