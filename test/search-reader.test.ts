import { describe, expect, it } from "vitest";
import { readSearch, type Part, type SearchReading, type Term } from "@/lib/search/reader";
import { addTerm, removeTerm, setTerm, writeSearch } from "@/lib/search/writer";

function read(text: string): SearchReading {
  const reading = readSearch(text);
  if (!reading.ok) throw new Error(reading.message);
  return reading;
}

// The one term `text` reads into.
function only(text: string): Term {
  const { root } = read(text);
  if (root?.type !== "term") throw new Error(`${text} didn't read into one term`);
  return root;
}

// A reading's structure in brief: `or(name:a, and(name:b, -name:c))`.
function outline(part: Part | null): string {
  if (!part) return "";
  const sign = part.negated ? "-" : "";
  if (part.type === "term") return `${sign}${part.word}${part.comparison}${part.value}`;
  return `${sign}${part.join}(${part.parts.map(outline).join(", ")})`;
}

// Parts without the stretches of text they came from, to compare two readings.
function withoutSpans(part: Part | null): unknown {
  if (!part) return null;
  if (part.type === "term") return { ...part, span: null };
  return { join: part.join, negated: part.negated, parts: part.parts.map(withoutSpans) };
}

describe("reading search text", () => {
  it("reads a plain word as a name word", () => {
    expect(only("bolt")).toEqual({
      type: "term",
      word: "name",
      typed: "",
      comparison: ":",
      value: "bolt",
      form: "plain",
      exact: false,
      negated: false,
      span: { start: 0, end: 4 },
      treatment: { kind: "searched" },
    });
  });

  it("reads a quoted phrase as one name word, and ! before it as an exact name", () => {
    expect(only('"lightning bolt"')).toMatchObject({
      word: "name",
      value: "lightning bolt",
      form: "quoted",
      exact: false,
    });
    expect(only('!"Lightning Bolt"')).toMatchObject({
      word: "name",
      value: "Lightning Bolt",
      form: "quoted",
      exact: true,
      span: { start: 0, end: 17 },
    });
    expect(only("!fire")).toMatchObject({ value: "fire", form: "plain", exact: true });
  });

  it("reads a minus sign as negation", () => {
    expect(only("-bolt")).toMatchObject({
      value: "bolt",
      negated: true,
      span: { start: 0, end: 5 },
    });
  });

  it("reads or, and, brackets and minus signs", () => {
    expect(outline(read("bolt or shock").root)).toBe("or(name:bolt, name:shock)");
    expect(outline(read("bolt OR shock").root)).toBe("or(name:bolt, name:shock)");
    expect(outline(read("bolt and shock").root)).toBe("and(name:bolt, name:shock)");
    expect(outline(read("(bolt or shock) -fire").root)).toBe(
      "and(or(name:bolt, name:shock), -name:fire)",
    );
    expect(outline(read("-(bolt or shock)").root)).toBe("-or(name:bolt, name:shock)");
  });

  it("binds and tighter than or", () => {
    expect(outline(read("a or b c").root)).toBe("or(name:a, and(name:b, name:c))");
    expect(outline(read("a b or c").root)).toBe("or(and(name:a, name:b), name:c)");
  });

  it("keeps each term's search word, canonical and as typed, its comparison and its value", () => {
    expect(only("type:creature")).toMatchObject({
      word: "t",
      typed: "type",
      comparison: ":",
      value: "creature",
    });
    expect(only("T:creature")).toMatchObject({ word: "t", typed: "T" });
    expect(only("usd>=0.5")).toMatchObject({ word: "usd", comparison: ">=", value: "0.5" });
    expect(only("pow>tou")).toMatchObject({ word: "pow", comparison: ">", value: "tou" });
    expect(only("mv!=3")).toMatchObject({ word: "mv", comparison: "!=", value: "3" });
    expect(only("c<=bg")).toMatchObject({ word: "c", comparison: "<=", value: "bg" });
    expect(only('o:"enters tapped"')).toMatchObject({
      word: "o",
      value: "enters tapped",
      form: "quoted",
    });
    expect(only("t:/land.*creature/")).toMatchObject({
      word: "t",
      value: "land.*creature",
      form: "regex",
    });
    // A pattern runs to the next / that isn't written \/, spaces and all.
    expect(only(String.raw`o:/one\/two three/`)).toMatchObject({
      value: String.raw`one\/two three`,
      form: "regex",
    });
  });

  it("keeps the stretch of text each part came from", () => {
    const text = 'bolt  -t:creature (o:"draw a card" or ++)';
    const { root, terms } = read(text);
    expect(terms.map((term) => text.slice(term.span.start, term.span.end))).toEqual([
      "bolt",
      "-t:creature",
      'o:"draw a card"',
      "++",
    ]);
    const group = root?.type === "group" ? root.parts[2] : undefined;
    expect(group && text.slice(group.span.start, group.span.end)).toBe('(o:"draw a card" or ++)');
  });

  it("reads not:x as a negated is:x, and has:x as is:x", () => {
    expect(only("not:foil")).toMatchObject({
      word: "is",
      typed: "not",
      value: "foil",
      negated: true,
    });
    expect(only("-not:foil")).toMatchObject({ word: "is", typed: "not", negated: false });
    expect(only("has:watermark")).toMatchObject({ word: "is", typed: "has", negated: false });
  });

  it("reads ++ and @@ as unique:prints and unique:art", () => {
    expect(only("++")).toMatchObject({ word: "unique", typed: "++", value: "prints" });
    expect(only("@@")).toMatchObject({ word: "unique", typed: "@@", value: "art" });
  });

  it("skips what it can't read, says so, and reads the rest", () => {
    const reading = read(") bolt or");
    expect(outline(reading.root)).toBe("name:bolt");
    expect(reading.skipped.map((skipped) => skipped.text)).toEqual([")", "or"]);
    const dangling = read("a and or b");
    expect(outline(dangling.root)).toBe("or(name:a, name:b)");
    expect(dangling.skipped.map((skipped) => skipped.text)).toEqual(["and"]);
    expect(outline(read("(bolt or shock").root)).toBe("or(name:bolt, name:shock)");
    expect(only('"lightning bolt')).toMatchObject({ value: "lightning bolt", form: "quoted" });
  });
});

describe("writing search text", () => {
  it("writes parts as text that reads back to the same parts", () => {
    const texts = [
      "bolt",
      '!"Lightning Bolt"',
      "-bolt",
      "bolt or shock",
      "(bolt or shock) -fire",
      "a or b c",
      "a (b or c) d",
      "(a or b) or c",
      "a (b c)",
      "-(a b) or c",
      "-(-(a or b))",
      "a and b",
      "  bolt   or   shock  ",
      'o:"enters tapped" t:/land.*creature/ ft:/a\\/b/',
      "type:creature usd>=0.5 pow>tou",
      "not:foil -not:foil has:watermark",
      "++ @@ -++",
      '"lightning bolt',
      "(bolt or shock",
      "cube:vintage foo:bar",
    ];
    for (const text of texts) {
      const first = read(text).root;
      expect(withoutSpans(read(writeSearch(first)).root), text).toEqual(withoutSpans(first));
    }
  });

  it("sets order: and direction:, changing only their stretch of text", () => {
    expect(setTerm("bolt t:creature", "order", "usd")).toBe("bolt t:creature order:usd");
    expect(setTerm("bolt order:name t:creature", "order", "usd")).toBe("bolt order:usd t:creature");
    expect(setTerm("bolt sort:name", "order", "usd")).toBe("bolt sort:usd");
    expect(setTerm("bolt   order:name  ", "order", "cmc")).toBe("bolt   order:cmc  ");
    expect(setTerm("order:name bolt order:set", "order", "usd")).toBe("order:usd bolt");
    expect(setTerm("bolt order:name direction:asc", "direction", "desc")).toBe(
      "bolt order:name direction:desc",
    );
    expect(setTerm("", "order", "usd")).toBe("order:usd");
    // Whatever the text leaves open is closed first, so the new term stands alone.
    expect(setTerm('"lightning bolt', "order", "usd")).toBe('"lightning bolt" order:usd');
    expect(setTerm("(bolt or shock", "order", "usd")).toBe("(bolt or shock) order:usd");
  });

  it("adds and removes include:unstocked, changing only its stretch of text", () => {
    expect(addTerm("bolt", "include", "unstocked")).toBe("bolt include:unstocked");
    expect(addTerm("bolt include:unstocked", "include", "unstocked")).toBe(
      "bolt include:unstocked",
    );
    expect(addTerm("bolt include:extras", "include", "unstocked")).toBe(
      "bolt include:extras include:unstocked",
    );

    const remove = (text: string) => removeTerm(text, "include", "unstocked");
    expect(remove("bolt include:unstocked t:goblin")).toBe("bolt t:goblin");
    expect(remove("bolt   include:unstocked   t:goblin")).toBe("bolt   t:goblin");
    expect(remove("include:unstocked bolt")).toBe("bolt");
    expect(remove("bolt include:unstocked")).toBe("bolt");
    expect(remove("include:unstocked")).toBe("");
    expect(remove("bolt include:extras include:unstocked")).toBe("bolt include:extras");
    expect(remove("(bolt or include:unstocked) t:goblin")).toBe("(bolt) t:goblin");
    expect(remove("(include:unstocked or bolt) t:goblin")).toBe("(bolt) t:goblin");
  });
});

describe("search words", () => {
  // Every search word and alias in the research note's §1, with our own words,
  // as [typed, canonical word, a value it takes].
  const words: [string, string, string][] = [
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
    ["def", "def", "5"],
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

  it("recognises every search word and alias in the research note, and our own", () => {
    for (const [typed, word, value] of words) {
      const term = only(`${typed}:${value}`);
      expect(term.word, typed).toBe(word);
      expect(term.treatment.kind, `${typed}:${value}`).not.toBe("unknown");
    }
  });

  it("recognises every is:, has: and not: word in the research note (§4)", () => {
    const isWords = [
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
    for (const value of isWords) {
      for (const typed of ["is", "has", "not"]) {
        expect(only(`${typed}:${value}`).treatment.kind, `${typed}:${value}`).not.toBe("unknown");
      }
    }
  });

  it("ignores words we have no data for, with the reason", () => {
    const noData = [
      "cube:vintage",
      "eur<5",
      "tix>=1",
      "order:eur",
      "order:tix",
      "order:review",
      "prefer:eur-low",
      "prefer:eur-high",
      "prefer:tix-low",
      "prefer:tix-high",
      "cheapest:eur",
      "cheapest:tix",
      "display:grid",
      "in:ru",
      "in:japanese",
      "new:language",
      ...["artistmisprint", "invitational", "covered", "worthy", "spellbook", "spikey"].map(
        (word) => `is:${word}`,
      ),
      ...["translucent", "conjureonly", "oddframe", "newinpauper", "rebalanced"].map(
        (word) => `is:${word}`,
      ),
      "not:spikey",
    ];
    for (const text of noData) {
      const { treatment } = only(text);
      expect(treatment.kind, text).toBe("no-data");
      expect(treatment.kind !== "searched" && treatment.reason, text).toMatch(/\w{3}/);
    }
    const reason = (text: string) => {
      const { treatment } = only(text);
      return treatment.kind === "searched" ? "" : treatment.reason;
    };
    expect(reason("cube:vintage")).toMatch(/cube/);
    expect(reason("eur<5")).toMatch(/euro/);
    expect(reason("in:ru")).toMatch(/language/);
  });

  it("says which words aren't built yet", () => {
    for (const text of ["t:creature", "order:usd", "include:unstocked", "is:foil", "name:/bolt/"]) {
      expect(only(text).treatment, text).toEqual({ kind: "not-built", reason: "not built yet" });
    }
  });

  it("says which words it doesn't know", () => {
    for (const text of ["foo:bar", "is:foo", "order:foo"]) {
      const { treatment } = only(text);
      expect(treatment.kind, text).toBe("unknown");
      expect(treatment.kind !== "searched" && treatment.reason, text).toMatch(/foo/);
    }
  });

  it("searches names, exact names and is:contentwarning", () => {
    for (const text of ["bolt", '"lightning bolt"', "!fire", "name:bolt", "is:contentwarning"]) {
      expect(only(text).treatment, text).toEqual({ kind: "searched" });
    }
    expect(only("not:contentwarning").treatment).toEqual({ kind: "searched" });
  });
});

describe("the length limit", () => {
  it("refuses text over 1,000 characters (decision 71)", () => {
    expect(readSearch("a".repeat(1000)).ok).toBe(true);
    expect(readSearch("a".repeat(1001))).toMatchObject({ ok: false, reason: "too-long" });
    // Characters, not bytes or UTF-16 units: each of these is one character.
    expect(readSearch("û".repeat(1000)).ok).toBe(true);
    expect(readSearch("🔥".repeat(1000)).ok).toBe(true);
    expect(readSearch("🔥".repeat(1001)).ok).toBe(false);
  });
});
