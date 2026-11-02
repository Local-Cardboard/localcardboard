import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { database, expectIgnored, find, names, printings, searchData } from "./search-data";
import { editedLine, loadPrintings, searchLine, searchLines } from "./search-fixtures";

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
    // Scryfall: (!"Lightning Bolt" or !"Teacher's Pest") order:released direction:asc
    // lists Lightning Bolt last by msc 806 (2026), and first with prefer:oldest, by lea
    // 161 (Nov 2, 2026).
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
    // Scryfall: !"Lightning Bolt" unique:prints order:released direction:asc lists slz
    // 63, 184, 305 and sta 42 before sta 105, and the reverse without direction:asc
    // (Nov 2, 2026). Made-up printings released the same day as Emeritus of Conflict's
    // sos 113: Shock in sos at 20, and Abrupt Decay in zzz.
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
});

describe("direction:", () => {
  it("reverses the name order, with order:name or alone", async () => {
    const reversed = [...BY_NAME].reverse();
    expect(await names("t:instant order:name")).toEqual(BY_NAME);
    expect(await names("t:instant order:name direction:asc")).toEqual(BY_NAME);
    expect(await names("t:instant order:name direction:desc")).toEqual(reversed);
    expect(await names("t:instant direction:desc")).toEqual(reversed);
    expect(await names("t:instant direction:asc")).toEqual(BY_NAME);
    // dir: is Scryfall's alias (Nov 2, 2026).
    expect(await names("t:instant dir:desc")).toEqual(reversed);
  });

  it("reverses the mana value order, leaving ties in name order", async () => {
    // Scryfall: t:pest order:cmc direction:desc lists the six 3s A to Z (Nov 2, 2026).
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
    // Scryfall counts the last one, with no warning (Nov 2, 2026), as with prefer:.
    const result = await find("t:instant order:name order:cmc");
    expect(result.cards.map((card) => card.name)).toEqual(BY_MANA_VALUE);
    expect(result.warnings).toEqual([
      { text: "order:name", kind: "replaced", reason: "a later order: replaces it" },
    ]);
    expect(await names("t:instant order:cmc order:name")).toEqual(BY_NAME);
    const directions = await find("t:instant direction:asc direction:desc");
    expect(directions.cards.map((card) => card.name)).toEqual([...BY_NAME].reverse());
    expect(directions.warnings).toEqual([
      { text: "direction:asc", kind: "replaced", reason: "a later direction: replaces it" },
    ]);
    // An ignored one counts for nothing: the one before it stays.
    expect(await names("t:instant order:cmc order:foo")).toEqual(BY_MANA_VALUE);
    expect(await names("t:instant direction:desc direction:foo")).toEqual([...BY_NAME].reverse());
  });

  it("count wherever they sit, with a minus sign or capitals, by sort: too", async () => {
    for (const text of ["-order:cmc", "order:CMC", "sort:cmc", "order:cmc or t:goblin"]) {
      expect(await names(`t:instant ${text}`), text).toEqual(BY_MANA_VALUE);
    }
    expect(await names("t:instant -direction:desc")).toEqual([...BY_NAME].reverse());
  });

  it("ignore a value they don't know, and take only a colon", async () => {
    // Scryfall: "Unknown order choice “foo” was ignored", "Unknown direction choice “foo”
    // was ignored", "Unknown keyword “order”" for order=cmc, and nothing, with no
    // warning, for order>cmc and direction>asc (Nov 2, 2026).
    await expectIgnored("order:foo", 'unknown value "foo" for order:');
    await expectIgnored("direction:foo", 'unknown value "foo" for direction:');
    await expectIgnored("order=cmc", 'order: takes only ":"');
    await expectIgnored("order>cmc", 'order: takes only ":"');
    await expectIgnored("direction=desc", 'direction: takes only ":"');
  });

  it("alone are refused, as include: alone is", async () => {
    // Scryfall: "All of your terms were ignored." (Nov 2, 2026).
    for (const text of ["order:cmc", "direction:desc include:unstocked", "-order:cmc dir:asc"]) {
      const result = await search(database.db, { text });
      expect(result, text).toMatchObject({ ok: false, refusal: "empty" });
    }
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
