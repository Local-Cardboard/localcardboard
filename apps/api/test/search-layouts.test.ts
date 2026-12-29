import { describe, expect, it } from "vitest";
import {
  database,
  expectIgnored,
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

  it("give each result its card's key, a reversible card's whose sides differ its printing's", async () => {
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
  it("takes a layout with a dot, a dash, a quote mark or a space in quotes in it (#608)", async () => {
    for (const text of [
      ...['layout:"modal dfc"', "layout:modal.dfc", "layout:modal—dfc", "layout:modal'dfc"],
      ...["layout:'Modal DFC'"],
    ]) {
      expect(await names(text), text).toEqual(await names("layout:modal_dfc"));
    }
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

  it("warns on a value that isn't a layout", async () => {
    await expectIgnored("layout:xyz", 'unknown value "xyz" for layout:');
    await expectIgnored("layout:tdfc", 'unknown value "tdfc" for layout:');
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
