import { beforeAll, describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { processPrintingLine } from "@/lib/scryfall/printings";
import { resetScryfall } from "../db";
import { withTestDatabase } from "../import-helpers";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, importSnapshot, searchLine, searchLines } from "../search-fixtures";

// Laws of the stored columns that don't hold today, each with an input the code accepts.
// A test here goes red once its law holds: make it a plain `it` then, and move it beside
// the tests of the code it covers.

const database = withTestDatabase();

async function found(text: string) {
  const result = await search(database.db, { text: `${text} include:unstocked` });
  if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
  return { names: result.cards.map((card) => card.name), warnings: result.warnings };
}

let made = 0;
const oddBolt = (changes: Record<string, unknown>) => {
  made += 1;
  return editedLine(searchLine("Shock"), 700 + made, {
    oracle_id: syntheticId(800 + made),
    flavor_text: null,
    ...changes,
  });
};
const face = (name: string, changes: Record<string, unknown> = {}) => ({
  name,
  oracle_text: "",
  ...changes,
});

const SIDES = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

// Refusing such a printing as an odd record would hold its law too, and leave the other
// tests their printings.
const isTaken = (line: string) => processPrintingLine(line, 1).kind === "printing";

describe("a printing Scryfall could send tomorrow", () => {
  beforeAll(async () => {
    await resetScryfall(database);
    await importSnapshot(database, {
      printings: [
        ...searchLines,
        oddBolt({ name: "Fire\u00a0+Ice" }),
        oddBolt({ name: "\ua7ce Rune" }),
        oddBolt({ name: "Bear Keyword", keywords: ["Bj\u00f8rn"] }),
        oddBolt({
          name: "Left Kaiju // Right Kaiju",
          flavor_name: "",
          card_faces: [
            face("Left Kaiju", { flavor_name: "Godzilla" }),
            face("Right Kaiju", { flavor_name: "Mothra" }),
          ],
        }),
        oddBolt({ name: "Costless Land", type_line: "Land", mana_cost: "" }),
        oddBolt({ name: "Null Cost Land", type_line: "Land", mana_cost: null }),
        oddBolt({ name: ", Heir of Nothing", oracle_text: "Draw a card." }),
        oddBolt({
          name: "Deep Reminder",
          oracle_text: "Flying (Outermost (middle (innermost) middle) outermost.) Haste",
        }),
        oddBolt({
          name: "Two Spellings // Two Spellings",
          layout: "reversible_card",
          oracle_id: undefined,
          card_faces: [
            face("Two Spellings", { oracle_id: SIDES }),
            face("Two Spellings", { oracle_id: SIDES.toUpperCase() }),
          ],
        }),
        oddBolt({
          name: "Printed Whole // Printed Rest",
          card_faces: [face("Leftmost Half"), face("Rightmost Half")],
        }),
      ].filter(isTaken),
    });
  });

  it.fails("is found by its exact name when that holds a no-break space", async () => {
    expect((await found('!"Fire\u00a0+Ice"')).names).toEqual(["Fire\u00a0+Ice"]);
  });

  // Node knows Unicode 17 and Postgres 18's pg_c_utf8 Unicode 16, so only Node lowers the
  // letters Unicode 17 added.
  it.fails("is found by its name in quotes when it holds a letter newer than Postgres", async () => {
    expect((await found('"\ua7ce Rune"')).names).toEqual(["\ua7ce Rune"]);
  });

  it.fails("is found by kw: and its own keyword when that holds a letter such as ø", async () => {
    expect(await found('"bear keyword" kw:bjørn')).toEqual({
      names: ["Bear Keyword"],
      warnings: [],
    });
  });

  it.fails("is found by its faces' flavour names when its own is empty", async () => {
    expect((await found("mothra")).names).toEqual(["Left Kaiju // Right Kaiju"]);
  });

  it.fails("counts a null mana cost as no cost, as it counts an empty one", async () => {
    expect((await found('m<{0} "cost" land')).names).toEqual(["Costless Land", "Null Cost Land"]);
  });

  it.fails("names itself in its rules text only where the text names it", async () => {
    expect((await found('o:~ "heir of nothing"')).names).toEqual([]);
  });

  it.fails("isn't found by o: and a word of its reminder text, however deep its brackets", async () => {
    expect((await found("o:outermost")).names).toEqual([]);
  });

  it.fails("has its sides' oracle ID whatever the capitals each side writes it in", async () => {
    expect((await found(`oracleid:${SIDES}`)).names).toEqual(["Two Spellings // Two Spellings"]);
  });

  it.fails("is found by each face's exact name when its own name isn't theirs joined", async () => {
    expect((await found('!"Leftmost Half"')).names).toEqual(["Printed Whole // Printed Rest"]);
  });
});
