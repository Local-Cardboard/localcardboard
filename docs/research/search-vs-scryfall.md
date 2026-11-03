# Our search beside Scryfall's: the side-by-side check (issue #50)

About 100 test searches, each run on our full card database and through Scryfall's own search on the same day, with every difference in the counts explained (decision 67). It runs by hand before the build PR is marked ready, never in CI (decision 21). Each ticket that adds searches to the list adds a block under "Results" below, with that day's counts.

## How to run it

On the full card database, on a day its cards, prices and tags were imported (`import_run` shows the files' dates):

```sh
PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side
PGHOST=/var/run/postgresql DATABASE_URL=postgresql:///localcardboard npm run side-by-side -- --only q01,q02
```

The searches are in `src/tools/side-by-side.txt`, one a line: a label, any of Scryfall's options as `npm run scryfall:search` takes them (`--extras`, `--unique prints`, `--unique art`), then the search as typed on Scryfall. Each ticket adds its own block at the end, headed by a comment naming the ticket. `--only` runs just some labels, such as one block. Scryfall's side goes at about one search a second, so 100 take about two minutes. The command's usage comment (`src/tools/side-by-side.ts`) has the details.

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
| q04 | `art:animal` | 9,725 | 9,724 | +1: Sticker sheet, #158 |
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

14 of the 15 new searches match, and the rules they test hold on both sides: q09 and q11 give the same count, as "and" binds tighter than "or"; q07 and q08 ignore the hyphen and the accent of Lim-Dûl; q12–q14 match Westvale Abbey's back face (Ormendahl) for its type line and power, and `-t:creature` rejects the card because one face is a creature. q14 finds no card on either side, and Scryfall says so in its warning.

**q04, one card more: Sticker sheet (#158).** Secret Lair's Sticker sheet (sld 335–339, typed `Stickers`) has art tagged `black-cat`, `kitten` and `fish`, all under `animal`, and our search shows it where Scryfall counts it as an extra. Without it the two sides agree: `art:animal -!"Sticker sheet"` gives 9,724 on both. It's the same card #150 found behind q28 (`id:bg`), a bug in what our search counts as an extra, so it isn't fixed here. Found by splitting the search: by year, 2025 gave 1,027 here and 1,026 there; with extras both gave 1,193, so the card was an extra on one side only; by rarity and colour, the colourless commons were 44 and 43, and Sticker sheet was the one name Scryfall's list lacked. With extras, ours is 10,959 and Scryfall's 10,961: Jihad and Pradesh Gypsies, whose every printing carries a content warning, which our search never shows (decision 49).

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
| q28 | `id:bg` | 13,177 | 13,176 | +1, our bug: #158 |

Twelve match, q18 is refused on both sides, and q28 differs by one card, a bug in our search.

**How the list writes them.** q20's `unique:prints` and q26's `include:extras` stay in the search, as the research note wrote them, with `game:paper` named beside them: Scryfall refuses a display or include word inside the brackets the command would put `game:paper` around ("Display options may not be specified inside parentheses", 0 cards). Written instead as `--unique prints` and `--extras` options on the line, they give the same counts on both sides (64 and 11).

**q18.** Both sides refuse the search: ours because its one search word was ignored (`a:` takes no pattern), Scryfall with HTTP 400, "All of your terms were ignored" (`--all-games`, and curl). The command adds `game:paper` to Scryfall's side, which leaves Scryfall a term to keep, so it counts every paper card (33,357) and warns that it ignored `a:`; the run line shows "refused" beside 33,357. With `game:paper` on both sides, ours counts 33,358: the one card more is q28's.

**q28: Secret Lair's Sticker sheet (#158).** Ours finds one colourless card more: Sticker sheet (sld 335–339, typed `Stickers`). Scryfall counts it as an extra: `!"Sticker sheet"` finds it only with `include:extras`, and `is:extra e:sld unique:prints` gives 74 printings to our 69, the five Sticker sheet printings. Our extras rule (`src/db/search/extras.ts`) hides the stickers of the memorabilia set (Enhancement Stickers, thp3) and shows Unfinity's (sunf), but nothing hides Secret Lair's. Without it both sides agree: `id:bg -!"Sticker sheet"` gives 13,176 on each, and `game:paper -!"Sticker sheet"` 33,357. Not fixed here.

**The printing that stands for each card.** The counts match, but the printing shown often differs, as decision 69 expects: q19 shows Lightning Bolt by plst CLB-187 on ours, msc 806 on Scryfall; q21 by jgp 1 and leb 162; q22 by fdc 163 and msc 806.

**Prices (q21, q22).** Both sides count one card, but by printing (`unique:prints`) they differ for `usd<1`: ours 4 (fdc 163, msc 806, fca 40, clb 401), Scryfall 5, adding Summer Magic's (sum 162), whose TCGplayer price Scryfall gives as $0.10 (TCGplayer ID 211911; its euro price is €5,017.02). MTGJSON's build `5.3.0+20261102` gives us no price for that printing (no `card_price` row), so it matches neither `usd<1` nor `usd>100` on ours. Not traced in MTGJSON's file itself. For `usd>100` both give the same four printings (lea 161, leb 162, jgp 1, slp 37; ours $349.64 to $650.00).

**Against the research note's Oct 29 counts.** Those were sent without `game:paper`. Without it today Scryfall gives q16 765, q20 71, q23 4,757, q24 4,686 and q28 13,400 (`--all-games`), so the digital-only cards our database doesn't hold (decision 31) are 11, 7 printings (me1 102, td0 A60 and B21, four prm), 117, 117 and 224. q25 is 4,640 with or without `game:paper`, as `-is:digital` leaves out the same 117 cards (the note's 4,634 was 4,751 less 117). The other changes from the note (q16 763 to 765, q23 4,751 to 4,757, q24 4,680 to 4,686, q28 13,375 to 13,400) came with five days' newer cards; not traced card by card. q24 still leaves out 71 funny cards, as on Oct 29. q15, q17, q19, q21, q22, q26 and q27 give the note's counts.

### #151 (15d): q29–q42, Nov 2, 2026

Run at 21:56 Chicago time on the same full card database and files as #148's block above. User-Agent `LocalCardboard/0.3.1`.

| # | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|
| q29 | `id<=bg` | 13,177 | 13,176 | +1, our bug: #158 |
| q30 | `is:fetchland` | 10 | 10 | 0 |
| q31 | `is:watermark` | 4,586 | 4,642 | −56, our bug: #159 |
| q32 | `has:watermark` | 4,586 | 4,642 | −56, our bug: #159 |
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

Nine match; q29 differs by #158's one card, q31 and q32 by a bug in our search (#159), and q41 and q42 by `def`, which we don't build.

**How the list writes q41.** Its `dir:desc` is a display word (`dir:` is `direction:`, research note §2, "order: and direction:"), so the list names `game:paper` in the search, as #150's block says for q20 and q26: listed as the note wrote it, Scryfall refuses it ("Display options may not be specified inside parentheses").

**q29: Secret Lair's Sticker sheet (#158).** The same card as in q28 (`id:bg`, #150's block): `id<=bg -!"Sticker sheet"` gives 13,176 on each side. `id<=bg` and `id:bg` give the same count on both sides, as the 2018 post says (this is also Beledros criterion A, #149).

**q31 and q32: watermark words show extras on Scryfall (#159).** The 56 cards more on Scryfall are all extras: Scryfall's `is:watermark -is:extra` gives our 4,586, and ours with `include:extras` gives Scryfall's 4,642. On Scryfall a watermark word shows extras for the whole search, as `t:token` does, and our extras rule (`src/db/search/extras.ts`) doesn't count it among those words. Each `wm:` value run on both sides: 16 give Scryfall more and none give us more; the most are `wm:herospath`, ours 1 (Hall of Triumph, pjou 162) to 22 (adding the 21 Hero's Path cards of thp1–thp3, memorabilia sets), `wm:set` 514 to 521 and `wm:selesnya` 109 to 115, and `wm:nerf`, `wm:"d&d"` and `wm:transformers` find nothing on ours, whose cards are in funny sets we hide (Nerf War, Sword of Dungeons & Dragons and its Dragon token, and Grimlock, HasCon 2017; Optimus Prime, 2018 Heroes of the Realm). It holds negated too: `-is:watermark t:dragon` gives 410 on ours and 449 on Scryfall (410 with `-is:extra`), and with a watermark that matches nothing: `wm:nothing or t:pest` gives 8 and 11. Other has: words don't: `has:indicator` (361) and `has:stamp` (11,541) are the same with and without `-is:extra`. #96 measured `has:watermark` with `--extras`, before extras were left out (decision 59), so it didn't show. Not fixed here.

**q36.** Both find Delney, Streetwise Lookout (mkm 378), a foil-only printing with no nonfoil price; ours reads its TCGplayer foil price, $65.81 today.

**q37–q40.** Both find nothing, and on ours each without its last term finds its card (`!"Fire // Ice"`, `!"Westvale Abbey"`, `!"Edgar Markov"`, 1 each), so the term is what matches nothing: mana value is the whole card's, rules text is read a face at a time, `~` doesn't cover Edgar Markov's short name, and `\y` is a word boundary.

**q41 and q42: `def`.** We don't build `def`, as Scryfall doesn't know it (Ronny, Oct 30). Ours ignores `def>=5` with the warning `unknown search word "def"` and gives the 36 battles. Scryfall gives 0 with no warning (HTTP 404), and so it does for any unknown word with a comparison other than `:` and `=`: `t:battle def>5`, `def<5`, `def<=5`, `def!=5`, `foo>=5` and `invasion>=5` each give 0, while `t:battle def=3` and `foo:5` give the 36 battles with "Unknown keyword". So the research note's open question (why `def>=5` matches nothing) is answered, and that note now says so (§2 and §1.4). Ours ignores an unknown word with a warning whatever its comparison, which is what we do wherever Scryfall silently answers nothing (Ronny, Nov 1; `docs/agents/search-words.md`, step 2). `dir:` is a known word on Scryfall: `t:battle dir:desc game:paper` gives the 36 with no warning, where `zzz:desc` warns.

**Against the research note's Oct 29 counts.** Those were sent without `game:paper`. Without it today Scryfall gives q29 13,400, q31 and q32 4,701, and q34 and q35 1,680 (`--all-games`), so the digital-only cards our database doesn't hold (decision 31) are 224 (q28's), 59 and 29. The other changes from the note (q29 13,375 to 13,400, q34 1,679 to 1,680) came with five days' newer cards; not traced card by card. q30, q33 and q36–q42 give the note's counts.

### #152 (15e): the first word groups, e01–e20, Nov 2, 2026

Run at 21:56 Chicago time, on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`). User-Agent `LocalCardboard/0.3.1`. One or two searches for each group, each testing the group's own rule rather than repeating q01–q42; where `docs/research/scryfall-search.md` §1 or §2 measured a search for a group on Oct 30, it is reused (e03, e05, e08, e10–e15, e18–e20; e18–e20 were added after the review and run at 22:12).

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| e01 | Names: a pattern | `name:/^.{1,4}$/` | 85 | 237 | −152, our bug: #160 |
| e02 | Colours: exactly these | `c=rg` | 368 | 368 | 0 |
| e03 | Colours: multicoloured | `c:m` | 4,513 | 4,513 | 0 |
| e04 | Mana: a Phyrexian symbol | `m:{R/P}` | 6 | 6 | 0 |
| e05 | Mana: what it produces | `produces=wu` | 51 | 51 | 0 |
| e06 | Stats: one stat against another | `pow>tou` | 3,810 | 3,919 | −109, our bug: #161 |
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

17 of the 20 match. Of the three that differ, e15 is the content-warning rule and e01 and e06 are bugs in our search, each with its own issue, not fixed here. Sticker sheet (#158) is in none of these searches: it is colourless, has no stats and is legal nowhere.

**e01, 152 cards fewer: a `name:` pattern shows extras on Scryfall (#160).** Scryfall shows every extra when a search holds a `name:` pattern, anywhere: `t:goblin name:/./`, `t:goblin or name:/^zzzzq$/` and `t:goblin -name:/^zzzzq$/` each give 576 cards, `t:goblin`'s count with extras (547 without). A plain `name:` word doesn't (`name:bird` 26, 50 with extras; `!bird` 0, 13 with extras, while `name:/^bird$/` gives 13), and nor does a pattern on `o:`, `ft:` or `t:` (`t:goblin o:/./` 538, `ft:/./` 418, `t:/./` 547, the same on both sides). Our extras rule (`src/db/search/extras.ts`) has no case for `name:`. With `include:extras`, ours gives Scryfall's 237 (120 with `-t:token`), so the cards are the same and only the extras rule differs. The 152 are 117 tokens (Bird, Cat, Ooze, Rat, …) and 35 other extras, such as the Vanguard cards Gix, Karn, Lyna, Orim and Urza (pvan), the planes Bant, Naya and Shiv (opca) and Jumpstart's front cards Cats, Holy, Law and Raid (fj22).

**e06, 109 cards fewer: Scryfall compares stats across a card's faces (#161).** Ours compares a face's power with the same face's toughness (`src/db/search/stats.ts`). Scryfall compares any face's power with any face's toughness. Akki Lavarunner // Tok-Tok, Volcano Born (1/1 and 2/2) has no face with more power than toughness, but Tok-Tok's 2 beats Akki's 1, and Scryfall finds it with `pow>tou` and with `pow<tou`; Nightmare Moon // Princess Luna (6/6 and 4/4) is found by its front's 6 beating its back's 4. All 109 are two-faced cards: by layout, `pow>tou is:transform -t:token` gives 85 here and 171 there, `is:mdfc -t:token` 10 and 23, `is:flip` 5 and 15; non-creatures (62), adventures (35) and meld cards (5) agree. On `localcardboard`, the cards matched across faces but not on one face are 87 transform, 13 modal double-faced and 10 flip cards (and 11 double-faced tokens, extras); less Grimlock, Dinobot Leader (h17), a HasCon card both sides hide, that's the 109, and Scryfall's 171 transform cards are ours under this rule, name for name. `pow<tou` (5,152 here, 5,251 there) and `pow=tou` (9,959 and 9,992) differ the same way. Seen on the way: `t:creature -pow>tou` gives 18,576 on Scryfall, every creature, as Scryfall drops a negated stat word, which we don't follow (`docs/research/scryfall-search.md` §2, "Not followed").

**e15, 7 cards fewer: content warnings (decision 49).** The seven are Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils, which our search never shows: `banned:edh -is:contentwarning` gives Scryfall's 76, and `banned:edh is:contentwarning` these seven. The research note found the same on Oct 30 (83 and 76).

**What the matches test.** e02's `=` means exactly red and green (368), where `c:rg` means at least; e03's `m` is two colours or more; e04 reads a braced Phyrexian symbol; e05's `=` means exactly white and blue; e07 reads a planeswalker's starting loyalty; e08 reads reminder text with a pattern; e10 compares collector numbers as numbers, finding 120–125 and 121★–125★; e11 takes a set type without its underscore; e12 takes one set's code for the whole Zendikar block, extras and all; e13 orders rarities, `r>rare r<mythic` being `r:special`'s 358; e14 a format; e15 the `edh` shortcut for commander; e16 a year; e17 two set codes as their release dates, Bloomburrow's (2024-08-02) up to Duskmourn's (2024-09-27). e18 and e19 give §2's Oct 30 counts (2 Pests by 2021; Blex by Strixhaven's date), and e20 finds nothing, as an `ft:` pattern reads only the front face while Voldaren Bloodcaster's doves are on its back (§2).

**Against the research note's Oct 30 counts.** Those were sent without `game:paper`. Without it today (`--all-games`), Scryfall gives e03 4,691, e11 1,307, e02 381, e06 3,998 and e17 2,255, so the digital-only cards our database doesn't hold (decision 31) are 178, 59, 13, 79 and 41; e01, e04, e07, e09 and e16 give the same count either way. e03 and e11 are the note's Oct 30 counts exactly; e05, e08, e10, e12, e13, e14 and e15 give them with `game:paper`. Ours gave 1,264 for `st:dueldeck` on Oct 30 and gives 1,248 today; not traced.

### #153 (15f): the next word groups, f01–f18, Nov 2, 2026

Run at 22:23 Chicago time, on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`). User-Agent `LocalCardboard/0.3.1`. One or two searches for each group, each testing the group's own rule rather than repeating q01–q42 or e01–e20; each is one `docs/research/scryfall-search.md` §2 measured on Oct 30 or 31.

| # | Group | Search | Ours | Scryfall | Difference |
|---|---|---|---|---|---|
| f01 | Artist: a name folded | `--unique prints a:grantwest` | 358 | 428 | −70: extras, our bug #162; and Remodel's other artist name |
| f02 | Artist: how many | `--unique prints artists>=2` | 1,090 | 1,088 | +2: variations |
| f03 | Watermark | `--unique prints wm:orzhov` | 179 | 182 | −3: extras, our bug #159; and a variation |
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

11 of the 18 match. Of the seven that differ, f01 and f03 hold a bug in our search, each with its own issue, not fixed here; the rest are variations and content warnings, by design.

**f01, 70 printings fewer: an artist word shows extras on Scryfall (#162).** Scryfall shows every extra when a search holds an `a:` word, anywhere, as it does for a watermark word (#159) and a `name:` pattern (#160): `t:goblin -a:zzzzq` and `t:goblin or a:zzzzq` each give 576, `t:goblin`'s count with extras (547 without), while ours gives 547. `artists` doesn't (`t:goblin artists>=1` 547 on both sides). Our extras rule (`src/db/search/extras.ts`) has no case for `a:`. With `include:extras` ours gives 427 printings, and Scryfall's `a:grantwest -is:extra` 143 cards to our 142: the one left is Remodel (unh 108), whose printing names its artist "Lars Grant-“Wild Wild”-West". Scryfall finds it by another name it keeps for the artist, which no printing of ours holds, a difference that stays (Ronny, Oct 30; research note §2, "Artists", as `a:"feed me"`). So the 70 are 69 extras (17 cards: Lars Grant-West's tokens, such as the Apes of tm3c, totc, ttsr and tc14) and Remodel. Seen on the way and not traced: `t:goblin a:a` gives 459 cards on Scryfall with `-is:extra` and 418 here. Scryfall's `a:a` and `a:ar` find Goblin Bully (por 131, Pete Venters), and `a:b` and `a:i` don't, so Scryfall matches it on something other than the artist name on the printing. That may be the other artist names it keeps.

**f03, 3 printings fewer: watermark words show extras on Scryfall (#159).** Scryfall's 182 hold four Orzhov-marked tokens (Bat tgk2 3, Cleric tgk2 4, Spirit tgk2 2 and trna 10); its `wm:orzhov -is:extra` gives 178. Ours holds one printing Scryfall hides, the variation Shadow Lance (gpt 14★), so 178 + 1 = 179, and with `include:extras` 183.

**f02, f04 and f05: variations.** Scryfall hides a variation unless the search asks for one (research note §2, "Kinds of set"), and our card file keeps them. `is:variation` names the same printings on both sides: f02's are Kuja, Genome Sorcerer's fin 399† and 544†; f04's Drudge Skeletons (4ed 107†, German) and Game of Chaos (5ed 232†); f05's Kuja's fin 232†, 399†, 497† and 544†. f07 has no variation (ours `frame:showcase frame:legendary is:variation unique:prints` 0), nor does f01.

**f09 and f15, content warnings (decision 49).** Our search never shows a printing with a content warning, so `is:contentwarning` finds nothing. Scryfall finds the seven cards (Cleanse, Crusade, Imprison, Invoke Prejudice, Jihad, Pradesh Gypsies and Stone-Throwing Devils), as research note §2 measured. And Scryfall's `is:reserved` shows them, as `banned:` does (e15, #152's block): `is:reserved -is:contentwarning` gives our 567, `is:reserved is:contentwarning` gives Cleanse, Imprison, Invoke Prejudice and Jihad, and `!Jihad is:reserved` finds Jihad, which `!Jihad`, `!Jihad r:rare` and `!Jihad frame:old` don't. So f08 matches: `frame:old` leaves them out on both sides.

**What the matches test.** f06: both sides ignore an unknown stamp with a warning ("Unknown security stamp “star”") and give the 8 Pests. f07: two frame words need both. f08: `old` is the 1993 and 1997 frames. f10: `is:adventure` reads a reversible card's face layouts, the three Omens among them. f11: `is:outlaw` takes an Assassin, Mercenary, Pirate, Rogue or Warlock, creature or not, or a changeling. f12: `is:bear` is power, toughness and mana value on the front face. f13: `is:phyrexian` reads a Phyrexian symbol in the mana cost or any rules text. f14: `is:masterpiece` reads the set type. f15: `is:reserved` reads the Reserved List flag. f16: `pwdeck` is `is:planeswalker_deck`'s alias. f17: `is:full` reads the full-art flag. f18: `is:galaxyfoil` reads the galaxy-foil promo type.

**Against the research note's Oct 30 and 31 counts.** Those were taken without `game:paper`, some with extras. Without `game:paper` today (`--all-games`), Scryfall gives f01 463, f02 1,123, f03 186, f04 5,133, f05 6,446, f12 1,072, f13 73 and f15 571 (f11 1,359), the note's counts exactly. So the digital-only printings our database doesn't hold (decision 31) are 35 for f01, 35 for f02 and 4 for f03, 52 cards for f12 and 52 for f11; f04, f05, f13 and f15 have none. With the note's own options, Scryfall gives `frame:old` 7,402, `is:adventure` 159, `is:full` 964 and `is:galaxyfoil` 283 with `--extras` and `game:paper`, and `is:masterpiece` 900 and `is:pwdeck` 180 with `--extras -is:digital`: the note's counts. `frame:showcase frame:legendary -is:digital` with `--extras` gives 1,443 printings to the note's 1,372, from five days' newer cards; not traced card by card.

### #155 (15h): the land nicknames, h01–h21, Nov 2, 2026

Run at 22:35 Chicago time, on the same files as #148's block (Default Cards `default-cards-20261102220652`, Oracle Tags `oracle-tags-20261102220044`, Art Tags `art-tags-20261102220117`, MTGJSON prices `5.3.0+20261102`). User-Agent `LocalCardboard/0.3.1`. One search for each of the 22 nicknames in `data/land-lists.json`, in its order; `is:fetchland` is q30 (#151's block), so it isn't listed twice. Tickets 9a–9c (#127–#129) measured each on Nov 2 and explained each list against Scryfall's (`docs/research/scryfall-search.md` §2, "Land nicknames"): which are a cycle tag's cards, which follow Scryfall's cards where no cycle tag holds them, and the aliases.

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
