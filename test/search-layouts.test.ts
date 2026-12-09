import { describe, expect, it } from "vitest";
import {
  database,
  expectIgnored,
  expectNameSearch,
  find,
  namesWithExtras as names,
  searchData,
  withExtras,
} from "./search-data";
import {
  criteriaLines,
  layoutLines,
  loadPrintings,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "./search-fixtures";

// The layout words (#85), as Scryfall matches them (research note §2, "Layouts"). Each
// expected list is worked out by hand from the fixture printings' Scryfall data
// (criteriaLines and layoutLines).

searchData({ printings: [...criteriaLines, ...layoutLines], control: "Gaea's Cradle" });
// Each search here shows the extras too (#98): the expected lists count tokens and the like.

const BLOOMVINE = "Bloomvine Regent // Claim Territory";
// Its reversible printing (tdm 381) shows its own name.
const REVERSIBLE_BLOOMVINE = `${BLOOMVINE} // Bloomvine Regent`;
const MECHTITAN = "Mechtitan // Mechtitan";
const MONSTER = "Monster // Virtuous";

describe("the layout words", () => {
  it("match the printings of each layout", async () => {
    const expected: [string, string[]][] = [
      ["is:split", ["Cut // Ribbons", "Fire // Ice"]],
      ["is:flip", ["Akki Lavarunner // Tok-Tok, Volcano Born", MONSTER]],
      ["is:transform", ["Delver of Secrets // Insectile Aberration"]],
      ["is:meld", ["Brisela, Voice of Nightmares", "Bruna, the Fading Light"]],
      ["is:leveler", ["Student of Warfare"]],
      ["is:adventure", [BLOOMVINE, "Bonecrusher Giant // Stomp"]],
      ["is:class", ["Wizard Class"]],
      ["is:prepare", ["Variable Chaser // Arc of Fortune"]],
      ["is:augmentation", ["Gnome-Made Engine", "Half-Kitten, Half-"]],
      // The reversible printing shows its own name.
      ["is:reversible", [REVERSIBLE_BLOOMVINE, MECHTITAN]],
      ["is:artseries", ["Emrakul, the Exigent Doom // Emrakul, the Exigent Doom"]],
      ["is:planar", ["Chaotic Aether", "Tazeem"]],
    ];
    for (const [text, cards] of expected) {
      expect(await names(text), text).toEqual(cards);
    }
  });

  it("take Scryfall's other names for them", async () => {
    expect(await names("is:tdfc")).toEqual(await names("is:transform"));
    expect(await names("is:augment")).toEqual(await names("is:augmentation"));
  });

  it("match tokens by layout or by a Token type line, not emblems", async () => {
    expect(await names("is:token")).toEqual([
      MECHTITAN,
      MONSTER,
      "Soldier",
      "Spirit Sorcerer Token",
      "The Ring // The Ring Tempts You",
    ]);
    expect(await names("t:token -is:token")).toEqual([]);
  });

  it("read a reversible printing's faces' layouts too (#103)", async () => {
    expect(await names("is:reversible is:adventure")).toEqual([REVERSIBLE_BLOOMVINE]);
    expect(await names("is:adventure -is:reversible")).toEqual([
      BLOOMVINE,
      "Bonecrusher Giant // Stomp",
    ]);
    expect(await names("not:adventure is:reversible")).toEqual([MECHTITAN]);
  });

  it("give each result its card's key, a reversible card's whose sides differ its printing's (decision 47)", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    const { cards } = await find(withExtras(`is:reversible or !"Gaea's Cradle"`));
    const keys = cards.map((card) => [card.name, card.cardKey]);
    expect(keys.sort((a, b) => String(a[1]).localeCompare(String(b[1])))).toEqual([
      // Mechtitan's made-up printing whose back is another card.
      [MECHTITAN, TWO_CARD_REVERSIBLE_ID],
      ["Gaea's Cradle", "7c427c3d-ecd8-45ef-bebd-8f10f4a311db"],
      [MECHTITAN, "a4fecf0a-a7b3-49e4-bbb2-9690dff5a8f4"],
      [REVERSIBLE_BLOOMVINE, "da1e019c-2ffb-412d-90d7-f2e5e5c44c4b"],
    ]);
  });

  it("leave out each layout's printings when negated", async () => {
    const all = await names("-is:contentwarning");
    const others = (...left: string[]) => all.filter((name) => !left.includes(name));
    expect(await names("-is:planar")).toEqual(others("Chaotic Aether", "Tazeem"));
    expect(await names("not:planar")).toEqual(others("Chaotic Aether", "Tazeem"));
    expect(await names("-is:split")).toEqual(others("Cut // Ribbons", "Fire // Ice"));
    expect(await names("not:split is:split")).toEqual([]);
    expect(await names("not:token t:token")).toEqual([]);
    // Bloomvine Regent's adventure printing is still left when its reversible one is.
    expect(await names("-is:reversible")).toEqual(others(MECHTITAN));
  });

  it("read has: as is:", async () => {
    for (const word of ["split", "token", "meld", "planar", "augment", "tdfc", "adventure"]) {
      expect(await names(`has:${word}`), word).toEqual(await names(`is:${word}`));
    }
  });
});

describe("layout:", () => {
  it("matches the printings of that layout, or with a face of that layout", async () => {
    expect(await names("layout:split")).toEqual(["Cut // Ribbons", "Fire // Ice"]);
    expect(await names("layout:token")).toEqual([MECHTITAN, "Soldier"]);
    expect(await names("layout:double_faced_token")).toEqual(["The Ring // The Ring Tempts You"]);
    expect(await names("layout:emblem")).toEqual(["Ajani Resolute Emblem"]);
    expect(await names("layout:host")).toEqual(["Gnome-Made Engine"]);
    expect(await names("layout:augment")).toEqual(["Half-Kitten, Half-"]);
    expect(await names("layout:adventure is:reversible")).toEqual([REVERSIBLE_BLOOMVINE]);
    expect(await names("layout:adventure")).toEqual(await names("is:adventure"));
    expect(await names("layout:reversible_card")).toEqual(await names("is:reversible"));
  });

  it("takes a layout without its underscores, whatever its capitals, and =", async () => {
    expect(await names("layout:modaldfc")).toEqual(await names("layout:modal_dfc"));
    expect(await names("layout:modaldfc")).toEqual(["Tangled Florahedron // Tangled Vale"]);
    expect(await names("layout:DoubleFacedToken")).toEqual(
      await names("layout:double_faced_token"),
    );
    expect(await names("layout:artseries")).toEqual(await names("layout:art_series"));
    expect(await names("layout:reversiblecard")).toEqual(await names("layout:reversible_card"));
    expect(await names("layout=Split")).toEqual(await names("layout:split"));
  });

  it("takes a layout with underscores or hyphens anywhere in it", async () => {
    expect(await names("layout:modal-dfc")).toEqual(await names("layout:modal_dfc"));
    expect(await names("layout:mo-dal_dfc")).toEqual(await names("layout:modal_dfc"));
    expect(await names("layout:double-faced-token")).toEqual(
      await names("layout:double_faced_token"),
    );
    expect(await names("layout:-Split_")).toEqual(await names("layout:split"));
    expect(await names("lay_out:split")).toEqual(await names("layout:split"));
  });

  it("takes a layout with a dot, a dash, a quote mark or a space in quotes in it (#608)", async () => {
    for (const text of [
      ...['layout:"modal dfc"', "layout:modal.dfc", "layout:modal—dfc", "layout:modal'dfc"],
      ...["layout:'Modal DFC'"],
    ]) {
      expect(await names(text), text).toEqual(await names("layout:modal_dfc"));
    }
    expect(await names('layout:"double faced token"')).toEqual(
      await names("layout:double_faced_token"),
    );
    await expectIgnored("layout:modal,dfc", 'unknown value "modal,dfc" for layout:');
  });

  it("finds nothing for a layout no printing has, with no warning", async () => {
    for (const text of ["layout:battle", "layout:case", "layout:saga"]) {
      const result = await find(withExtras(text));
      expect(result.cards, text).toEqual([]);
      expect(result.warnings, text).toEqual([]);
    }
  });

  it("leaves out a layout's printings when negated", async () => {
    const all = await names("-is:contentwarning");
    expect(await names("-layout:split")).toEqual(
      all.filter((name) => !["Cut // Ribbons", "Fire // Ice"].includes(name)),
    );
  });

  it("searches a name for another comparison and warns on a value that isn't a layout or a pattern", async () => {
    await expectIgnored("layout:xyz", 'unknown value "xyz" for layout:');
    await expectIgnored("layout:tdfc", 'unknown value "tdfc" for layout:');
    await expectNameSearch("layout!=split", "layout=split");
    await expectIgnored("layout:/split/", "layout: takes no pattern");
  });
});

// The face words (#86), as Scryfall matches them (research note §2, "Faces and meld
// pieces").
describe("the face words", () => {
  const DOUBLE_FACED = [
    `${BLOOMVINE} // Bloomvine Regent`,
    "Delver of Secrets // Insectile Aberration",
    "Emrakul, the Exigent Doom // Emrakul, the Exigent Doom",
    MECHTITAN,
    "Tangled Florahedron // Tangled Vale",
    "The Ring // The Ring Tempts You",
  ];

  it("match modal double-faced cards", async () => {
    expect(await names("is:mdfc")).toEqual(["Tangled Florahedron // Tangled Vale"]);
    expect(await names("is:modaldfc")).toEqual(await names("is:mdfc"));
  });

  it("match every card with two faces of its own, as is:dfc and is:doublesided", async () => {
    expect(await names("is:dfc")).toEqual(DOUBLE_FACED);
    expect(await names("is:doublesided")).toEqual(DOUBLE_FACED);
  });

  it("match meld parts and meld results by their own entry in the related cards", async () => {
    expect(await names("is:meldpart")).toEqual(["Bruna, the Fading Light"]);
    expect(await names("is:meldresult")).toEqual(["Brisela, Voice of Nightmares"]);
    // The Secret Lair Brisela (sld 1336b) lists Eldritch Moon's IDs: its name finds it.
    expect(await names("is:meldresult s:sld")).toEqual(["Brisela, Voice of Nightmares"]);
  });

  it("leave out their printings when negated", async () => {
    const all = await names("-is:contentwarning");
    const others = all.filter((name) => !DOUBLE_FACED.includes(name));
    expect(await names("-is:dfc")).toEqual(others);
    expect(await names("not:doublesided")).toEqual(others);
    expect(await names("not:dfc is:transform")).toEqual([]);
    expect(await names("not:meldpart is:meld")).toEqual(["Brisela, Voice of Nightmares"]);
    expect(await names("-is:meldresult is:meld")).toEqual(["Bruna, the Fading Light"]);
  });

  it("keep every card that is no meld part or result when negated", async () => {
    const all = await names("-is:contentwarning");
    expect(await names("-is:meldpart")).toEqual(
      all.filter((name) => name !== "Bruna, the Fading Light"),
    );
    expect(await names("not:meldresult")).toEqual(
      all.filter((name) => name !== "Brisela, Voice of Nightmares"),
    );
  });

  it("read has: as is:", async () => {
    for (const word of ["mdfc", "modaldfc", "dfc", "doublesided", "meldpart", "meldresult"]) {
      expect(await names(`has:${word}`), word).toEqual(await names(`is:${word}`));
    }
  });
});
