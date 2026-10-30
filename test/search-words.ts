// The research note's search words (docs/research/scryfall-search.md), written out
// by hand from its tables, so tests check words.ts against the note, not itself.

// Every search word and alias in the research note's §1, with our own words,
// as [typed, canonical word, a value it takes].
export const researchNoteWords: [string, string, string][] = [
  ["c", "c", "rg"],
  ["color", "c", "rg"],
  ["colors", "c", "2"],
  ["id", "id", "bg"],
  ["identity", "id", "bg"],
  ["m", "m", "2WW"],
  ["mana", "m", "{2/G}"],
  ["mv", "mv", "3"],
  ["manavalue", "mv", "even"],
  ["cmc", "mv", "3"],
  ["devotion", "devotion", "{u/b}{u/b}"],
  ["produces", "produces", "wu"],
  ["t", "t", "creature"],
  ["type", "t", "legend"],
  ["o", "o", "draw"],
  ["oracle", "o", "draw"],
  ["fo", "fo", "flying"],
  ["fulloracle", "fo", "flying"],
  ["kw", "kw", "flying"],
  ["keyword", "kw", "flying"],
  ["pow", "pow", "3"],
  ["power", "pow", "3"],
  ["tou", "tou", "3"],
  ["toughness", "tou", "3"],
  ["pt", "pt", "5"],
  ["powtou", "pt", "5"],
  ["loy", "loy", "4"],
  ["loyalty", "loy", "4"],
  ["r", "r", "rare"],
  ["rarity", "r", "mythic"],
  ["new", "new", "rarity"],
  ["in", "in", "rare"],
  ["s", "s", "m11"],
  ["e", "s", "m11"],
  ["set", "s", "m11"],
  ["edition", "s", "m11"],
  ["cn", "cn", "150"],
  ["number", "cn", "150"],
  ["b", "b", "wwk"],
  ["block", "b", "wwk"],
  ["g", "g", "ecc"],
  ["group", "g", "ecc"],
  ["st", "st", "core"],
  ["cube", "cube", "vintage"],
  ["f", "f", "modern"],
  ["format", "f", "edh"],
  ["banned", "banned", "modern"],
  ["restricted", "restricted", "vintage"],
  ["edhrec", "edhrec", "100"],
  ["edhrecrank", "edhrec", "100"],
  ["usd", "usd", "5"],
  ["eur", "eur", "5"],
  ["tix", "tix", "1"],
  ["cheapest", "cheapest", "usd"],
  ["a", "a", "avon"],
  ["artist", "a", "avon"],
  ["artists", "artists", "2"],
  ["ft", "ft", "fire"],
  ["flavor", "ft", "fire"],
  ["wm", "wm", "orzhov"],
  ["watermark", "wm", "orzhov"],
  ["illustrations", "illustrations", "2"],
  ["border", "border", "black"],
  ["frame", "frame", "2015"],
  ["stamp", "stamp", "oval"],
  ["game", "game", "paper"],
  ["year", "year", "2020"],
  ["date", "date", "2020-01-01"],
  ["prints", "prints", "2"],
  ["sets", "sets", "2"],
  ["paperprints", "paperprints", "2"],
  ["papersets", "papersets", "2"],
  ["lang", "lang", "ja"],
  ["language", "lang", "japanese"],
  ["art", "art", "squirrel"],
  ["atag", "art", "squirrel"],
  ["arttag", "art", "squirrel"],
  ["function", "function", "removal"],
  ["otag", "function", "removal"],
  ["oracletag", "function", "removal"],
  ["unique", "unique", "prints"],
  ["display", "display", "grid"],
  ["order", "order", "edhrec"],
  ["sort", "order", "edhrec"],
  ["direction", "direction", "desc"],
  ["prefer", "prefer", "oldest"],
  ["include", "include", "extras"],
  ["oracleid", "oracleid", "060209fa-4b7d-4e08-bf8b-8759bba5641b"],
  ["name", "name", "bolt"],
  ["is", "is", "foil"],
  ["has", "is", "watermark"],
  ["not", "is", "reprint"],
  ["shop", "shop", "board-wipe-owasso"],
  ["shopprice", "shopprice", "5"],
];

// Every is:, has: and not: word and alias in the research note's §4.
export const researchNoteIsWords = [
  // Card layout and faces
  ...["split", "flip", "transform", "tdfc", "meld", "leveler", "mdfc", "modaldfc", "dfc"],
  ...["doublesided", "adventure", "class", "prepare", "augmentation", "augment"],
  ...["reversible", "token", "artseries", "planar", "meldpart", "meldresult"],
  // Rules ideas
  ...["spell", "permanent", "historic", "party", "outlaw", "bear", "vanilla", "frenchvanilla"],
  ...["modal", "etb", "manland", "companion", "hybrid", "splitmana", "phyrexian", "phyrexia"],
  // Commander
  ...["commander", "brawler", "brawlcommander", "duelcommander", "oathbreaker", "partner"],
  ...["gamechanger", "reserved"],
  // How a printing was sold, and what it is
  ...["booster", "prerelease", "release", "buyabox", "giftbox", "gameday", "fnm"],
  ...["judge_gift", "league", "arena_league", "player_rewards", "media_insert", "instore"],
  ...["convention", "set_promo", "intro_pack", "intropack", "planeswalker_deck"],
  ...["planeswalkerdeck", "pwdeck", "starterdeck", "startercollection", "beginnerbox"],
  ...["datestamped", "stamped", "playtest", "promo", "spotlight", "story", "scryfallpreview"],
  ...["digital", "alchemy", "online", "universesbeyond", "notuniversesbeyond", "ff"],
  ...["masterpiece", "funny", "extra", "memorabilia", "conjureonly"],
  // Finish, frame and picture
  ...["foil", "nonfoil", "etched", "etch", "glossy", "full", "fullart", "hires", "highres"],
  ...["textless", "oversized", "variation", "contentwarning", "new", "old", "modern"],
  ...["future", "colorshifted", "tombstone", "showcase", "extended", "extendedart"],
  ...["inverted", "futureshifted", "timeshifted", "borderless", "default", "typical"],
  ...["normal", "traditional", "baseline", "atypical", "nondefault", "abnormal"],
  ...["nontraditional", "surgefoil", "galaxyfoil", "fracturefoil", "oddframe", "translucent"],
  ...["fbb", "fwb"],
  // History of a card's printings
  ...["reprint", "unique", "onlyprint", "firstprint", "englishart", "paperart", "spikey"],
  // Fields that are present
  ...["indicator", "ci", "watermark", "multiverseid", "multiverse", "arenaid", "mtgoid"],
  ...["tcgplayer", "cardmarket", "resource", "illustration", "artist", "flavor", "flavorname"],
  ...["localizedname", "printedtext", "related", "back", "lights", "stamp"],
  // No data in the card object
  ...["artistmisprint", "invitational", "covered", "worthy", "spellbook", "newinpauper"],
  "rebalanced",
  // Land nicknames
  ...["bikeland", "cycleland", "bicycleland", "bondland", "crowdland", "bbdland"],
  ...["battlebondland", "bounceland", "karoo", "canopyland", "canland", "checkland"],
  ...["creatureland", "dual", "fastland", "fetchland", "filterland", "gainland", "painland"],
  ...["pathway", "scryland", "surveilland", "shadowland", "snarl", "shockland", "slowland"],
  ...["storageland", "tangoland", "battleland", "tricycleland", "trikeland", "triome"],
  "triland",
];

// Each M8 ticket's unbuilt search words, copied by hand from the ticket (#37–#50,
// #55–#57, split from #38, #63–#68, split from #39, and #70–#74, split from #40), so
// the test checks words.ts against the tickets, not itself. `word` is a search word,
// `word:value` one of its listed values; aliases go with their owner.
export const ticketWords: Record<number, string> = {
  // #40, split into #70 to #74: sets, collector numbers, set types and oracle IDs
  // (#70), blocks and set groups (#71), rarity and EDHREC rank (#72), formats and
  // games (#73), and dates (#74) are built.
  // #41, built in three parts from #78: artists (#78), watermarks, borders and stamps
  // (#79), and frames (#80) are built.
  42: `prints sets paperprints papersets illustrations in
       new:rarity new:art new:artist new:flavor new:frame
       is:reprint is:unique is:firstprint is:paperart`,
  43: `include:extras
       is:split is:flip is:transform is:meld is:leveler is:mdfc is:dfc is:doublesided
       is:adventure is:class is:prepare is:augmentation is:reversible is:token is:artseries
       is:planar is:meldpart is:meldresult
       is:spell is:permanent is:historic is:party is:outlaw is:bear is:vanilla is:hybrid
       is:phyrexian is:gamechanger is:reserved
       is:booster is:prerelease is:release is:buyabox is:giftbox is:gameday is:fnm
       is:judge_gift is:league is:arena_league is:player_rewards is:media_insert is:instore
       is:convention is:set_promo is:intro_pack is:planeswalker_deck is:starterdeck
       is:startercollection is:beginnerbox is:datestamped is:stamped is:playtest
       is:promo is:spotlight is:alchemy is:universesbeyond is:notuniversesbeyond
       is:masterpiece is:memorabilia is:funny is:digital
       is:glossy is:full is:hires is:textless is:oversized is:variation
       is:new is:old is:modern is:future
       is:colorshifted is:tombstone is:showcase is:extended is:inverted is:futureshifted
       is:timeshifted is:borderless is:surgefoil is:galaxyfoil is:fracturefoil
       is:default is:atypical
       is:indicator is:watermark is:multiverseid is:arenaid is:mtgoid is:tcgplayer
       is:cardmarket is:resource is:illustration is:artist is:flavor is:flavorname
       is:localizedname is:printedtext is:related is:back is:lights is:stamp`,
  44: `is:bikeland is:bondland is:bounceland is:canopyland is:checkland is:creatureland
       is:dual is:fastland is:fetchland is:filterland is:gainland is:painland is:pathway
       is:scryland is:surveilland is:shadowland is:shockland is:slowland is:storageland
       is:tangoland is:tricycleland is:triland
       is:commander is:brawler is:duelcommander is:oathbreaker is:partner
       is:frenchvanilla is:modal is:etb is:manland is:companion
       is:scryfallpreview is:ff is:fbb is:fwb is:extra`,
  46: "art function",
  47: "is:foil is:nonfoil is:etched lang usd shop shopprice",
  48: `order:artist order:cmc order:power order:toughness order:set order:name order:usd
       order:rarity order:color order:released order:spoiled order:edhrec order:penny
       order:imageupdated order:shopprice
       direction:asc direction:desc
       prefer:best prefer:oldest prefer:newest prefer:usd-low prefer:usd-high prefer:promo
       prefer:default prefer:atypical prefer:universesbeyond prefer:notuniversesbeyond
       unique:cards unique:prints unique:art
       cheapest:usd`,
};
