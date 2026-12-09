import { beforeEach, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import {
  cardNames,
  database,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  printings,
  searchData,
} from "./search-data";
import { editedLine, loadPrintings, searchLine, searchLines, statsLines } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";

// order: and direction: (#140; research note §2, "order: and direction:"): order:name,
// order:cmc and order:released, in Scryfall's direction for each unless direction: says
// otherwise, ties in name order. The fixture instants (t:instant), with their mana value
// and the release date of the printing each is shown by:
//   A Good Day to Die        1  2026-11-13 (trk, an unreleased preview)
//   Abrupt Decay             2  2024-04-19
//   Emeritus of Conflict //  2  2026-04-24 (sos 113)
//   Ethereal Haze            1  2004-10-01
//   Fire // Ice              4  2023-01-13
//   Lightning Bolt           1  2010-07-16 (m11; lea 161 is 1993-08-05)
//   Shock                    1  2020-07-03

searchData({ printings: searchLines, control: "Shock" });

const EMERITUS = "Emeritus of Conflict // Lightning Bolt";

const BY_NAME = [
  "Abrupt Decay",
  "A Good Day to Die",
  EMERITUS,
  "Ethereal Haze",
  "Fire // Ice",
  "Lightning Bolt",
  "Shock",
];

const BY_MANA_VALUE = [
  "A Good Day to Die",
  "Ethereal Haze",
  "Lightning Bolt",
  "Shock",
  "Abrupt Decay",
  EMERITUS,
  "Fire // Ice",
];

const NEWEST_FIRST = [
  "A Good Day to Die",
  EMERITUS,
  "Abrupt Decay",
  "Fire // Ice",
  "Shock",
  "Lightning Bolt",
  "Ethereal Haze",
];

describe("order:cmc", () => {
  it("sorts by mana value, lowest first, ties in name order", async () => {
    expect(await names("t:instant order:cmc")).toEqual(BY_MANA_VALUE);
  });

  it("takes mv and manavalue for cmc, as Scryfall does", async () => {
    for (const text of ["order:mv", "order:MV", "order:manavalue"]) {
      expect(await names(`t:instant ${text}`), text).toEqual(BY_MANA_VALUE);
    }
  });
});

describe("order:released", () => {
  it("sorts by the shown printing's release date, newest first", async () => {
    expect(await names("t:instant order:released")).toEqual(NEWEST_FIRST);
    expect(await names("t:instant order:released direction:desc")).toEqual(NEWEST_FIRST);
    expect(await names("t:instant order:released direction:asc")).toEqual(
      [...NEWEST_FIRST].reverse(),
    );
  });

  it("goes by the printing prefer: shows", async () => {
    expect(await printings("t:instant order:released direction:asc prefer:oldest")).toEqual([
      "Lightning Bolt lea 161",
      "Ethereal Haze chk 9",
      "Shock m21 159",
      "Fire // Ice dmr 215",
      "Abrupt Decay otp 34",
      `${EMERITUS} sos 113`,
      "A Good Day to Die trk 111",
    ]);
  });

  it("with unique:prints, sorts each printing by its own date", async () => {
    expect(
      await printings('(!Shock or !"Lightning Bolt") unique:prints order:released direction:asc'),
    ).toEqual([
      "Lightning Bolt lea 161",
      "Lightning Bolt m11 149",
      "Shock m21 159",
      `${EMERITUS} sos 113`,
    ]);
  });

  it("sorts printings released the same day by set code, then collector number as a number, in the direction", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 1, {
        set: "sos",
        collector_number: "20",
        released_at: "2026-04-24",
      }),
      editedLine(searchLine("Abrupt Decay"), 2, { set: "zzz", released_at: "2026-04-24" }),
    ]);
    const sameDay = `(!Shock or !"Emeritus of Conflict" or !"Abrupt Decay") order:released`;
    expect(await printings(`${sameDay} direction:asc`)).toEqual([
      "Shock sos 20",
      `${EMERITUS} sos 113`,
      "Abrupt Decay zzz s2",
    ]);
    expect(await printings(sameDay)).toEqual([
      "Abrupt Decay zzz s2",
      `${EMERITUS} sos 113`,
      "Shock sos 20",
    ]);
  });

  it("reads every digit of a same-day collector number as one number", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 5, plst("J22-493")),
      editedLine(searchLine("Abrupt Decay"), 6, plst("TDC-217")),
      editedLine(searchLine("Ethereal Haze"), 7, plst("ECL-161")),
    ]);
    const sameDay = `(!Shock or !"Abrupt Decay" or !"Ethereal Haze") order:released prefer:newest`;
    expect(await printings(sameDay)).toEqual([
      "Shock plst J22-493",
      "Abrupt Decay plst TDC-217",
      "Ethereal Haze plst ECL-161",
    ]);
    expect(await names(`${sameDay} direction:asc`)).toEqual([
      "Ethereal Haze",
      "Abrupt Decay",
      "Shock",
    ]);
  });
});

function plst(number: string): Record<string, unknown> {
  return { set: "plst", collector_number: number, released_at: "2026-10-19" };
}

// One card's printings released the same day, in one set (#164): by the collector
// number as a number, then the symbols Scryfall puts before letters (por 118† before
// 118s), whatever the database's collation.
describe("one card's same-day printings", () => {
  it("come in collector number order with unique:prints", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 8, slz("184")),
      editedLine(searchLine("Shock"), 9, slz("305")),
      editedLine(searchLine("Shock"), 10, slz("63")),
    ]);
    expect(await printings("!Shock unique:prints")).toEqual([
      "Shock slz 63",
      "Shock slz 184",
      "Shock slz 305",
      "Shock m21 159",
    ]);
  });

  it("put a number's symbols before its letters, in every order", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 11, slz("118s")),
      editedLine(searchLine("Shock"), 12, slz("118†s")),
      editedLine(searchLine("Shock"), 13, slz("118†")),
      editedLine(searchLine("Shock"), 14, slz("118")),
    ]);
    const inOrder = ["Shock slz 118", "Shock slz 118†", "Shock slz 118†s", "Shock slz 118s"];
    expect(await printings("!Shock unique:prints")).toEqual([...inOrder, "Shock m21 159"]);
    expect(await printings("!Shock unique:prints order:set")).toEqual([
      "Shock m21 159",
      ...inOrder,
    ]);
    expect(await printings("!Shock unique:prints order:released")).toEqual([
      ...[...inOrder].reverse(),
      "Shock m21 159",
    ]);
  });
});

function slz(number: string): Record<string, unknown> {
  return { set: "slz", collector_number: number, released_at: "2026-09-02" };
}

// order:rarity, order:set and order:artist (#142; research note §2, "order:rarity,
// order:set and order:artist"). The fixture instants' shown printings: A Good Day to Die
// trk 111 common (Monztre), Abrupt Decay otp 34 rare (Sean Murray), Emeritus of Conflict
// sos 113 mythic (Alix Branwyn), Ethereal Haze chk 9 common (Chris Appelhans), Fire // Ice
// dmr 215 uncommon (David Martin & Franz Vohwinkel), Lightning Bolt m11 149 common
// (Christopher Moeller; lea 161 by Christopher Rush), Shock m21 159 common (Jon Foster).
describe("order:rarity", () => {
  const BY_RARITY = [
    EMERITUS,
    "Abrupt Decay",
    "Fire // Ice",
    "A Good Day to Die",
    "Ethereal Haze",
    "Lightning Bolt",
    "Shock",
  ];

  it("sorts by rarity, highest first, ties in name order in either direction", async () => {
    expect(await names("t:instant order:rarity")).toEqual(BY_RARITY);
    expect(await names("t:instant order:rarity direction:asc")).toEqual([
      "A Good Day to Die",
      "Ethereal Haze",
      "Lightning Bolt",
      "Shock",
      "Fire // Ice",
      "Abrupt Decay",
      EMERITUS,
    ]);
  });

  it("puts special between rare and mythic, and bonus above mythic", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 3, { set: "zzz", rarity: "special" }),
      editedLine(searchLine("Abrupt Decay"), 4, { set: "zzy", rarity: "bonus" }),
    ]);
    expect(
      await printings(
        `(!Shock or !"Abrupt Decay" or !"Emeritus of Conflict") unique:prints order:rarity`,
      ),
    ).toEqual([
      "Abrupt Decay zzy s4",
      `${EMERITUS} sos 113`,
      "Shock zzz s3",
      "Abrupt Decay otp 34",
      "Shock m21 159",
    ]);
  });
});

describe("order:set", () => {
  const BY_SET = [
    "Ethereal Haze", // chk
    "Fire // Ice", // dmr
    "Lightning Bolt", // m11
    "Shock", // m21
    "Abrupt Decay", // otp
    EMERITUS, // sos
    "A Good Day to Die", // trk
  ];

  it("sorts by the shown printing's set code, A to Z", async () => {
    expect(await names("t:instant order:set")).toEqual(BY_SET);
    expect(await names("t:instant order:set direction:asc")).toEqual(BY_SET);
    expect(await names("t:instant order:set direction:desc")).toEqual([...BY_SET].reverse());
  });

  it("sorts a set's printings by the digits of their collector number, in the direction", async () => {
    const numbers = ["PF19-1", "9★", "CLB-187", "E01-54", "9"];
    await loadPrintings(
      database,
      numbers.map((number, n) =>
        editedLine(searchLine("Shock"), 10 + n, { set: "zzz", collector_number: number }),
      ),
    );
    const inOrder = ["9", "9★", "E01-54", "CLB-187", "PF19-1"].map((n) => `Shock zzz ${n}`);
    expect(await printings("!Shock s:zzz unique:prints order:set")).toEqual(inOrder);
    expect(await printings("!Shock s:zzz unique:prints order:set direction:desc")).toEqual(
      [...inOrder].reverse(),
    );
  });
});

describe("order:artist", () => {
  const BY_ARTIST = [
    EMERITUS, // Alix Branwyn
    "Ethereal Haze", // Chris Appelhans
    "Lightning Bolt", // Christopher Moeller
    "Fire // Ice", // David Martin & Franz Vohwinkel
    "Shock", // Jon Foster
    "A Good Day to Die", // Monztre
    "Abrupt Decay", // Sean Murray
  ];

  it("sorts by the shown printing's artist, A to Z", async () => {
    expect(await names("t:instant order:artist")).toEqual(BY_ARTIST);
    expect(await names("t:instant order:artist direction:desc")).toEqual([...BY_ARTIST].reverse());
  });

  it("ignores capitals, accents, spaces and punctuation, reads every face's artist, and puts no artist first", async () => {
    const artists = ["Al Davidson", "Alan Pollack", "Ângelo Bortolini", "jD", "David Martin", ""];
    await loadPrintings(
      database,
      artists.map((artist, n) =>
        editedLine(searchLine("Shock"), 20 + n, { set: "zzz", artist, collector_number: `${n}` }),
      ),
    );
    const byArtist = [
      "Shock zzz 5", // no artist
      "Shock zzz 1", // Alan Pollack
      "Shock zzz 0", // Al Davidson
      "Shock zzz 2", // Ângelo Bortolini
      "Shock zzz 4", // David Martin
      "Fire // Ice dmr 215", // David Martin & Franz Vohwinkel
      "Shock zzz 3", // jD
      "Shock m21 159", // Jon Foster
    ];
    const text = "(!Shock or !Fire) unique:prints order:artist";
    expect(await printings(text)).toEqual(byArtist);
    expect(await printings(`${text} direction:desc`)).toEqual([...byArtist].reverse());
  });
});

describe("direction:", () => {
  it("reverses the name order, with order:name or alone", async () => {
    const reversed = [...BY_NAME].reverse();
    expect(await names("t:instant order:name")).toEqual(BY_NAME);
    expect(await names("t:instant order:name direction:asc")).toEqual(BY_NAME);
    expect(await names("t:instant order:name direction:desc")).toEqual(reversed);
    expect(await names("t:instant direction:desc")).toEqual(reversed);
    expect(await names("t:instant direction:asc")).toEqual(BY_NAME);
    expect(await names("t:instant dir:desc")).toEqual(reversed);
  });

  it("reverses the mana value order, leaving ties in name order", async () => {
    expect(await names("t:instant order:cmc direction:desc")).toEqual([
      "Fire // Ice",
      "Abrupt Decay",
      EMERITUS,
      "A Good Day to Die",
      "Ethereal Haze",
      "Lightning Bolt",
      "Shock",
    ]);
    expect(await names("t:instant order:cmc direction:asc")).toEqual(BY_MANA_VALUE);
  });
});

describe("order: and direction: as search words", () => {
  it("count the last of each, and ignore the ones before it with a warning", async () => {
    const result = await find("t:instant sort:name order:cmc");
    expect(cardNames(result)).toEqual(BY_MANA_VALUE);
    expect(result.warnings).toEqual([
      {
        text: "sort:name",
        kind: "replaced",
        reason: "a later order: replaces it",
        span: { start: 10, end: 19 },
      },
    ]);
    const directions = await find("t:instant direction:asc direction:desc");
    expect(cardNames(directions)).toEqual([...BY_NAME].reverse());
    expect(directions.warnings).toEqual([
      {
        text: "direction:asc",
        kind: "replaced",
        reason: "a later direction: replaces it",
        span: { start: 10, end: 23 },
      },
    ]);
  });

  it("ignore a value they don't know, and take only a colon", async () => {
    await expectIgnored("order:foo", 'unknown value "foo" for order:');
    await expectIgnored("direction:foo", 'unknown value "foo" for direction:');
    await expectIgnored("order=cmc", 'order: takes only ":"');
    await expectNameSearch("order>cmc", "ordercmc");
    await expectIgnored("direction=desc", 'direction: takes only ":"');
  });

  it("sort every result before the page is cut, so page 2 continues page 1", async () => {
    const page = async (n: number) => {
      const result = await search(database.db, {
        text: "t:instant order:cmc direction:desc include:unstocked",
        page: n,
        pageSize: 3,
      });
      if (!result.ok) throw new Error(`refused (${result.message})`);
      return result.cards.map((card) => card.name);
    };
    expect([...(await page(1)), ...(await page(2)), ...(await page(3))]).toEqual([
      "Fire // Ice",
      "Abrupt Decay",
      EMERITUS,
      "A Good Day to Die",
      "Ethereal Haze",
      "Lightning Bolt",
      "Shock",
    ]);
  });
});

// order:power, order:toughness and order:edhrec (#141; research note §2, "order:power,
// order:toughness and order:edhrec"), over the fixture creatures and statsLines' Tarmogoyf
// (* / 1+*) and Little Girl (.5 / .5, no EDHREC rank), with Lightning Bolt and Shock for
// cards with no power or toughness.
describe("order:power, order:toughness and order:edhrec", () => {
  beforeEach(async () => {
    await loadPrintings(database, statsLines);
  });

  const STATS = '(t:creature or !Shock or !"Lightning Bolt")';
  const WESTVALE = "Westvale Abbey // Ormendahl, Profane Prince";
  const INVASION = "Invasion of Zendikar // Awakened Skyclave";
  const NONE = [INVASION, "Lightning Bolt", "Shock", WESTVALE];

  it("order:power sorts by power, lowest first, a card with none below every power", async () => {
    const byPower = [
      ...NONE,
      "Tarmogoyf",
      "Little Girl",
      "Agents of HYDRA",
      "Ulvenwald Captive // Ulvenwald Abomination",
      "Agent Venom",
      EMERITUS,
      "Glint-Eye Nephilim",
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Sprouting Thrinax",
      "Lim-Dûl the Necromancer",
      "Boltwing Marauder",
    ];
    expect(await names(`${STATS} order:power`)).toEqual(byPower);
    expect(await names(`${STATS} order:power direction:desc`)).toEqual([
      "Boltwing Marauder",
      "Lim-Dûl the Necromancer",
      "Sprouting Thrinax",
      "Agent Venom",
      EMERITUS,
      "Glint-Eye Nephilim",
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Agents of HYDRA",
      "Ulvenwald Captive // Ulvenwald Abomination",
      "Little Girl",
      "Tarmogoyf",
      ...NONE,
    ]);
  });

  it("order:toughness sorts by toughness, lowest first, a card with none below every toughness", async () => {
    const byToughness = [
      ...NONE,
      "Little Girl",
      "Agents of HYDRA",
      "Tarmogoyf",
      EMERITUS,
      "Glint-Eye Nephilim",
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Ulvenwald Captive // Ulvenwald Abomination",
      "Agent Venom",
      "Sprouting Thrinax",
      "Boltwing Marauder",
      "Lim-Dûl the Necromancer",
    ];
    expect(await names(`${STATS} order:toughness`)).toEqual(byToughness);
    expect(await names(`${STATS} order:toughness direction:desc`)).toEqual([
      "Boltwing Marauder",
      "Lim-Dûl the Necromancer",
      "Agent Venom",
      "Sprouting Thrinax",
      EMERITUS,
      "Glint-Eye Nephilim",
      "Nissa, Vastwood Seer // Nissa, Sage Animist",
      "Ulvenwald Captive // Ulvenwald Abomination",
      "Agents of HYDRA",
      "Tarmogoyf",
      "Little Girl",
      ...NONE,
    ]);
  });

  it("order:edhrec sorts by EDHREC rank, lowest first, a card with none above every rank", async () => {
    const byRank = [
      "Lightning Bolt",
      "Abrupt Decay",
      "Shock",
      EMERITUS,
      "Ethereal Haze",
      "Fire // Ice",
      "A Good Day to Die",
      "Little Girl",
    ];
    expect(await names('(t:instant or !"Little Girl") order:edhrec')).toEqual(byRank);
    expect(await names('(t:instant or !"Little Girl") order:edhrec direction:desc')).toEqual([
      "Little Girl",
      ...byRank.slice(0, -1).reverse(),
    ]);
  });

  it("take pow and tou for power and toughness, as Scryfall does", async () => {
    for (const word of ["power", "toughness"]) {
      const full = await names(`${STATS} order:${word}`);
      expect(await names(`${STATS} order:${word.slice(0, 3).toUpperCase()}`), word).toEqual(full);
    }
    await expectIgnored("order:edhrecrank", 'unknown value "edhrecrank" for order:');
  });
});

// order:penny and order:spoiled (#146; research note §2, "order:penny and
// order:spoiled"). The fixture instants' Penny Dreadful ranks: Abrupt Decay 120, Fire //
// Ice 401, Shock 1249, Ethereal Haze 4338; A Good Day to Die, Emeritus of Conflict and
// Lightning Bolt have none. None of them has a preview date.
describe("order:penny", () => {
  const RANKED = ["Abrupt Decay", "Fire // Ice", "Shock", "Ethereal Haze"];
  const UNRANKED = ["A Good Day to Die", EMERITUS, "Lightning Bolt"];

  it("sorts by Penny Dreadful rank, lowest first, a card with none above every rank", async () => {
    expect(await names("t:instant order:penny")).toEqual([...RANKED, ...UNRANKED]);
    expect(await names("t:instant order:penny direction:asc")).toEqual([...RANKED, ...UNRANKED]);
    expect(await names("t:instant order:penny direction:desc")).toEqual([
      ...UNRANKED,
      ...[...RANKED].reverse(),
    ]);
  });

  it("takes pd for penny, as Scryfall does", async () => {
    // Scryfall: order:pd and order:PENNY as order:penny; order:pennyrank is unknown (Nov
    // 2, 2026).
    expect(await names("t:instant order:pd")).toEqual([...RANKED, ...UNRANKED]);
    expect(await names("t:instant order:PENNY")).toEqual([...RANKED, ...UNRANKED]);
    await expectIgnored("order:pennyrank", 'unknown value "pennyrank" for order:');
  });
});

describe("order:spoiled", () => {
  it("sorts a printing with no preview date by its release date, newest first", async () => {
    expect(await names("t:instant order:spoiled")).toEqual(NEWEST_FIRST);
    expect(await names("t:instant order:spoiled direction:asc")).toEqual(
      [...NEWEST_FIRST].reverse(),
    );
  });

  it("sorts a previewed printing by its preview date", async () => {
    const preview = {
      source: "Wizards",
      source_uri: "https://x.test/",
      previewed_at: "2019-05-01",
    };
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 30, { set: "zzz", released_at: "2026-01-01", preview }),
      editedLine(searchLine("Shock"), 31, { set: "zzy", released_at: "2019-01-01" }),
    ]);
    const bySpoiled = ["Shock m21 159", "Shock zzz s30", "Shock zzy s31"];
    expect(await printings("!Shock unique:prints order:spoiled")).toEqual(bySpoiled);
    expect(await printings("!Shock unique:prints order:spoiled direction:asc")).toEqual(
      [...bySpoiled].reverse(),
    );
  });
});

// order:imageupdated (#147; research note §2, "order:imageupdated"). Scryfall's syntax
// guide lists it, and its API's order=imageupdated sorts by each printing's
// image_updated_at, but its search text doesn't know the word: "Unknown order choice"
// (Nov 2, 2026). Our search reads only the search text (decision 73), so it stays
// unknown here too.
describe("order:imageupdated", () => {
  it("is ignored with a warning, as Scryfall's search ignores it", async () => {
    await expectIgnored("order:imageupdated", 'unknown value "imageupdated" for order:');
  });
});

// order:color (#143; research note §2, "order:color"). The fixture cards in Scryfall's
// colour order: cards that aren't lands by their colours, white, blue, black, red,
// green, then two colours (Boltwing Marauder BR, Fire // Ice UR, Abrupt Decay BG), three
// (Sprouting Thrinax BRG) and four (Glint-Eye Nephilim UBRG); then colourless cards
// that aren't lands by their colour identity (Azorius Signet WU, Aether Vial); then the
// lands by their colour identity (Westvale Abbey B, Adarkar Wastes WU, Wasteland).
describe("order:color", () => {
  const BY_PLACE = [
    ["Ethereal Haze"], // W
    [
      "Agents of HYDRA",
      "Agent Venom",
      "A Good Day to Die",
      "Lim-Dûl's Hex",
      "Lim-Dûl the Necromancer",
    ], // B
    [EMERITUS, "Firebolt", "Lightning Bolt", "Shock"], // R
    // G by the front face: Ulvenwald Captive's back is colourless.
    ["Invasion of Zendikar // Awakened Skyclave", "Ulvenwald Captive // Ulvenwald Abomination"],
    ["Boltwing Marauder"], // BR
    ["Fire // Ice"], // UR
    ["Abrupt Decay"], // BG
    ["Sprouting Thrinax"], // BRG
    ["Glint-Eye Nephilim"], // UBRG
    ["Azorius Signet"], // colourless, colour identity WU
    ["Aether Vial"], // colourless
    ["Westvale Abbey // Ormendahl, Profane Prince"], // a land, colour identity B
    ["Adarkar Wastes"], // a land, colour identity WU
    ["Wasteland"], // a land, colourless
  ];
  const EVERY_CARD = "(t:instant or -t:instant)";

  it("sorts cards by colour, then colourless cards and lands by colour identity, ties in name order", async () => {
    expect(await names(`${EVERY_CARD} order:color`)).toEqual(BY_PLACE.flat());
    expect(await names(`${EVERY_CARD} order:color direction:asc`)).toEqual(BY_PLACE.flat());
  });

  it("reverses with direction:desc, ties still in name order", async () => {
    expect(await names(`${EVERY_CARD} order:color direction:desc`)).toEqual(
      [...BY_PLACE].reverse().flat(),
    );
  });

  it("puts a coloured land among the lands, and a coloured card by its colours, whatever its colour identity", async () => {
    await loadPrintings(database, [
      editedLine(searchLine("Shock"), 40, {
        name: "Red Land",
        oracle_id: syntheticId(240),
        set: "zzz",
        type_line: "Land Creature — Mountain Goblin",
      }),
      editedLine(searchLine("Firebolt"), 41, {
        name: "Wide Firebolt",
        oracle_id: syntheticId(241),
        set: "zzy",
        color_identity: ["B", "R"],
      }),
    ]);
    const text = `(!Shock or !"Red Land" or !"Wide Firebolt" or !Wasteland or !"Aether Vial" or !"Boltwing Marauder") order:color`;
    expect(await names(text)).toEqual([
      "Shock",
      "Wide Firebolt",
      "Boltwing Marauder",
      "Aether Vial",
      "Red Land",
      "Wasteland",
    ]);
  });

  it("is written color, in any capitals, as on Scryfall", async () => {
    expect(await names(`${EVERY_CARD} order:COLOR`)).toEqual(BY_PLACE.flat());
    await expectIgnored("order:colour", 'unknown value "colour" for order:');
    await expectIgnored("order:colors", 'unknown value "colors" for order:');
    await expectIgnored("order:ci", 'unknown value "ci" for order:');
  });
});
