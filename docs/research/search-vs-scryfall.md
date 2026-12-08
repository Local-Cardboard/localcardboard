# Our search beside Scryfall's: the side-by-side check (issue #50)

About 100 test searches, each run on our full card database and through Scryfall's own search on the same day, with every difference in the counts explained. It runs by hand before the build PR is marked ready, never in CI (decision 152). Each ticket that adds searches to the list adds a block under "Results" below, with that day's counts.

## How to run it

On the full card database, on a day its cards, prices and tags were imported (`import_run` shows the files' dates):

```sh
PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side
PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side -- --only q01,q02
```

The searches are in `src/tools/side-by-side.txt`, one a line: a label, any of Scryfall's options as `npm run scryfall:search` takes them (`--extras`, `--unique prints`, `--unique art`), then the search as typed on Scryfall. Except `--unique art`, which doesn't count like for like: on Scryfall's side that option shows no extras, while the word `unique:art` does and our side always does (decision 55), so a line wanting one result per artwork writes `unique:art game:paper` in the search instead, as g14 does (#154's block). Each ticket adds its own block at the end, headed by a comment naming the ticket. `--only` runs just some labels, such as one block. Scryfall's side goes at about one search a second, so 100 take about two minutes. The command's usage comment (`src/tools/side-by-side.ts`) has the details.

## How to read it

```
Run on 2026-11-02 21:32 (this machine's time)
label  search                      ours  Scryfall  difference
q01    id<=bg t:pest                  8         8           0
```

Each line is one search: our count, Scryfall's, and ours less Scryfall's (`+2` means we found two more). "refused" means that side refused the search, and the difference is left blank. Indented lines under a search say what our search ignored or found matching nothing, and what Scryfall warned about; they are usually where a difference starts. The last line counts the searches that came out the same, different and refused.

**Counted like for like.** Our side runs each search with `include:unstocked` and in an area holding no shop, so it counts printings alone, as Scryfall does (`docs/agents/search-words.md`, step 6 and "Measuring"); with `include:extras` and `unique:` when the line gives Scryfall `--extras` or `--unique`. Scryfall's side adds `game:paper` unless the search names `game:`, since our database holds paper printings only (decision 31). So a difference is never just digital-only cards.

## Results

### #148 (15a): q01–q03, Nov 2, 2026

Run at 21:32 Chicago time on the full card database: Scryfall's Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`. User-Agent `LocalCardboard/0.3.1`.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q01 | `id<=bg t:pest` | 8 | 8 | 0 |
| q02 | `otag:death-trigger` | 1,571 | 1,571 | 0 |
| q03 | `otag:sacrifice-matters` | 129 | 129 | 0 |

All three match. Both sides count child tags (q02: 597 direct taggings, 1,682 cards with the tag's 11 descendant tags in today's file; q03: no direct taggings, 140 cards with its 3 child tags) and leave out the hidden playtest cards, such as the Pest Bin Chicken in q01 (`docs/research/scryfall-search.md` §5.2 and §7).

Scryfall's counts differ from the research note's Oct 28 ones (1,611 and 136) because those searches were sent without `game:paper`. Without it today, Scryfall gives 1,620 for q02 and 136 for q03 (`npm run scryfall:search -- --all-games`, Nov 2), so 49 and 7 of the cards are digital-only, which our database doesn't hold (decision 31). The other 9 in q02 came with five days' newer cards and taggings (the file's count for the tag and its descendants went from 1,677 to 1,682); not traced card by card. q01 has no digital-only Pest and gives 8 either way.

### #149 (15b): q04–q14 and the Beledros Witherbloom searches, Nov 2, 2026

Run at 21:40 Chicago time, on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`). User-Agent `LocalCardboard/0.3.1`. q04–q14 are written as `docs/research/scryfall-search.md` §7 writes them. The Beledros searches are spec #35's criteria, A `id<=bg`, B `t:pest` and C `otag:death-trigger`, alone and together (§5.6): AB is q01 and C is q02 (#148's block above), and A is q29 (#151's block), so they aren't listed twice.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q04 | `art:animal` | 9,724 | 9,724 | 0 (+1, Sticker sheet, before #158's fix) |
| q05 | `id<=bg otag:blood-artist-ability` | 32 | 32 | 0 |
| q06 | `bolt` | 40 | 40 | 0 |
| q07 | `limdul` | 8 | 8 | 0 |
| q08 | `lim-dul` | 8 | 8 | 0 |
| q09 | `t:goblin or t:elf c:r` | 585 | 585 | 0 |
| q10 | `(t:goblin or t:elf) c:r` | 520 | 520 | 0 |
| q11 | `t:goblin or (t:elf c:r)` | 585 | 585 | 0 |
| q12 | `!"Westvale Abbey" t:/land.*creature/` | 1 | 1 | 0 |
| q13 | `!"Westvale Abbey" pow=9` | 1 | 1 | 0 |
| q14 | `!"Westvale Abbey" -t:creature` | 0 | 0 | 0 |
| A | `id<=bg` | | | q29, in #151's block |
| bB | `t:pest` | 8 | 8 | 0 |
| C | `otag:death-trigger` | 1,571 | 1,571 | 0 (q02) |
| AB | `id<=bg t:pest` | 8 | 8 | 0 (q01) |
| bAC | `id<=bg otag:death-trigger` | 880 | 880 | 0 |
| bBC | `t:pest otag:death-trigger` | 2 | 2 | 0 |
| bABC | `id<=bg t:pest otag:death-trigger` | 2 | 2 | 0 |

All 15 new searches match since #158's fix (14 at first), and the rules they test hold on both sides: q09 and q11 give the same count, as "and" binds tighter than "or"; q07 and q08 ignore the hyphen and the accent of Lim-Dûl; q12–q14 match Westvale Abbey's back face (Ormendahl) for its type line and power, and `-t:creature` rejects the card because one face is a creature. q14 finds no card on either side, and Scryfall says so in its warning.

**q04, one card more: Sticker sheet (#158, fixed).** Rerun on both sides at 23:43 Chicago time, Nov 2, once #158 counted Sticker sheet as an extra (`npm run side-by-side -- --only q04,q28,q29,g03,i14`, same files, User-Agent `LocalCardboard/0.4.0`): 9,724 on each. Before it: Secret Lair's Sticker sheet (sld 335–339, typed `Stickers`) has art tagged `black-cat`, `kitten` and `fish`, all under `animal`, and our search shows it where Scryfall counts it as an extra. Without it the two sides agree: `art:animal -!"Sticker sheet"` gives 9,724 on both. It's the same card #150 found behind q28 (`id:bg`), a bug in what our search counts as an extra, so #149 didn't fix it. Found by splitting the search: by year, 2025 gave 1,027 here and 1,026 there; with extras both gave 1,193, so the card was an extra on one side only; by rarity and colour, the colourless commons were 44 and 43, and Sticker sheet was the one name Scryfall's list lacked. With extras, ours is 10,959 and Scryfall's 10,961: Jihad and Pradesh Gypsies, whose every printing carries a content warning, which our search never shows (decision 49).

Two differences that cancel out of the card count, seen on the way: our `art:animal year=2026` gives 1,371 and Scryfall's 1,370, as Diplomatic Relations' variation eoe 177† (released 2026-03-21) is one of the variations Scryfall hides unless asked (`docs/research/scryfall-search.md`, "Kinds of set"; `e:eoe year=2026` 1 here, none there). The card itself counts on both sides through eoe 177. And Scryfall's `e:` shows extras for a set here as there: every 2025 set compared alone, tokens' and art series' too, gave the same count on both sides.

**The Beledros searches.** All eight Pests fit black-green, so `t:pest` (bB) gives q01's 8. Two Pests carry a death trigger, Blex, Vexing Pest and Gorma, the Gullet (bBC and bABC, the same names on both sides); `docs/research/scryfall-search.md` §5.6 names only Gorma as A, B and C because it measured a narrower reward set, without `death-trigger-self`, where Blex's own tag sits.

**Since Oct 29.** The research note's counts were taken without `game:paper`. Without it today (`npm run scryfall:search -- --all-games`), Scryfall gives q04 10,009, q05 33, q06 41, q09 600, q10 534, q11 600 and bAC 906, so those differences are digital-only cards our database doesn't hold (decision 31): 285 for q04, 15 for q09 and q11, 14 for q10, 26 for bAC, and one each for q05 (Terrors of the Track) and q06 (Crescendo Conductor // Boltwave). q05, q06, q09, q10 and q11 give §7's Oct 29 counts exactly without `game:paper`. q04 has 11 more there than on Oct 29 (10,009 against 9,998), from five days' newer cards and art taggings; not traced card by card. q07, q08, q12–q14 and the Pest searches have no digital-only card.

### #150 (15c): q15–q28, Nov 2, 2026

Run at 21:40 Chicago time on the same full card database and files as #148's block above. User-Agent `LocalCardboard/0.3.1`.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q15 | `!"Ulvenwald Captive" c:c` | 1 | 1 | 0 |
| q16 | `o:"~ enters tapped"` | 754 | 754 | 0 |
| q17 | `t:pest foo:bar` | 8 | 8 | 0 |
| q18 | `a:/^john avon$/` | refused | refused alone (33,357 with `game:paper`) | the same |
| q19 | `!"Lightning Bolt"` | 2 | 2 | 0 |
| q20 | `!"Lightning Bolt" unique:prints game:paper` | 64 | 64 | 0 |
| q21 | `!"Lightning Bolt" usd>100` | 1 | 1 | 0 |
| q22 | `!"Lightning Bolt" usd<1` | 1 | 1 | 0 |
| q23 | `t:creature mv=3` | 4,640 | 4,640 | 0 |
| q24 | `t:creature mv=3 -is:funny` | 4,569 | 4,569 | 0 |
| q25 | `t:creature mv=3 -is:digital` | 4,640 | 4,640 | 0 |
| q26 | `t:pest include:extras game:paper` | 11 | 11 | 0 |
| q27 | `t:pest t:token` | 2 | 2 | 0 |
| q28 | `id:bg` | 13,176 | 13,176 | 0 (+1, our bug, before #158's fix) |

Twelve match, q18 is refused on both sides, and q28 differs by one card, a bug in our search.

**How the list writes them.** q20's `unique:prints` and q26's `include:extras` stay in the search, as the research note wrote them, with `game:paper` named beside them: Scryfall refuses a display or include word inside the brackets the command would put `game:paper` around ("Display options may not be specified inside parentheses", 0 cards). Written instead as `--unique prints` and `--extras` options on the line, they give the same counts on both sides (64 and 11).

**q18.** Both sides refuse the search: ours because its one search word was ignored (`a:` takes no pattern), Scryfall with HTTP 400, "All of your terms were ignored" (`--all-games`, and curl). The command adds `game:paper` to Scryfall's side, which leaves Scryfall a term to keep, so it counts every paper card (33,357) and warns that it ignored `a:`; the run line shows "refused" beside 33,357. With `game:paper` on both sides, ours counts 33,357 too since #158 hid Sticker sheet, q28's card (rerun on both sides at 00:34 Chicago time, Nov 3, with `npm run search -- --each` and `npm run scryfall:search`, Nov 2's card data, User-Agent `LocalCardboard/0.4.0`); 33,358 before it.

**q28: Secret Lair's Sticker sheet (#158, fixed).** Rerun on both sides at 23:43 Chicago time, Nov 2, once #158 counted Sticker sheet as an extra (`npm run side-by-side -- --only q04,q28,q29,g03,i14`, same files, User-Agent `LocalCardboard/0.4.0`): 13,176 on each, and `is:extra e:sld unique:prints` 74 on each. Before it: Ours finds one colourless card more: Sticker sheet (sld 335–339, typed `Stickers`). Scryfall counts it as an extra: `!"Sticker sheet"` finds it only with `include:extras`, and `is:extra e:sld unique:prints` gives 74 printings to our 69, the five Sticker sheet printings. Our extras rule (`src/db/search/extras.ts`) hides the stickers of the memorabilia set (Enhancement Stickers, thp3) and shows Unfinity's (sunf), but nothing hides Secret Lair's. Without it both sides agree: `id:bg -!"Sticker sheet"` gives 13,176 on each, and `game:paper -!"Sticker sheet"` 33,357. Not fixed in #150.

**The printing that stands for each card.** The counts match, but the printing shown often differs, as decision 69 expects: q19 shows Lightning Bolt by plst CLB-187 on ours, msc 806 on Scryfall; q21 by jgp 1 and leb 162; q22 by fdc 163 and msc 806.

**Prices (q21, q22).** Both sides count one card, but by printing (`unique:prints`) they differ for `usd<1`: ours 4 (fdc 163, msc 806, fca 40, clb 401), Scryfall 5, adding Summer Magic's (sum 162), whose TCGplayer price Scryfall gives as $0.10 (TCGplayer ID 211911; its euro price is €5,017.02). MTGJSON's build `5.3.0+20261102` gives us no price for that printing (no `card_price` row), so it matches neither `usd<1` nor `usd>100` on ours. Not traced in MTGJSON's file itself. For `usd>100` both give the same four printings (lea 161, leb 162, jgp 1, slp 37; ours $349.64 to $650.00).

**Against the research note's Oct 29 counts.** Those were sent without `game:paper`. Without it today Scryfall gives q16 765, q20 71, q23 4,757, q24 4,686 and q28 13,400 (`--all-games`), so the digital-only cards our database doesn't hold (decision 31) are 11, 7 printings (me1 102, td0 A60 and B21, four prm), 117, 117 and 224. q25 is 4,640 with or without `game:paper`, as `-is:digital` leaves out the same 117 cards (the note's 4,634 was 4,751 less 117). The other changes from the note (q16 763 to 765, q23 4,751 to 4,757, q24 4,680 to 4,686, q28 13,375 to 13,400) came with five days' newer cards; not traced card by card. q24 still leaves out 71 funny cards, as on Oct 29. q15, q17, q19, q21, q22, q26 and q27 give the note's counts.

### #151 (15d): q29–q42, Nov 2, 2026

Run at 21:56 Chicago time on the same full card database and files as #148's block above. User-Agent `LocalCardboard/0.3.1`.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q29 | `id<=bg` | 13,176 | 13,176 | 0 (+1, our bug, before #158's fix) |
| q30 | `is:fetchland` | 10 | 10 | 0 |
| q31 | `is:watermark` | 4,642 | 4,642 | 0 (−56, our bug #159, before #169's fix) |
| q32 | `has:watermark` | 4,642 | 4,642 | 0 (−56, our bug #159, before #169's fix) |
| q33 | `t:creature mv=3 is:funny` | 171 | 171 | 0 |
| q34 | `o:/\ytrample\y/` | 1,651 | 1,651 | 0 |
| q35 | `o:/\btrample\b/` | 1,651 | 1,651 | 0 |
| q36 | `e:mkm cn:378 usd>0` | 1 | 1 | 0 |
| q37 | `!"Fire // Ice" mv=2` | 0 | 0 | 0 |
| q38 | `!"Westvale Abbey" o:/token(.\|\n)*indestructible/` | 0 | 0 | 0 |
| q39 | `!"Edgar Markov" o:"whenever ~ attacks"` | 0 | 0 | 0 |
| q40 | `o:/\yample\y/` | 0 | 0 | 0 |
| q41 | `t:battle def>=5 dir:desc game:paper` | 36, ignoring `def>=5` with a warning | 0, no warning | +36: `def`, by design |
| q42 | `t:battle def>=5` | 36, ignoring `def>=5` with a warning | 0, no warning | +36: `def`, by design |

Nine match, ten since #158's fix and twelve since #169's: q29 differed by its one card; q31 and q32 by a bug in our search (#159), and q41 and q42 by `def`, which we don't build.

**How the list writes q41.** Its `dir:desc` is a display word (`dir:` is `direction:`, research note §2, "order: and direction:"), so the list names `game:paper` in the search, as #150's block says for q20 and q26: listed as the note wrote it, Scryfall refuses it ("Display options may not be specified inside parentheses").

**q29: Secret Lair's Sticker sheet (#158, fixed).** Rerun on both sides at 23:43 Chicago time, Nov 2, once #158 counted Sticker sheet as an extra (`npm run side-by-side -- --only q04,q28,q29,g03,i14`, same files, User-Agent `LocalCardboard/0.4.0`): 13,176 on each. Before it: The same card as in q28 (`id:bg`, #150's block): `id<=bg -!"Sticker sheet"` gives 13,176 on each side. `id<=bg` and `id:bg` give the same count on both sides, as the 2018 post says (this is also Beledros criterion A, #149).

**q31 and q32: watermark words show extras on Scryfall (#159, fixed by #169).** Rerun on both sides at 00:55 Chicago time, Nov 3, once #169 had them show extras (`npm run side-by-side -- --only q31,q32,e01,f01,f03,g01,g02`, Nov 2's card data, User-Agent `LocalCardboard/0.4.0`): 4,642 on each; and ours now gives the issue's Scryfall counts for every search below (`wm:herospath` 22, `wm:nerf` 1, `wm:"d&d"` 2, `wm:transformers` 2, `-is:watermark t:dragon` 449, `-wm:orzhov t:dragon` 467, `wm:nothing or t:pest` 11), with `include:unstocked` in an area with no shop. Before it: The 56 cards more on Scryfall are all extras: Scryfall's `is:watermark -is:extra` gives our 4,586, and ours with `include:extras` gives Scryfall's 4,642. On Scryfall a watermark word shows extras for the whole search, as `t:token` does, and our extras rule (`src/db/search/extras.ts`) doesn't count it among those words. Each `wm:` value run on both sides: 16 give Scryfall more and none give us more; the most are `wm:herospath`, ours 1 (Hall of Triumph, pjou 162) to 22 (adding the 21 Hero's Path cards of thp1–thp3, memorabilia sets), `wm:set` 514 to 521 and `wm:selesnya` 109 to 115, and `wm:nerf`, `wm:"d&d"` and `wm:transformers` find nothing on ours, whose cards are in funny sets we hide (Nerf War, Sword of Dungeons & Dragons and its Dragon token, and Grimlock, HasCon 2017; Optimus Prime, 2018 Heroes of the Realm). It holds negated too: `-is:watermark t:dragon` gives 410 on ours and 449 on Scryfall (410 with `-is:extra`), and with a watermark that matches nothing: `wm:nothing or t:pest` gives 8 and 11. Other has: words don't: `has:indicator` (361) and `has:stamp` (11,541) are the same with and without `-is:extra`. #96 measured `has:watermark` with `--extras`, before extras were left out (decision 55), so it didn't show. Not fixed in #151.

**q36.** Both find Delney, Streetwise Lookout (mkm 378), a foil-only printing with no nonfoil price; ours reads its TCGplayer foil price, $65.81 today.

**q37–q40.** Both find nothing, and on ours each without its last term finds its card (`!"Fire // Ice"`, `!"Westvale Abbey"`, `!"Edgar Markov"`, 1 each), so the term is what matches nothing: mana value is the whole card's, rules text is read a face at a time, `~` doesn't cover Edgar Markov's short name, and `\y` is a word boundary.

**q41 and q42: `def`.** We don't build `def`, as Scryfall doesn't know it (Ronny, Oct 30). Ours ignores `def>=5` with the warning `unknown search word "def"` and gives the 36 battles. Scryfall gives 0 with no warning (HTTP 404), and so it does for any unknown word with a comparison other than `:` and `=`: `t:battle def>5`, `def<5`, `def<=5`, `def!=5`, `foo>=5` and `invasion>=5` each give 0, while `t:battle def=3` and `foo:5` give the 36 battles with "Unknown keyword". So the research note's open question (why `def>=5` matches nothing) is answered, and that note now says so (§2 and §1.4). Ours ignores an unknown word with a warning whatever its comparison, which is what we do wherever Scryfall silently answers nothing (Ronny, Nov 1; `docs/agents/search-words.md`, step 2). `dir:` is a known word on Scryfall: `t:battle dir:desc game:paper` gives the 36 with no warning, where `zzz:desc` warns.

**Against the research note's Oct 29 counts.** Those were sent without `game:paper`. Without it today Scryfall gives q29 13,400, q31 and q32 4,701, and q34 and q35 1,680 (`--all-games`), so the digital-only cards our database doesn't hold (decision 31) are 224 (q28's), 59 and 29. The other changes from the note (q29 13,375 to 13,400, q34 1,679 to 1,680) came with five days' newer cards; not traced card by card. q30, q33 and q36–q42 give the note's counts.

### #152 (15e): the first word groups, e01–e20, Nov 2, 2026

Run at 21:56 Chicago time, on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`). User-Agent `LocalCardboard/0.3.1`. One or two searches for each group, each testing the group's own rule rather than repeating q01–q42; where `docs/research/scryfall-search.md` §1 or §2 measured a search for a group on Oct 30, it is reused (e03, e05, e08, e10–e15, e18–e20; e18–e20 were added after the review and run at 22:12).

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| e01 | Names: a pattern | `name:/^.{1,4}$/` | 237 | 237 | 0 (−152, our bug #160, before #169's fix) |
| e02 | Colours: exactly these | `c=rg` | 368 | 368 | 0 |
| e03 | Colours: multicoloured | `c:m` | 4,513 | 4,513 | 0 |
| e04 | Mana: a Phyrexian symbol | `m:{R/P}` | 6 | 6 | 0 |
| e05 | Mana: what it produces | `produces=wu` | 51 | 51 | 0 |
| e06 | Stats: one stat against another | `pow>tou` | 3,919 | 3,919 | 0 (3,810 and −109 before #161) |
| e07 | Stats: loyalty | `loy>=7` | 11 | 11 | 0 |
| e08 | Rules text with reminder text, a pattern | `fo:/modular/` | 25 | 25 | 0 |
| e09 | Flavour text | `ft:urza` | 144 | 144 | 0 |
| e10 | Sets: collector-number range | `--unique prints s:unh cn>=120 cn<=125` | 11 | 11 | 0 |
| e11 | Sets: set type | `st:dueldeck` | 1,248 | 1,248 | 0 |
| e12 | Blocks: by a set's code | `--extras --unique prints b:wwk` | 701 | 701 | 0 |
| e13 | Rarity: between two | `--unique prints r>rare r<mythic` | 358 | 358 | 0 |
| e14 | Formats: legal in | `f:oldschool` | 975 | 975 | 0 |
| e15 | Formats: banned, by a shortcut | `banned:edh` | 76 | 83 | −7, content warnings (decision 49) |
| e16 | Dates: a year | `year<=1994` | 981 | 981 | 0 |
| e17 | Dates: between two sets' dates | `date>=blb date<dsk` | 2,214 | 2,214 | 0 |
| e18 | Dates: a year, as §2 measured | `t:pest year<=2021` | 2 | 2 | 0 |
| e19 | Dates: a set code as its date, as §2 measured | `t:pest date=stx` | 1 | 1 | 0 |
| e20 | Flavour text: a pattern reads the front face only, as §2 measured | `!"Voldaren Bloodcaster" ft:/doves/` | 0 | 0 | 0 |

17 of the 20 matched. Of the three that differed, e15 is the content-warning rule and e01 and e06 were bugs in our search, each with its own issue, not fixed here; #161 has since fixed e06, rerun on both sides Nov 3, 00:03 (Nov 2's card data): 3,919 and 3,919; and #169 e01, rerun on both sides Nov 3, 00:55: 237 and 237. Sticker sheet (#158) is in none of these searches: it is colourless, has no stats and is legal nowhere.

**e01, 152 cards fewer: a `name:` pattern shows extras on Scryfall (#160, fixed by #169).** Scryfall shows every extra when a search holds a `name:` pattern, anywhere: `t:goblin name:/./`, `t:goblin or name:/^zzzzq$/` and `t:goblin -name:/^zzzzq$/` each give 576 cards, `t:goblin`'s count with extras (547 without). A plain `name:` word doesn't (`name:bird` 26, 50 with extras; `!bird` 0, 13 with extras, while `name:/^bird$/` gives 13), and nor does a pattern on `o:`, `ft:` or `t:` (`t:goblin o:/./` 538, `ft:/./` 418, `t:/./` 547, the same on both sides). Our extras rule (`src/db/search/extras.ts`) has no case for `name:`. With `include:extras`, ours gives Scryfall's 237 (120 with `-t:token`), so the cards are the same and only the extras rule differs. The 152 are 117 tokens (Bird, Cat, Ooze, Rat, …) and 35 other extras, such as the Vanguard cards Gix, Karn, Lyna, Orim and Urza (pvan), the planes Bant, Naya and Shiv (opca) and Jumpstart's front cards Cats, Holy, Law and Raid (fj22). **Fixed (#169):** a `name:` pattern shows extras, negated too, and a plain name, an exact name or another word's pattern doesn't; rerun on both sides at 00:55 Chicago time, Nov 3, once #169 had them show extras (`npm run side-by-side -- --only q31,q32,e01,f01,f03,g01,g02`, Nov 2's card data, User-Agent `LocalCardboard/0.4.0`), e01 gives 237 on each, and ours gives Scryfall's count for every search above (`t:goblin name:/./`, `or name:/^zzzzq$/` and `-name:/^zzzzq$/` 576, `name:bird` 26, `!bird` 0, `name:/bird/` 50, `name:/^bird$/` 13, `t:goblin o:/./` 538, `ft:/./` 418, `t:/./` 547).

**e06, 109 cards fewer: Scryfall compares stats across a card's faces (#161).** Ours compares a face's power with the same face's toughness (`src/db/search/stats.ts`). Scryfall compares any face's power with any face's toughness. Akki Lavarunner // Tok-Tok, Volcano Born (1/1 and 2/2) has no face with more power than toughness, but Tok-Tok's 2 beats Akki's 1, and Scryfall finds it with `pow>tou` and with `pow<tou`; Nightmare Moon // Princess Luna (6/6 and 4/4) is found by its front's 6 beating its back's 4. All 109 are two-faced cards: by layout, `pow>tou is:transform -t:token` gives 85 here and 171 there, `is:mdfc -t:token` 10 and 23, `is:flip` 5 and 15; non-creatures (62), adventures (35) and meld cards (5) agree. On `localcardboard`, the cards matched across faces but not on one face are 87 transform, 13 modal double-faced and 10 flip cards (and 11 double-faced tokens, extras); less Grimlock, Dinobot Leader (h17), a HasCon card both sides hide, that's the 109, and Scryfall's 171 transform cards are ours under this rule, name for name. `pow<tou` (5,152 here, 5,251 there) and `pow=tou` (9,959 and 9,992) differ the same way. Seen on the way: `t:creature -pow>tou` gives 18,576 on Scryfall, every creature, as Scryfall drops a negated stat word, which we don't follow (`docs/research/scryfall-search.md` §2, "Not followed"). **Fixed (#161):** a stat against another stat now tests every pair of faces, and `pt` reads the front face's total alone, as Scryfall's does; every search above now gives Scryfall's count (research note §2, "One stat against another").

**e15, 7 cards fewer: content warnings (decision 49).** The seven are Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils, which our search never shows: `banned:edh -is:contentwarning` gives Scryfall's 76, and `banned:edh is:contentwarning` these seven. The research note found the same on Oct 30 (83 and 76).

**What the matches test.** e02's `=` means exactly red and green (368), where `c:rg` means at least; e03's `m` is two colours or more; e04 reads a braced Phyrexian symbol; e05's `=` means exactly white and blue; e07 reads a planeswalker's starting loyalty; e08 reads reminder text with a pattern; e10 compares collector numbers as numbers, finding 120–125 and 121★–125★; e11 takes a set type without its underscore; e12 takes one set's code for the whole Zendikar block, extras and all; e13 orders rarities, `r>rare r<mythic` being `r:special`'s 358; e14 a format; e15 the `edh` shortcut for commander; e16 a year; e17 two set codes as their release dates, Bloomburrow's (2024-08-02) up to Duskmourn's (2024-09-27). e18 and e19 give §2's Oct 30 counts (2 Pests by 2021; Blex by Strixhaven's date), and e20 finds nothing, as an `ft:` pattern reads only the front face while Voldaren Bloodcaster's doves are on its back (§2).

**Against the research note's Oct 30 counts.** Those were sent without `game:paper`. Without it today (`--all-games`), Scryfall gives e03 4,691, e11 1,307, e02 381, e06 3,998 and e17 2,255, so the digital-only cards our database doesn't hold (decision 31) are 178, 59, 13, 79 and 41; e01, e04, e07, e09 and e16 give the same count either way. e03 and e11 are the note's Oct 30 counts exactly; e05, e08, e10, e12, e13, e14 and e15 give them with `game:paper`. Ours gave 1,264 for `st:dueldeck` on Oct 30 and gives 1,248 today; not traced.

### #153 (15f): the next word groups, f01–f18, Nov 2, 2026

Both sides ran at 22:23 Chicago time, Nov 2: ours on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`), Scryfall's with User-Agent `LocalCardboard/0.3.1`; f01's printing counts without extras were taken on both sides at 22:57, after the review. One or two searches for each group, each testing the group's own rule rather than repeating q01–q42 or e01–e20; each is one `docs/research/scryfall-search.md` §2 measured on Oct 30 or 31.

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| f01 | Artist: a name folded | `--unique prints a:grantwest` | 427 | 428 | −1: Remodel's other artist name (−70 before #169's fix: our bug #162, 69 extras) |
| f02 | Artist: how many | `--unique prints artists>=2` | 1,090 | 1,088 | +2: variations |
| f03 | Watermark | `--unique prints wm:orzhov` | 183 | 182 | +1: a variation (−3 before #169's fix: our bug #159, 4 extras) |
| f04 | Border | `--unique prints border:white` | 5,135 | 5,133 | +2: variations |
| f05 | Security stamp | `--unique prints stamp:triangle` | 6,450 | 6,446 | +4: variations |
| f06 | Security stamp: an unknown one is ignored | `t:pest stamp:star` | 8, ignoring `stamp:star` | 8, ignoring `stamp:star` | 0 |
| f07 | Frame: two frame words need both | `--unique prints frame:showcase frame:legendary` | 1,442 | 1,442 | 0 |
| f08 | Frame: an era's name | `frame:old` | 7,284 | 7,284 | 0 |
| f09 | Content warnings | `is:contentwarning` | 0 | 7 | −7: content warnings (decision 49) |
| f10 | Layouts: a face's layout too | `is:adventure` | 153 | 153 | 0 |
| f11 | Type rules | `is:outlaw` | 1,307 | 1,307 | 0 |
| f12 | Stat rules | `is:bear` | 1,020 | 1,020 | 0 |
| f13 | Mana rules | `is:phyrexian` | 73 | 73 | 0 |
| f14 | Kinds of set | `is:masterpiece` | 900 | 900 | 0 |
| f15 | Flags | `is:reserved` | 567 | 571 | −4: content warnings (decision 49) |
| f16 | Kinds of promo: an alias | `is:pwdeck` | 180 | 180 | 0 |
| f17 | The picture | `is:full` | 832 | 832 | 0 |
| f18 | Special foils | `is:galaxyfoil` | 283 | 283 | 0 |

11 of the 18 match. Of the seven that differ, f01 and f03 held a bug in our search, each with its own issue, not fixed here; the rest are variations and content warnings, by design. #169 has since fixed both bugs, rerun on both sides Nov 3, 00:55: f01 differs by Remodel alone (427 and 428), f03 by its variation alone (183 and 182).

**f01, 70 printings fewer: an artist word shows extras on Scryfall (#162, fixed by #169).** Rerun on both sides at 00:55 Chicago time, Nov 3, once #169 had them show extras (`npm run side-by-side -- --only q31,q32,e01,f01,f03,g01,g02`, Nov 2's card data, User-Agent `LocalCardboard/0.4.0`): ours 427 printings to Scryfall's 428, Remodel the one left; `a:grantwest` 159 cards and 160, and `t:goblin -a:zzzzq` and `t:goblin or a:zzzzq` 576 on each, while `t:goblin artists>=1` stays 547. Before it: Scryfall shows every extra when a search holds an `a:` word, anywhere, as it does for a watermark word (#159) and a `name:` pattern (#160): `t:goblin -a:zzzzq` and `t:goblin or a:zzzzq` each give 576, `t:goblin`'s count with extras (547 without), while ours gives 547. `artists` doesn't (`t:goblin artists>=1` 547 on both sides). Our extras rule (`src/db/search/extras.ts`) has no case for `a:`. Counted in printings, as the row is: with `include:extras` ours gives 427 to Scryfall's 428, and without extras Scryfall's `a:grantwest -is:extra` gives 359 to our 358. The one printing left is Remodel (unh 108), whose printing names its artist "Lars Grant-“Wild Wild”-West". Scryfall finds it by another name it keeps for the artist, which no printing of ours holds, a difference that stays (Ronny, Oct 30; research note §2, "Artists", as `a:"feed me"`). So the 70 printings are 69 extras (427 − 358; Lars Grant-West's tokens, such as the Apes of tm3c, totc, ttsr and tc14) and Remodel. Counted in cards instead, a second measure that gives the same answer: the 69 extra printings are 17 cards, and Scryfall's `a:grantwest -is:extra` gives 143 cards to our 142, Remodel again. Seen on the way and not traced: `t:goblin a:a` gives 459 cards on Scryfall with `-is:extra` and 418 here. Scryfall's `a:a` and `a:ar` find Goblin Bully (por 131, Pete Venters), and `a:b` and `a:i` don't, so Scryfall matches it on something other than the artist name on the printing. That may be the other artist names it keeps.

**f03, 3 printings fewer: watermark words show extras on Scryfall (#159, fixed by #169).** Rerun on both sides at 00:55 Chicago time, Nov 3: ours 183, Scryfall 182, the variation alone. Before it: Scryfall's 182 hold four Orzhov-marked tokens (Bat tgk2 3, Cleric tgk2 4, Spirit tgk2 2 and trna 10); its `wm:orzhov -is:extra` gives 178. Ours holds one printing Scryfall hides, the variation Shadow Lance (gpt 14★), so 178 + 1 = 179, and with `include:extras` 183.

**f02, f04 and f05: variations.** Scryfall hides a variation unless the search asks for one (research note §2, "Kinds of set"), and our card file keeps them. `is:variation` names the same printings on both sides: f02's are Kuja, Genome Sorcerer's fin 399† and 544†; f04's Drudge Skeletons (4ed 107†, German) and Game of Chaos (5ed 232†); f05's Kuja's fin 232†, 399†, 497† and 544†. f07 has no variation (ours `frame:showcase frame:legendary is:variation unique:prints` 0), nor does f01.

**f09 and f15, content warnings (decision 49).** Our search never shows a printing with a content warning, so `is:contentwarning` finds nothing. Scryfall finds the seven cards (Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils), as research note §2 measured. And Scryfall's `is:reserved` shows them, as `banned:` does (e15, #152's block): `is:reserved -is:contentwarning` gives our 567, `is:reserved is:contentwarning` gives Cleanse, Imprison, Invoke Prejudice and Jihad, and `!Jihad is:reserved` finds Jihad, which `!Jihad`, `!Jihad r:rare` and `!Jihad frame:old` don't. So f08 matches: `frame:old` leaves them out on both sides.

**What the matches test.** f06: both sides ignore an unknown stamp with a warning ("Unknown security stamp “star”") and give the 8 Pests. f07: two frame words need both. f08: `old` is the 1993 and 1997 frames. f10: `is:adventure` reads a reversible card's face layouts, the three Omens among them. f11: `is:outlaw` takes an Assassin, Mercenary, Pirate, Rogue or Warlock, creature or not, or a changeling. f12: `is:bear` is power, toughness and mana value on the front face. f13: `is:phyrexian` reads a Phyrexian symbol in the mana cost or any rules text. f14: `is:masterpiece` reads the set type. f15: `is:reserved` reads the Reserved List flag. f16: `pwdeck` is `is:planeswalker_deck`'s alias. f17: `is:full` reads the full-art flag. f18: `is:galaxyfoil` reads the galaxy-foil promo type.

**Against the research note's Oct 30 and 31 counts.** Those were taken without `game:paper`, some with extras. Without `game:paper` today (`--all-games`), Scryfall gives f01 463, f02 1,123, f03 186, f04 5,133, f05 6,446, f12 1,072, f13 73 and f15 571 (f11 1,359), the note's counts exactly. So the digital-only printings our database doesn't hold (decision 31) are 35 for f01, 35 for f02 and 4 for f03, 52 cards for f12 and 52 for f11; f04, f05, f13 and f15 have none. With the note's own options, Scryfall gives `frame:old` 7,402, `is:adventure` 159, `is:full` 964 and `is:galaxyfoil` 283 with `--extras` and `game:paper`, and `is:masterpiece` 900 and `is:pwdeck` 180 with `--extras -is:digital`: the note's counts. `frame:showcase frame:legendary -is:digital` with `--extras` gives 1,443 printings to the note's 1,372 of Oct 30 ("Frames"); three days' newer cards may account for the 71, but that isn't traced.

### #154 (15g): the last word groups, g01–g15 and the prefer: and order: names, Nov 2, 2026

Both sides ran at 22:25 Chicago time, Nov 2 (g14 rewritten and rerun on both sides at 22:34): ours on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`), Scryfall's with User-Agent `LocalCardboard/0.3.1`. One or two searches for each group, each testing the group's own rule rather than repeating q01–q42 (q20–q22 and q36 already test `usd` and `unique:prints`, q31 and q32 `has:watermark`); where `docs/research/scryfall-search.md` §2 measured a search for a group, it is reused (g01–g13, g15). `shop:` and `shopprice` are our own words (decision 68), with no Scryfall count, so they are left out. `prefer:` and `order:` change no count, so they are compared by their first 10 names in order, under "prefer: and order:" below, and aren't in `src/tools/side-by-side.txt`.

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| g01 | has: fields: a printed field | `has:flavorname` | 524 | 524 | 0 (−3, our bug #163, before #169's fix) |
| g02 | has: fields: on any printing of the card | `has:related` | 6,505 | 6,673 | −168: related cards Scryfall's data doesn't publish (−1,146 before #169's fix, with our bug #163's 978) |
| g03 | Default printings: cards | `is:default` | 33,000 | 33,000 | 0 (+1, our bug, before #158's fix) |
| g04 | Default printings: printings, extras too | `--extras --unique prints is:atypical` | 31,456 | 31,495 | −39: 44 unpublished leftovers, less 5 variations |
| g05 | Finishes | `is:etched -is:foil` | 881 | 881 | 0 |
| g06 | Languages: a printed language | `lang:ph` | 33 | 33 | 0 |
| g07 | Languages: one language per printing | `lang:ja` | 420 | 30,853 | −30,433: English or the only printed language (decision 65) |
| g08 | Prices | `usd>1000` | 82 | 100 | −18: printings MTGJSON gives no TCGplayer price |
| g09 | Tags: a function tag by an alias | `otag:"dethrone effect"` | 12 | 12 | 0 |
| g10 | Tags: an art tag by an alias | `art:chipmunk` | 188 | 188 | 0 |
| g11 | Printing history: print counts | `paperprints=1` | 13,834 | 13,834 | 0 (13,841 before #166) |
| g12 | Printing history: printed in | `in:lea` | 289 | 289 | 0 |
| g13 | Printing history: reprints | `is:reprint` | 16,076 | 16,075 | +1: a variation |
| g14 | unique: by artwork | `t:pest unique:art game:paper` | 15 | 15 | 0 |
| g15 | unique: by printing | `--unique prints t:creature` | 48,468 | 48,422 | +46: variations |

Six of the 15 match, seven since #158's fix and eight since #169's (g01; g02 now differs by its 168 alone). Of the nine that differed, g01, g02 and g03 are bugs in our search (#163, a new issue, and #158, which fixed g03), and the rest are rules we follow by design or gaps in the data.

**g01 and g02: five has: words show extras on Scryfall (#163, fixed by #169).** Rerun on both sides at 00:55 Chicago time, Nov 3, once #169 had them show extras (`npm run side-by-side -- --only q31,q32,e01,f01,f03,g01,g02`, Nov 2's card data, User-Agent `LocalCardboard/0.4.0`): g01 524 on each, g02 6,505 and 6,673, the 168 below. With `include:unstocked` in an area with no shop, ours now gives Scryfall's count for each search the issue measured: `not:related` 31,890 (Scryfall 31,729: 161 more here, the 168 below less the 7 content-warning cards only Scryfall shows, as `has:related` and `not:related` together give 38,395 here and 38,402 there), `has:back` 1,422 (1,423, the content-warning card), `has:tcgplayer` 35,226, `has:cardmarket` 34,761, `t:goblin -has:flavorname` and `-has:back` 576, `t:goblin has:cardmarket` 561, `t:goblin or has:flavorname` 1,094; `has:flavor` 21,425, `has:artist` 33,352, `has:indicator` 361 and `has:stamp` 11,541 are unchanged. Before it: On Scryfall `has:flavorname`, `has:related` (`not:related` too), `has:back`, `has:tcgplayer` and `has:cardmarket` show extras for the whole search, as the watermark words do (#159), and our extras rule (`src/db/search/extras.ts`) doesn't count them among the words that show them. Scryfall's `has:flavorname -is:extra` gives our 521, and ours with `include:extras` its 524: the three are the Food, Marit Lage and Myr tokens. `has:back` gives 173 here and 1,423 there (173 with `-is:extra`), `has:tcgplayer` 33,323 and 35,226 (33,323), `has:cardmarket` 33,328 and 34,761 (33,328), rerun on both sides at 00:34 Chicago time, Nov 3, once #158 counted Sticker sheet as an extra (`npm run search -- --each` and `npm run scryfall:search`, Nov 2's card data, User-Agent `LocalCardboard/0.4.0`); before it ours were 33,324 and 33,329, Sticker sheet the one card more. It holds negated: `t:goblin -has:flavorname` and `-has:back` give `t:goblin`'s 547 here and its 576 with extras there. The other field words don't: `has:flavor`, `has:artist`, `has:lights`, `has:multiverseid`, `has:arenaid`, `has:mtgoid`, `has:illustration`, `has:printedtext` and `has:localizedname` give the same with and without `-is:extra` on Scryfall. `has:related` also misses 168 cards with extras on both sides (ours 6,505 with `include:extras`, Scryfall 6,673; Scryfall's `-is:extra` 5,695 to our 5,527): Scryfall's search knows related cards its card data doesn't publish, as `docs/research/scryfall-search.md` §2 ("Text and parts") found on Oct 30 (6,399 and 6,567, also 168 apart). Not fixed in #154.

**g03: Secret Lair's Sticker sheet (#158, fixed).** Rerun on both sides at 23:43 Chicago time, Nov 2, once #158 counted Sticker sheet as an extra (`npm run side-by-side -- --only q04,q28,q29,g03,i14`, same files, User-Agent `LocalCardboard/0.4.0`): 33,000 on each. Before it: `is:default -!"Sticker sheet"` gives 33,000 on both sides.

**g04: the unpublished leftovers.** Scryfall's 31,495 atypical printings are the 44 Secret Lair printings no field in the card data tells apart (§2, "Default and atypical printings, recounted", Nov 1: 31,495 and 31,451 then too) more than ours without variations: our `is:atypical -is:variation` gives 31,451. Ours shows 5 atypical variations Scryfall hides unless asked (`is:atypical is:variation` gives 5 on both sides), so 31,456.

**g07: one language per printing (decision 65).** Our card file holds each printing in English or its only printed language, so `lang:ja` finds the 420 cards whose Japanese printing has no English one; Scryfall finds every card printed in Japanese. A shop's Japanese copy of an English printing would count here; with no stock, none does. g06 matches: our card file holds 49 Phyrexian printings (33 cards), as many as Scryfall's `--unique prints lang:ph`, so none has an English printing that stands in for it.

**g08: printings MTGJSON gives no TCGplayer price.** Scryfall's 117 printings over $1,000 (`--unique prints`) hold the 100 cards. 95 of them are over $1,000 here too; the other 22 have no `card_price` row, so they match no `usd` term. That alone can't tell MTGJSON having no price from our import dropping one, so after the review MTGJSON's own files were checked (22:56, Nov 2): `import:prices` matches a price to a printing through `cardIdentifiers.csv.gz` (MTGJSON's ID to the Scryfall ID) and keeps only `cardPrices.csv.gz`'s TCGplayer retail rows for paper (`src/lib/mtgjson/csv.ts`), and the same build, `5.3.0+20261102`, downloaded with our User-Agent and checked against its SHA-256, gives each of the 22 its MTGJSON ID under its Scryfall ID, with the same TCGplayer product ID as ours, and no TCGplayer row at all. Their only prices there are other sellers': Cardmarket's for all 22, and for some Card Kingdom's (Mox Jet, Badlands, Wheel of Fortune, Force of Negation) or Manapool's (Tropical Island fbb 288, Force of Negation, The Eternal Wanderer). So MTGJSON carries no TCGplayer price for them, and our import dropped none. The 22 are 14 serialized printings (Aragorn, the Uniter ltr 741z, Swords to Plowshares sld 713, the Ravnica Remastered shock lands rvr 407z, 413z and 415z, …), Alpha and Beta's Wheel of Fortune lea 183, Mox Jet leb 263 and Badlands leb 278, the French Bayou, Tropical Island and Underground Sea (fbb 283, 288, 290) and two Japanese promos (Force of Negation rfin J1, The Eternal Wanderer pw26 4). They are the only printings of 18 cards over $1,000 on Scryfall: Aragorn, the Uniter, Badlands, Bayou, Castle Ardenvale, Elesh Norn // The Argent Etchings, Force of Negation, Leonardo da Vinci, Luck Bobblehead, Mox Amber, Mox Jet, Overgrown Tomb, Ragavan, Nimble Pilferer, Stomping Ground, Sword of Hearth and Home, Swords to Plowshares, The Eternal Wanderer, Watery Grave and Wheel of Fortune. Every card on our list is on Scryfall's. Ours has two printings over $1,000 Scryfall's list lacks, Black Lotus ced 233 and 30a 228, both in memorabilia sets, extras that neither side's card count shows. The research note's Nov 1 counts were 100 there and 79 here (§2, "Prices"), on Oct 29's MTGJSON prices. Our card data doesn't keep Scryfall's prices, so the two sides' prices weren't compared printing by printing; at this line none needed to be, as every printing over $1,000 on Scryfall that has a TCGplayer price in MTGJSON's file is over $1,000 here too.

**g11: Arena-only printings in paper sets.** The 7 cards are #123's: Cranial Archive, Empty the Pits, Mardu Blazebringer, Mardu Hateblade, Oracle of the Alpha, Rakshasa Deathdealer and Snowhorn Rider each have an Arena-only printing in a paper set (Mardu Hateblade's ktk 16y), which Scryfall's `paperprints` counts. `paperprints=1` with those seven names gave 7 here and none there. (Fixed by #166, rerun on both sides at 23:57, Nov 2, on the same Default Cards file: the Scryfall import now keeps each digital-only printing's set and variation flag, and `paperprints` counts those in a paper set, so g11 gives 13,834 on both sides. `prints=1` and `is:unique` agree too; `docs/research/scryfall-search.md` §2, "Print counts".)

**g13: a variation.** Diplomatic Relations' variation eoe 177† (released 2026-03-21) carries the reprint flag, and eoe 177 doesn't; Scryfall hides variations unless asked, so `!"Diplomatic Relations" is:reprint` finds nothing there and the card here. `is:reprint -is:variation` gives 16,075 on both sides. This is the one card more that #125's lines in `docs/research/scryfall-search.md` §2 ("Reprints and first prints") put down to Sticker sheet, which isn't a reprint: `is:reprint -!"Sticker sheet"` still gives 16,076 here. §2 is now corrected (Nov 2).

**g15: variations.** Ours counts the 46 creature variations Scryfall hides unless asked: `--unique prints t:creature is:variation` gives 46 on both sides, and our `t:creature -is:variation unique:prints` 48,422, as #138 found.

**How the list writes g14.** Scryfall's `--unique art` option (the API's `unique=art`) shows no extras, where the word `unique:art` does: `--unique art t:pest` gives 10 there, `--unique art --extras t:pest` and `t:pest unique:art game:paper` 15. Our side always shows extras with `unique:art` (decision 55), so a list line with `--unique art` compares unlike counts; g14 holds the word in the search instead, with `game:paper` beside it, as q20 does. Its 15 include Bin Chicken's and four Pest tokens' artworks, as #139 found.

**What the matches test.** g05 finds the cards with a printing that comes etched and not in foil; g06 a language whose cards are printed in it alone; g09 and g10 a tag by an alias, `dethrone effect` for `pseudo-dethrone` and `chipmunk` for `squirrel`; g12 the cards with a printing in a set, through all their printings; g14 one result for each artwork, extras shown.

**prefer: and order:.** The first 10 names in order, Scryfall's from `npm run scryfall:search -- --names 10 --printings '<search> game:paper'` and ours from `npm run search -- --place 0,0 --miles 1 '<search> include:unstocked'` on the full card database, both sides run between 22:25 and 22:40, Nov 2; g20 was run again on both sides at 22:56 and 22:57 after the review, to give both its lists in full (User-Agent `LocalCardboard/0.4.0`), ours giving the ten listed before and Scryfall's starting with the four named before. Each line is a card as both sides showed it, with its printing; a printing in brackets is Scryfall's where ours differs.

| # | Search | First 10 names, ours (Scryfall's printing where it differs) | Same? |
|---|---|---|---|
| g16 | `t:creature order:edhrec` | Birds of Paradise plst GK2-82 (msc 170), Solemn Simulacrum msc 215, Llanowar Elves fdc 213 (fdn 227), Esper Sentinel sld 2123 (mh2 12), Elvish Mystic fdc 202 (hoc 205), Sakura-Tribe Elder soc 285, Eternal Witness m3c 227 (cmm 286), Roaming Throne lci 258, Blood Artist plst INR-97 (soc 209), Delighted Halfling ltr 158 | The same names in the same order; 6 printings are our pick |
| g17 | `game:paper order:power direction:desc` | Infinity Elemental und 54, B.F.M. (Big Furry Monster) ugl 29, Dawnsire, Sunstar Dreadnought eoe 238, Yargle and Multani mom 256, Impervious Greatwurm 2x2 152, Emrakul, the Aeons Torn 2x2 1, Worldspine Wurm dsc 206, Death's Shadow sld 474 (2xm 82), Emrakul, the Promised End inr 330 (inr 5), Krosan Cloudscraper mkc 175 | The same names in the same order; 1 printing is our pick, Emrakul, the Promised End Scryfall's inr 5 since #164 (inr 330 before). 33,357 cards on each since #158; 33,358 before it, Sticker sheet (both sides rerun at 00:34 Chicago time, Nov 3) |
| g18 | `t:goblin order:cmc direction:desc` | Goblin Dynamo lgn 97, Ignition Team cns 34, Akki Battle Squad nec 18, Bog Hoodlums lrw 100, Bolg, Erebor's Reckoning hoc 102, Goblin Goliath j25 557 (gnt 4), Goblin Marshal uds 85, Great Ugly-Looking Goblin // Clap! Snap! hob 74, Muxus, Goblin Grandee plst JMP-24 (jmp 24), Ponyback Brigade ktk 191 | The same names in the same order; 2 printings are our pick |
| g19 | `t:goblin order:released direction:asc prefer:oldest` | Goblin Balloon Brigade lea 153, Goblin King lea 154, Mons's Goblin Raiders lea 164, Goblin Artisans atq 26, Goblin Digging Team drk 65, Goblin Hero drk 66, Goblin Rock Sled drk 67, Goblin Wizard drk 69, Goblins of the Flarg drk 70, Marsh Goblins drk 93 | The same, printings too |
| g20 | `t:goblin order:released prefer:newest` | Arms Dealer plst J22-493, Guttersnipe plst TDC-217, Beetleback Chief plst TDC-205, Sting-Slinger plst ECL-161, The Muckslinger Gang mbc 46, Wort, Boggart Auntie sld 2844, Goblin Rabblemaster sld 2836, Boggart Shenanigans sld 2834, Muxus, Goblin Grandee sld 2833, Stingerquill Voxmancer // Vicious Verse fra 151 | The same, printings too, since #164 (both sides rerun Nov 3, 00:05–00:15). Before it, ours put Arms Dealer fourth |
| g21 | `t:pest order:usd` | Blex, Vexing Pest stx 148, Gorma, the Gullet soc 3, Blech, Loafing Pest sos 176, Signal Pest mbs 131, Teacher's Pest sos 238, Pest Mascot sos 209, Shopkeeper's Bane sos 159, Overgrown Pest mom 197 (all 8) | The same, printings too |
| g22 | `t:pest prefer:oldest` | Blech, Loafing Pest sos 176 (sos 298), Blex, Vexing Pest stx 148 (stx 322), Gorma, the Gullet soc 3, Overgrown Pest mom 197, Pest Mascot sos 209, Shopkeeper's Bane sos 159, Signal Pest mbs 131, Teacher's Pest sos 238 (all 8) | The same names; 2 printings released the same day as Scryfall's |
| g23 | `t:pest prefer:usd-high` | Blech, Loafing Pest sos 298, Blex, Vexing Pest stx 322, Gorma, the Gullet soc 3, Overgrown Pest mom 197, Pest Mascot sos 209, Shopkeeper's Bane sos 159, Signal Pest dci 66, Teacher's Pest sos 238 (all 8) | The same, printings too |

Each search found the same number of cards on both sides, as without its `prefer:` or `order:`, g17 since #158 hid Sticker sheet. The names come in the same order in all eight, g20 since #164.

- **The printing shown (g16–g18, g22).** Without a `prefer:`, a card is shown by our default pick, not Scryfall's (decision 69), so nine printings differ in g16–g18 (ten before #164, which shows g17's Emrakul, the Promised End by inr 5, as Scryfall does), as #140–#142 found; these orders go by the card, so the names don't move. g22's `prefer:oldest` picks Blech and Blex by their release date, and of each card's printings released that day ours took the default one (sos 176, stx 148) where Scryfall takes another (sos 298, stx 322), which §2 ("prefer:oldest, newest and best") said we didn't follow. Since LOC-33 ours shows sos 298 and stx 322 too, all eight as Scryfall's (rerun Nov 27, 2026; §2, "Printings released the same day, for `prefer:`").
- **g20: a day's collector numbers (#164, fixed).** The first five are released the same day, 2026-10-19, four of them in The List (plst). Scryfall orders them by every digit of the collector number as one number (J22-493 as 22493, before TDC-217), as its `order:set` does; ours read only the first run of digits (J22-493 as 22, after ECL-161) until #164, which sorts them as `order:set` does. On The List's 483 printings of that day (`s:plst date=2026-10-19 unique:prints order:released direction:asc`), none of Scryfall's first 175 was in the same place on ours before #164, and all 175 are since (rerun on both sides Nov 3).
- **g21 and g23** sort and pick by price: Scryfall's prices and MTGJSON's put the eight Pests in the same order and pick the same dearest printings.

### #155 (15h): the land nicknames, h01–h21, Nov 2, 2026

Both sides ran at 22:35 Chicago time, Nov 2: ours on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`), Scryfall's with User-Agent `LocalCardboard/0.3.1`. One search for each of the 22 nicknames in `data/land-lists.json`, in its order; `is:fetchland` is q30 (#151's block), so it isn't listed twice. Tickets 9a–9c (#127–#129) measured each on Nov 2 and explained each list against Scryfall's (`docs/research/scryfall-search.md` §2, "Land nicknames"): which are a cycle tag's cards, which follow Scryfall's cards where no cycle tag holds them, and the aliases.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q30 | `is:fetchland` | 10 | 10 | 0 (q30) |
| h01 | `is:dual` | 10 | 10 | 0 |
| h02 | `is:shockland` | 10 | 10 | 0 |
| h03 | `is:checkland` | 10 | 10 | 0 |
| h04 | `is:painland` | 10 | 10 | 0 |
| h05 | `is:bikeland` | 10 | 10 | 0 |
| h06 | `is:bondland` | 10 | 10 | 0 |
| h07 | `is:bounceland` | 17 | 17 | 0 |
| h08 | `is:canopyland` | 6 | 6 | 0 |
| h09 | `is:creatureland` | 50 | 50 | 0 |
| h10 | `is:fastland` | 10 | 10 | 0 |
| h11 | `is:filterland` | 22 | 22 | 0 |
| h12 | `is:gainland` | 15 | 15 | 0 |
| h13 | `is:pathway` | 10 | 10 | 0 |
| h14 | `is:scryland` | 10 | 10 | 0 |
| h15 | `is:surveilland` | 10 | 10 | 0 |
| h16 | `is:shadowland` | 10 | 10 | 0 |
| h17 | `is:slowland` | 10 | 10 | 0 |
| h18 | `is:storageland` | 12 | 12 | 0 |
| h19 | `is:tangoland` | 10 | 10 | 0 |
| h20 | `is:tricycleland` | 10 | 10 | 0 |
| h21 | `is:triland` | 10 | 10 | 0 |

All 22 match, each the card count §2 measured, so no count has moved since 9a–9c.

**By printing, as §2 measured.** Each nickname run again on both sides by printing (`--unique prints`, ours `unique:prints`), then with extras too: the 44 counts are §2's, on both sides. Without extras, ours and Scryfall's are the same for all 22 (from `is:canopyland`'s 35 to `is:creatureland`'s 308). With extras, 21 are the same and `is:triland` gives 181 on ours and 180 on Scryfall: Savage Lands fmsc 55, a memorabilia front card named as the land, which ours finds as a printing of a listed name and Scryfall's `is:triland` doesn't, as §2 says (#129, "Not followed"). It has its own oracle ID, so with extras it is one card more too (11 cards on ours, 10 on Scryfall's); without extras, h21's count, both sides hide it. `is:creatureland` with extras gives 53 cards and 322 printings on both sides, the Mutavault token card (tecl 11) among them (#128).

### #156 (15i): the rule nicknames, i01–i14, Nov 2, 2026

Both sides ran at 22:42 Chicago time, Nov 2: ours on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`), Scryfall's with User-Agent `LocalCardboard/0.3.1`. One search for each rule nickname: the commander roles (`src/db/search/commander-roles.ts`, #130), the card shapes (`card-shapes.ts`, #131) and the printing nicknames (`printing-nicknames.ts`, #132), 13 words, and `is:fwb`, which ours ignores, so 14 (the ticket said 15). No earlier block lists one. Each is a search `docs/research/scryfall-search.md` §2 measured earlier on Nov 2, on these same files ("Commander roles", "Card shapes", "Printing nicknames"), and each count is the one §2 gives, on both sides, so the reasons below are §2's, checked again today where a count differs (and i14's, now corrected in §2).

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| i01 | Commander roles: can be your commander | `is:commander` | 3,809 | 3,809 | 0 |
| i02 | Commander roles: can be your commander in Brawl | `is:brawler` | 2,306 | 2,306 | 0; +9 before #168's fix, the cards banned as commander in Competitive Brawl |
| i03 | Commander roles: can be your commander in Duel Commander | `is:duelcommander` | 3,438 | 3,439 | −1: The Eternity Elevator; +26 before #168's fix, the 27 cards banned as commander there less it |
| i04 | Commander roles: can be your Oathbreaker | `is:oathbreaker` | 295 | 295 | 0 |
| i05 | Commander roles: a partner or a pairing | `is:partner` | 228 | 228 | 0 |
| i06 | Card shapes: keyword abilities only (French vanilla) | `is:frenchvanilla` | 1,090 | 1,089 | +1: Scavenger Regent |
| i07 | Card shapes: modes to choose from | `is:modal` | 820 | 820 | 0 |
| i08 | Card shapes: something enters | `is:etb` | 7,780 | 7,780 | 0 |
| i09 | Card shapes: a companion | `is:companion` | 10 | 10 | 0 |
| i10 | Printing nicknames: previewed by Scryfall | `is:scryfallpreview` | 4 | 6 | −2: a preview list the card data doesn't carry |
| i11 | Printing nicknames: a Final Fantasy printing | `is:ff` | 741 | 741 | 0 |
| i12 | Printing nicknames: foreign black-bordered | `is:fbb` | 532 | 534 | −2: content warnings (decision 49) |
| i13 | Printing nicknames: foreign white-bordered | `is:fwb` | refused, ignoring `is:fwb` | 295 | no data: printings in other languages (decision 56) |
| i14 | Printing nicknames: an extra | `is:extra` | 6,023 | 6,030 | −7: content warnings (decision 49); −8 before #158's fix, Sticker sheet the eighth |

Seven of the 14 match, and `is:fwb` has no data behind it here. Of the six that differ, only i14's Sticker sheet was a bug in our search (#158, since fixed: i14 now differs by the content warnings alone); the rest are lists Scryfall's card data doesn't carry, one card each way against a rule, and content warnings. No new issue. (i02 and i03 turned out to be in the card data after all, and match since #168: below.)

**i02, nine cards more: Brawl's list (§2, "Commander roles"; #168, fixed).** Scryfall leaves out nine cards legal in Brawl, which this block first thought no field in its card data marks, as if from a list of cards that can't be the commander there: Ragavan, Nimble Pilferer; Light-Paws, Emperor's Voice; Old Stickfingers; Rusko, Clockmaker; Spider-Man 2099; Yuriko, the Tiger's Shadow; Ajani, Nacatl Pariah; Tamiyo, Inquisitive Student; and Wrenn and Six. Today `f:brawl` finds all nine on Scryfall and `is:brawler` none of them; ours without the nine gives Scryfall's 2,306.

**i03, 26 cards more: Duel Commander's list (§2, "Commander roles"; #168, fixed but for The Eternity Elevator).** Scryfall leaves out the 27 cards on Duel Commander's list of those banned as commander (Derevi, Empyrial Tactician; Edgar Markov; Geist of Saint Traft; …), which this block first thought no field marks, and finds The Eternity Elevator, a Spacecraft with no power or toughness, which our rule leaves out as `is:commander` and `is:brawler` do on both sides (`is:duelcommander !"The Eternity Elevator"`: 1 there, 0 here). 3,439 − 1 + 27 = 3,465. The 27 weren't named again today.

**i02 and i03 since #168: the lists are in the card data.** Both lists are in each card's legalities, as `restricted` (banned as commander), which our rule had counted as legal, as `f:` does: Scryfall's `restricted:duel` gives exactly the 27 cards on Duel Commander's published list (duelcommander.org/banlist, last updated July 27, 2026), and `restricted:competitivebrawl` the 11 paper cards on Wizards' Competitive Brawl list of those banned as commander (magic.wizards.com/en/banned-restricted-list), 9 of them legal in Brawl, the nine above; `restricted:duel is:duelcommander` and `restricted:competitivebrawl is:brawler` find nothing there. So `is:duelcommander` now leaves out a card restricted in Duel Commander, and `is:brawler` one restricted in Competitive Brawl (`src/db/search/commander-roles.ts`). Rerun on both sides at 00:54 Chicago time, Nov 3 (`npm run side-by-side -- --only i01,i02,i03`; Default Cards `default-cards-20261102220652`, imported Nov 3, 12:05 AM; User-Agent `LocalCardboard/0.4.0`): `is:brawler` 2,306 on both, `is:duelcommander` 3,438 here and 3,439 there, The Eternity Elevator, which stays out (Ronny, Nov 2: no one-card exception), and `is:commander` still 3,809 on both.

**i06, one card more: Scavenger Regent (§2, "Card shapes").** Its reversible printing has two creature sides, "Flying" and "Ward—Discard a card.", and no Adventure spell, where Scryfall reads the card's Adventure. `is:frenchvanilla -!"Scavenger Regent"` gives 1,089 here, and Scryfall's `is:frenchvanilla !"Scavenger Regent"` nothing.

**i10, two cards fewer: Scryfall's own preview list (§2, "Printing nicknames").** Both sides find Archmage's Charm, Kraul Stinger, Snarespinner and Whirlwind Denial, whose card data names Scryfall as the preview source with a Scryfall card page as the link. Scryfall also finds Dig Through Time and Goblin Cratermaker, whose printings have no preview in the card data at all, so its search reads a list we can't.

**i12 and i14: content warnings (decision 49).** Our search never shows a printing with a content warning, and on Scryfall `is:fbb` and `is:extra` show them: `is:fbb is:contentwarning` gives Crusade and Pradesh Gypsies, and `is:fbb -is:contentwarning` our 532. `is:extra -is:contentwarning` gives 6,023 there, so the seven cards (Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils) are seven of i14's eight.

**i14's eighth: Secret Lair's Sticker sheet (#158, fixed).** Rerun on both sides at 23:43 Chicago time, Nov 2, once #158 counted Sticker sheet as an extra (`npm run side-by-side -- --only q04,q28,q29,g03,i14`, same files, User-Agent `LocalCardboard/0.4.0`): 6,023 here, 6,030 there, the seven content warnings. Before it: Scryfall's `is:extra !"Sticker sheet"` finds it, ours doesn't, and `is:extra -is:contentwarning -!"Sticker sheet"` gives 6,022 there to our 6,022 with `-!"Sticker sheet"`. It's the card #149–#154 found, which our extras rule doesn't count as an extra. §2 ("Printing nicknames") put this one card down to "a card `is:funny` misses", naming the sticker sheet and Baldur's Gate Wilderness as such cards; it is Sticker sheet alone: Scryfall's `is:extra is:funny -!"Sticker sheet"` gives our 938. §2 is now corrected (Nov 2). Not fixed in #156.

**i13: `is:fwb`.** It finds Revised's printings in German, French and Italian (295 cards; `is:fwb -s:3ed` finds nothing on Scryfall today), and Scryfall's English card file, which we load, holds only Revised's English ones. So ours ignores it with a warning and, with nothing else in the search, refuses it (decision 56).

**What the matches test.** i01 reads the front face's type line, rules text that says it can be your commander, and Commander's banned list; i04 a planeswalker in front, legal in Oathbreaker; i05 the pairing keywords, Backgrounds and Time Lord Doctors; i07 a line of modes on any face; i08 "enters" anywhere in the rules text, reminder text too; i09 the Companion keyword; i11 a promo type naming a Final Fantasy game; i12 the five foreign black-bordered sets.

**Against §2's counts.** Every count above is §2's, taken earlier on Nov 2 on the same files with `game:paper`, so nothing moved since.

### #167 (16b): the set nicknames, j01–j19, Nov 3, 2026

Both sides ran at 02:05 Chicago time, Nov 3: ours on the full card database loaded from Default Cards `default-cards-20261102220652` (imported Nov 3, 12:05 AM), Scryfall's with User-Agent `LocalCardboard/0.4.0`. Searches for Scryfall's set nicknames (`src/db/search/set-nicknames.ts`) and squashed set names, by each set word, for the extras a set word shows by a nickname or name, and two words that aren't nicknames. `docs/research/scryfall-search.md` §2, "Set nicknames", measured each earlier on Nov 3, with the same counts.

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| j01 | Set nicknames: Alpha | `s:alpha` | 289 | 289 | 0 |
| j02 | Set nicknames: Beta | `s:beta` | 291 | 291 | 0 |
| j03 | Set nicknames: Unlimited | `s:unlimited` | 291 | 291 | 0 |
| j04 | Set nicknames: Revised | `s:revised` | 295 | 295 | 0 |
| j05 | Set nicknames: by e: | `e:alpha` | 289 | 289 | 0 |
| j06 | Set nicknames: by in: | `in:alpha` | 289 | 289 | 0 |
| j07 | Set nicknames: by in: | `in:revised` | 295 | 295 | 0 |
| j08 | Set nicknames: by b: | `b:alpha` | 3,577 | 3,579 | −2: content warnings (decision 49) |
| j09 | Set nicknames: by g: | `g:alpha` | 289 | 290 | −1: a content warning (decision 49) |
| j10 | Set nicknames: a short one | `s:ff` | 312 | 312 | 0 |
| j11 | Set nicknames: an Arena code | `s:dar` | 265 | 265 | 0 |
| j12 | Squashed names: a mark dropped | `s:"urzas saga"` | 335 | 335 | 0 |
| j13 | Squashed names: spaces dropped | `s:khansoftarkir` | 254 | 254 | 0 |
| j14 | Extras: s: by a nickname hides them | `s:secretlair` | 1,793 | 1,793 | 0 |
| j15 | Extras: b: by a nickname shows them | `b:secretlair` | 1,827 | 1,827 | 0 |
| j16 | Extras: g: by a name shows them | `g:"secret lair drop"` | 1,941 | 1,941 | 0 |
| j17 | Set nicknames: negated | `-s:alpha` | 33,357 | 33,357 | 0 |
| j18 | Not a nickname | `s:10th` | 0 | 0 | 0 |
| j19 | Not a nickname, by in: | `in:4th` | refused, ignoring `in:4th` | 0 | an unknown value warns here (step 2 of `docs/agents/search-words.md`) |

**j08 and j09: content warnings.** A set word naming lea shows its content-warning cards on Scryfall, which we never show (decision 49): Crusade and Pradesh Gypsies (`b:alpha is:contentwarning` gives those two there, `g:alpha is:contentwarning` Crusade). `b:lea` and `g:lea` give the same counts on both sides as `b:alpha` and `g:alpha`, so the nickname reads the same set.

**j14–j16: extras.** Scryfall's `s:` shows a set's extras when it names the set by code alone (`s:sld` 1,827, `s:secretlair` 1,793), while `b:` and `g:` show them by any name (`b:sld`, `b:secretlair` and `b:"secret lair drop"` 1,827; `g:` 1,941 each). Before #167 ours showed them for `b:` and `g:` by code alone ([November 3 change to extras](https://github.com/Local-Cardboard/localcardboard/blob/8d4a1b885629f0ad1b0324516858eb3e692a8709/docs/adr/0059-extras-left-out.md)), so `b:"secret lair drop"` would have hidden them.

**j19: `in:4th`.** `4th` isn't one of Scryfall's nicknames (`s:4th` finds nothing there), so it stays unknown: Scryfall finds nothing, and ours ignores it with a warning, as it does `in:zzz` (#124).
