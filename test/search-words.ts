// The research note's search words (docs/research/scryfall-search.md), written out
// by hand from its tables, so tests check words.ts against the note, not itself.

// Every search word and alias in the research note's §1, with our own words,
// as [typed, canonical word, a value it takes].
export const researchNoteWords: [string, string, string][] = [
  ["c", "c", "rg"],
  ["color", "c", "rg"],
  ["colors", "c", "2"],
  ["colour", "c", "rg"],
  ["colours", "c", "2"],
  ["id", "id", "bg"],
  ["identity", "id", "bg"],
  ["ci", "id", "bg"],
  ["commander", "id", "bg"],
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
  ["collector", "cn", "150"],
  ["collectornumber", "cn", "150"],
  ["b", "b", "wwk"],
  ["block", "b", "wwk"],
  ["g", "g", "ecc"],
  ["group", "g", "ecc"],
  ["st", "st", "core"],
  ["cube", "cube", "vintage"],
  ["f", "f", "modern"],
  ["format", "f", "edh"],
  ["legal", "f", "modern"],
  ["banned", "banned", "modern"],
  ["restricted", "restricted", "vintage"],
  ["edhrec", "edhrec", "100"],
  ["edhrecrank", "edhrec", "100"],
  ["usd", "usd", "5"],
  ["usdfoil", "usdfoil", "5"],
  ["foilusd", "usdfoil", "5"],
  ["eur", "eur", "5"],
  ["tix", "tix", "1"],
  ["cheapest", "cheapest", "usd"],
  ["a", "a", "avon"],
  ["artist", "a", "avon"],
  ["artists", "artists", "2"],
  ["ft", "ft", "fire"],
  ["flavor", "ft", "fire"],
  ["flavour", "ft", "fire"],
  ["flavortext", "ft", "fire"],
  ["flavourtext", "ft", "fire"],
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
  ["layout", "layout", "token"],
  ["lore", "lore", "pest"],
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
  ...["judgegift", "arenaleague", "playerrewards", "mediainsert", "setpromo"],
  ...["convention", "set_promo", "intro_pack", "intropack", "planeswalker_deck"],
  ...["planeswalkerdeck", "pwdeck", "starterdeck", "startercollection", "beginnerbox"],
  ...["datestamped", "stamped", "playtest", "promo", "spotlight", "story", "scryfallpreview"],
  ...["digital", "alchemy", "universesbeyond", "ub", "notuniversesbeyond", "notub", "ff"],
  ...["masterpiece", "funny", "extra", "memorabilia", "conjureonly"],
  // Every other promo type (#559)
  ...["boosterfun", "boxtopper", "brawldeck", "bringafriend", "bundle"],
  ...["chocobotrackfoil", "commanderparty", "commanderpromo", "concept", "confettifoil"],
  ...["cosmicfoil", "dazzlefoil", "dossier", "doubleexposure", "doublerainbow"],
  ...["draculaseries", "draftweekend", "dragonscalefoil", "duels", "embossed", "event"],
  ...["facetfoil", "ffi", "ffii", "ffiii", "ffiv", "ffix", "ffv", "ffvi", "ffvii"],
  ...["ffviii", "ffx", "ffxi", "ffxii", "ffxiii", "ffxiv", "ffxv", "ffxvi"],
  ...["firstplacefoil", "gilded", "gleaminggold", "godzillaseries", "halofoil"],
  ...["headliner", "imagine", "invisibleink", "japanshowcase", "jpwalker", "magnified"],
  ...["manafoil", "metal", "moonlitland", "neonink", "oilslick", "openhouse", "plastic"],
  ...["playpromo", "portrait", "poster", "premiereshop", "promopack", "rainbowfoil"],
  ...["raisedfoil", "ravnicacity", "resale", "ripplefoil", "schinesealtart", "scroll"],
  ...["serialized", "setextension", "silverfoil", "silverscroll", "singularityfoil"],
  ...["sldbonus", "sourcematerial", "standardshowdown", "stepandcompleat"],
  ...["storechampionship", "textured", "themepack", "thick", "tourney", "upsidedown"],
  ...["upsidedownback", "vault", "wizardsplaynetwork"],
  // Finish, frame and picture
  ...["foil", "nonfoil", "etched", "etch", "glossy", "full", "fullart", "hires", "highres"],
  ...["textless", "oversized", "variation", "contentwarning", "new", "old", "modern"],
  ...["future", "colorshifted", "tombstone", "showcase", "extended", "extendedart"],
  ...["futureshifted", "timeshifted", "borderless", "default", "typical"],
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
  // #42, built in four parts from #123: print counts (#123) are built.
  // Reprint, unique, first print and paper art (#125) are built.
  // in: (#124) and new printings (#126) are built.
  // #44, split into #127 to #132: the first land nicknames (#127), eight more (#128)
  // and the commander roles (#130) are built, and the last nine land nicknames (#129)
  // and the card shapes (#131) are built too, and the printing nicknames (#132).
  // #46, split into #117 to #122: function tags (#117) and art tags (#118) by slug are
  // built.
  // #47, split into #107 to #110: the finishes (#107), languages (#108), prices (#109)
  // and shops (#110) are built.
  // #48, split into #133 to #147: prefer:best, oldest and newest (#136) are built, and
  // prefer:promo, default, atypical, universesbeyond and notuniversesbeyond (#137).
  // unique:cards and unique:prints (#138) are built, and unique:art (#139).
  // order:name, cmc and released, and direction:asc and desc (#140) are built.
  // order:power, toughness and edhrec (#141) are built, and rarity, set and artist (#142).
  // order:color (#143) is built.
  // order:penny and spoiled (#146) are built.
  // order:imageupdated stays unknown, as on Scryfall (#147).
  // prefer:usd-low and usd-high, and cheapest:usd (#144) are built.
  // order:usd and order:shopprice (#145) are built.
};
