import { describe, expect, it } from "vitest";
import { readSearch } from "@/lib/search/reader";
import { searchWords } from "@/lib/search/words";

// Each M8 ticket's unbuilt search words, copied by hand from the ticket (#37–#50),
// so the test checks words.ts against the tickets, not itself. `word` is a search
// word, `word:value` one of its listed values; aliases go with their owner.
const ticketWords: Record<number, string> = {
  37: "include:unstocked",
  38: "c id m mv devotion produces pow tou pt loy def",
  39: "t o fo kw ft",
  40: "s cn b g st r f banned restricted edhrec game year date oracleid",
  41: "a artists wm border frame stamp",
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

interface Entry {
  ticket?: number;
  built?: boolean;
  noData?: string;
}

// Every entry in the word list whose treatment search can reach: each word, unless
// all its values come from its list, and each listed value.
function entries(): [string, Entry][] {
  return Object.entries(searchWords).flatMap(([word, spec]) => [
    ...(!spec.values || spec.otherValues ? [[word, spec] as [string, Entry]] : []),
    ...Object.entries(spec.values ?? {}).map(
      ([value, valueSpec]) => [`${word}:${value}`, valueSpec] as [string, Entry],
    ),
  ]);
}

describe("each unbuilt search word names its ticket", () => {
  it("names a ticket from #37–#50 on every unbuilt word and value, and on no other", () => {
    for (const [entry, spec] of entries()) {
      if (spec.built || spec.noData) {
        expect(spec.ticket, entry).toBeUndefined();
      } else {
        expect(spec.ticket, entry).toBeGreaterThanOrEqual(37);
        expect(spec.ticket, entry).toBeLessThanOrEqual(50);
      }
    }
  });

  it("names the ticket that lists the word", () => {
    const expected = Object.entries(ticketWords).flatMap(([ticket, list]) =>
      list
        .trim()
        .split(/\s+/)
        .map((entry): [string, number] => [entry, Number(ticket)]),
    );
    const tagged = entries()
      .filter(([, spec]) => spec.ticket !== undefined)
      .map(([entry, spec]): [string, number] => [entry, spec.ticket!]);
    expect(Object.fromEntries(tagged)).toEqual(Object.fromEntries(expected));
  });

  it("ignores is:englishart for lack of every-language data, like the languages", () => {
    const reading = readSearch("is:englishart in:ru");
    if (!reading.ok || reading.root?.type !== "group") throw new Error("didn't read two terms");
    const [englishart, russian] = reading.root.parts.map((part) =>
      part.type === "term" ? part.treatment : undefined,
    );
    expect(englishart?.kind).toBe("no-data");
    expect(englishart).toEqual(russian);
  });

  it("still shows an unbuilt word as not built yet", () => {
    for (const text of ["c:rg", "is:paperart", "prefer:best", "is:fetchland", "name:/bolt/"]) {
      const reading = readSearch(text);
      if (!reading.ok || reading.root?.type !== "term") throw new Error(text);
      expect(reading.root.treatment, text).toEqual({ kind: "not-built", reason: "not built yet" });
    }
  });
});
