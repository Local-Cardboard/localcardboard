import { describe, expect, it } from "vitest";
import { landLists } from "@/lib/land-list-file";
import { frameEditionsOf, searchWords } from "@/lib/search/words";
import { syntheticId } from "./scryfall-fixtures";
import { everyPrinting, searchData } from "./search-data";
import { editedLine, promoKindLines, setListLines } from "./search-fixtures";

// Every value of the lists that f:, banned:, restricted:, frame:, layout:, st: and the
// land nicknames take, each on a made-up printing that has it and nothing else the
// others have, so a value spelled wrong in words.ts, or read from the wrong field, finds
// the wrong printings (LOC-67). The lists are copied from Scryfall, not from words.ts,
// and each must be the whole of words.ts's list, so a value added there gets a printing
// here too.

const bearsLine = promoKindLines.find((line) => line.includes('"name": "Grizzly Bears"'))!;
const bears = JSON.parse(bearsLine) as Record<string, unknown> & {
  legalities: Record<string, string>;
};

// The formats, as Scryfall's card data names them: Grizzly Bears' legalities.
const FORMATS = Object.keys(bears.legalities);

// The frame effects frame: takes, from the research note (§2, "frame:"). Scryfall
// ignores the others in its card data, fullart and surgefoil: "Unknown frame" (Nov 27,
// 2026).
const FRAME_EFFECTS = `
  legendary inverted extendedart showcase enchantment etched sunmoondfc devoid tombstone
  snow lesson colorshifted compasslanddfc companion fandfc miracle mooneldrazidfc spree
  convertdfc originpwdfc draft shatteredglass upsidedowndfc waxingandwaningmoondfc
`
  .trim()
  .split(/\s+/);

// Scryfall's layouts (https://scryfall.com/docs/api/layouts, Nov 27, 2026).
const LAYOUTS = `
  normal split flip transform modal_dfc meld leveler class case saga adventure prepare
  mutate prototype battle planar scheme vanguard token double_faced_token emblem augment
  host art_series reversible_card front_card
`
  .trim()
  .split(/\s+/);

// Scryfall's set types, from the research note (§1, st:).
const SET_TYPES = `
  core expansion draft_innovation masters funny commander duel_deck from_the_vault
  spellbook premium_deck alchemy archenemy masterpiece memorabilia planechase promo
  starter token treasure_chest vanguard eternal arsenal box minigame
`
  .trim()
  .split(/\s+/);

// A real card on each land nickname's list.
const LANDS: Record<string, string> = {
  fetchland: "Scalding Tarn",
  dual: "Underground Sea",
  shockland: "Steam Vents",
  checkland: "Sulfur Falls",
  painland: "Shivan Reef",
  bikeland: "Canyon Slough",
  bondland: "Luxury Suite",
  bounceland: "Dimir Aqueduct",
  canopyland: "Horizon Canopy",
  creatureland: "Mutavault",
  fastland: "Spirebluff Canal",
  filterland: "Mystic Gate",
  gainland: "Tranquil Cove",
  pathway: "Brightclimb Pathway // Grimclimb Pathway",
  scryland: "Temple of Mystery",
  surveilland: "Undercity Sewers",
  shadowland: "Choked Estuary",
  slowland: "Deserted Beach",
  storageland: "Calciform Pools",
  tangoland: "Prairie Stream",
  tricycleland: "Ketria Triome",
  triland: "Arcane Sanctum",
};

// Grizzly Bears, legal nowhere and in no set the fixtures hold, with `changes` on top.
// Each is kept as everyPrinting shows it.
const printingLines: string[] = [];
const printings: string[] = [];
const notLegal = Object.fromEntries(FORMATS.map((format) => [format, "not_legal"]));
function madeUp(changes: Record<string, unknown>): string {
  const n = printingLines.length + 1;
  const line = editedLine(bearsLine, n, { legalities: notLegal, ...changes });
  const { name, set } = JSON.parse(line) as { name: string; set: string };
  printingLines.push(line);
  printings.push(`${name} ${set} s${n}`);
  return printings.at(-1)!;
}
const legalOnlyIn = (format: string, legality: string) =>
  madeUp({ legalities: { ...notLegal, [format]: legality } });

const formatPrintings = FORMATS.map((format) => ({
  format,
  legal: legalOnlyIn(format, "legal"),
  banned: legalOnlyIn(format, "banned"),
  restricted: legalOnlyIn(format, "restricted"),
}));
const framePrintings = FRAME_EFFECTS.map((effect) => [effect, madeUp({ frame_effects: [effect] })]);
// A reversible card has two sides (Scryfall's layouts docs): here Grizzly Bears on each.
const faceFields = ["name", "mana_cost", "type_line", "oracle_text", "flavor_text", "colors"];
const side = {
  object: "card_face",
  layout: "normal",
  ...Object.fromEntries(faceFields.map((field) => [field, bears[field]])),
};
const sides = { name: "Grizzly Bears // Grizzly Bears", card_faces: [side, side] };
const layoutPrintings = LAYOUTS.map((layout) => [
  layout,
  madeUp(layout === "reversible_card" ? { layout, ...sides } : { layout }),
]);

const tenthEdition = JSON.parse(setListLines.find((line) => line.includes('"code": "10e"'))!);
const setLines: string[] = [];
const setTypePrintings = SET_TYPES.map((setType, i) => {
  const set = { id: syntheticId(1000 + i), code: `zz${i}`, name: `Made-up ${setType} set` };
  setLines.push(JSON.stringify({ ...tenthEdition, ...set, set_type: setType }));
  return [
    setType,
    madeUp({ set: set.code, set_id: set.id, set_name: set.name, set_type: setType }),
  ];
});
const landPrintings = Object.entries(LANDS).map(([nickname, name], i) => [
  nickname,
  madeUp({ name, oracle_id: syntheticId(2000 + i) }),
]);

describe("each listed value", () => {
  searchData({ sets: setLines, printings: printingLines, control: "Grizzly Bears" });
  const found = (text: string) => everyPrinting(text, { expectNoWarnings: true });

  it("of f:, banned: and restricted: finds the printings with that legality", async () => {
    // A card restricted in a format is legal there (search-formats.test.ts).
    for (const { format, legal, banned, restricted } of formatPrintings) {
      expect(await found(`f:${format}`), format).toEqual([legal, restricted].toSorted());
      expect(await found(`banned:${format}`), format).toEqual([banned]);
      expect(await found(`restricted:${format}`), format).toEqual([restricted]);
    }
  }, 60_000);

  it("of frame:'s frame effects finds the printings with that effect", async () => {
    for (const [effect, printing] of framePrintings) {
      expect(await found(`frame:${effect}`), effect).toEqual([printing]);
    }
  });

  it("of layout: finds the printings with that layout", async () => {
    // Every other made-up printing keeps Grizzly Bears' normal layout, and layout: reads
    // a side's layout too, so the reversible card is normal as well.
    const otherLayouts = layoutPrintings.filter(([layout]) => layout !== "normal");
    for (const [layout, printing] of otherLayouts) {
      expect(await found(`layout:${layout}`), layout).toEqual([printing]);
    }
    const others = new Set(
      otherLayouts
        .filter(([layout]) => layout !== "reversible_card")
        .map(([, printing]) => printing),
    );
    const normal = printings.filter((printing) => !others.has(printing));
    expect(await found("layout:normal")).toEqual(normal.toSorted());
  });

  it("of st: finds the printings in a set of that type", async () => {
    for (const [setType, printing] of setTypePrintings) {
      expect(await found(`st:${setType}`), setType).toEqual([printing]);
    }
  });

  it("of the land nicknames finds the cards on that list", async () => {
    for (const [nickname, printing] of landPrintings) {
      expect(await found(`is:${nickname}`), nickname).toEqual([printing]);
    }
  });
});

describe("the lists copied here", () => {
  const listed = (word: string) => Object.keys(searchWords[word]?.values ?? {}).toSorted();

  it("are words.ts's", () => {
    for (const word of ["f", "banned", "restricted"]) {
      expect(listed(word), word).toEqual(FORMATS.toSorted());
    }
    const effects = listed("frame").filter((value) => frameEditionsOf(value) === undefined);
    expect(effects).toEqual(FRAME_EFFECTS.toSorted());
    expect(listed("layout")).toEqual(LAYOUTS.toSorted());
    expect(listed("st")).toEqual(SET_TYPES.toSorted());
    expect(landLists().map(({ nickname }) => nickname)).toEqual(Object.keys(LANDS));
  });
});
