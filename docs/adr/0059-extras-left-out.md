---
status: accepted
date: Oct 29, 2026
---

# Extras are left out of results by default

Results leave out extras by default, as Scryfall's do: tokens, emblems, art-series cards, planes and phenomena, schemes, vanguards, memorabilia, helper cards typed Card, sticker sheets outside the Un-sets (typed Stickers, as Secret Lair's Sticker sheet), and playtest, holiday, HasCon and Heroes of the Realm cards and The List's Unfinity cards. Un-set cards are shown. A search that names them shows them, by the words Scryfall shows them for: their type (`t:token`), a set that has them, named by its code (`s:`) or by any name (`b:`, `g:`), `is:funny`, other `is:` words such as `is:dfc` and `is:oversized`, `border:silver`, a watermark or artist word with any value (`wm:`, `a:`), a `name:` pattern, and the field words `watermark`, `flavorname`, `related`, `back`, `tcgplayer` and `cardmarket` as `has:`, `is:` or `not:` (research note §2, "Extras"). `include:extras` shows everything, and so does `unique:art`, as Scryfall's does (measured Nov 2, 2026, #139; confirmed by Ronny that day), even when a later `unique:` replaces it

**Why:**

- “As a player, I want extras (tokens, emblems, art-series cards, planes, schemes, vanguards, memorabilia, and playtest and holiday cards) left out unless my search names them (their type, their set, `is:funny`) or says `include:extras`, so that my results match Scryfall's.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “So Un-set cards show by default, while playtest, holiday and Heroes of the Realm cards don't (inferred from these counts; see "Not verified").” ([`docs/research/scryfall-search.md`, “3. Defaults”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#3-defaults))
- “Naming the type is enough to show tokens.” ([`docs/research/scryfall-search.md`, “3. Defaults”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#3-defaults))

**Changes:**

- Oct 30, 2026, widened (Ronny, [PR #62](https://github.com/healingpro/localcardboard/pull/62)): phenomena added, as Scryfall's guide and [ticket #43](https://github.com/healingpro/localcardboard/issues/43) already had them
- Oct 31, 2026, widened (Ronny, after building [#98](https://github.com/healingpro/localcardboard/issues/98)): the kinds of extra and the words that show them follow what Scryfall was measured to do, beyond the type, the set and `is:funny`; HasCon, Heroes of the Realm, The List's Unfinity cards and helper cards typed Card named among the extras
- Nov 2, 2026, widened (overnight build of [#139](https://github.com/healingpro/localcardboard/issues/139), confirmed by Ronny that day): `unique:art` shows extras, as `include:extras` does, since Scryfall's `t:pest unique:art` gives Bin Chicken and the Pest tokens among its 15 artworks; so does a `unique:art` a later `unique:` replaces, as Scryfall's `t:pest unique:art unique:prints` gives 23 printings
- Nov 2, 2026, widened ([ticket #158](https://github.com/healingpro/localcardboard/issues/158), triaged by Ronny that day): a printing typed Stickers outside the Un-sets is an extra, as one typed Card is, since Scryfall hides Secret Lair's Sticker sheet (`!"Sticker sheet"` finds it only with `include:extras`) and shows Unfinity's sticker sheets (`t:stickers` 48 cards)
- Nov 3, 2026, widened (overnight build of [ticket #167](https://github.com/healingpro/localcardboard/issues/167)): `b:` and `g:` show a set's extras when they name it by any name, its whole name or one of Scryfall's set nicknames, not by its code alone, since Scryfall's `b:"secret lair drop"` and `b:secretlair` give `b:sld`'s 1,827 cards and `g:"secret lair drop"` `g:sld`'s 1,941, while `s:` still shows them by code alone (`s:"secret lair drop"` and `s:secretlair` 1,793, `s:sld` 1,827)
- Nov 3, 2026, widened ([ticket #169](https://github.com/healingpro/localcardboard/issues/169), fixing #159, #160, #162 and #163, triaged by Ronny on Nov 2): watermark and artist words with any value, negated too, a `name:` pattern, and `has:` / `is:` / `not:` `watermark`, `flavorname`, `related`, `back`, `tcgplayer` and `cardmarket` show extras, as Scryfall's do (`wm:herospath` 22 cards, 1 with `-is:extra`; `t:goblin -a:zzzzq` and `t:goblin -name:/^zzzzq$/` 576 to `t:goblin`'s 547); `artists`, a plain or exact name, another word's pattern and the other field words (`has:flavor`, `has:artist`, `has:stamp`, …) don't
