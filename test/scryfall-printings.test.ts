import { mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrintingTally, processPrintingLine, readPrintings } from "@/lib/scryfall/printings";
import {
  fixtureLines,
  ids,
  line,
  PAPER_PRINTINGS,
  syntheticId,
  syntheticPrinting,
} from "./scryfall-fixtures";

function kept(id: string) {
  const result = processPrintingLine(line(id), 1);
  if (result.kind !== "printing") throw new Error(`expected ${id} to be kept, got ${result.kind}`);
  return JSON.parse(result.printing.json) as Record<string, unknown>;
}

// Faces for a hand-made card, each with the name every face has.
function faces(...changes: Record<string, unknown>[]) {
  return changes.map((face, index) => ({ name: `Face ${index + 1}`, ...face }));
}

describe("processPrintingLine", () => {
  // The problem the shape check finds in a printing, or "printing" when it keeps it.
  const oddPrinting = (printing: Record<string, unknown>) => {
    const result = processPrintingLine(JSON.stringify(printing), 1);
    return result.kind === "odd" ? result.odd.problem : result.kind;
  };
  // The same for a fixture printing (Lightning Bolt unless named) with fields changed.
  const odd = (changes: Record<string, unknown>, id: string = ids.bolt) =>
    oddPrinting({ ...JSON.parse(line(id)), ...changes });

  it("keeps every awkward paper layout as it is", () => {
    expect(kept(ids.split)).toMatchObject({ name: "Fire // Ice", layout: "split" });
    expect(kept(ids.transform)).toMatchObject({ layout: "transform" });
    expect(kept(ids.transform).card_faces).toHaveLength(2);
    expect(kept(ids.token)).toMatchObject({ layout: "token", set: "tm21" });
    expect(kept(ids.japaneseOnly)).toMatchObject({ lang: "ja", set: "bchr" });
    expect(kept(ids.etched)).toMatchObject({
      finishes: ["nonfoil", "foil", "etched"],
      tcgplayer_id: 235270,
      tcgplayer_etched_id: 235269,
    });
  });

  it("accepts a reversible card without a top-level oracle_id", () => {
    const printing = kept(ids.reversible);
    expect(printing.layout).toBe("reversible_card");
    expect(printing.oracle_id).toBeUndefined();
  });

  it("keeps a paper printing without a TCGplayer product ID, and says so", () => {
    const result = processPrintingLine(line(ids.noTcgplayer), 1);
    expect(result).toMatchObject({ kind: "printing", hasTcgplayerProductId: false });
  });

  it("counts a printing with only an etched TCGplayer product ID as having one", () => {
    const etchedOnly = { ...JSON.parse(line(ids.etched)), tcgplayer_id: undefined };
    expect(processPrintingLine(JSON.stringify(etchedOnly), 1)).toMatchObject({
      kind: "printing",
      hasTcgplayerProductId: true,
    });
  });

  it("skips digital-only printings and printings not available in paper, keeping their keywords and what the print counts read", () => {
    // Kemba's Outfitter yone 2, on Arena alone; Saru, Unthreatened trk 212, a preview
    // no game lists yet.
    expect(processPrintingLine(line(ids.digital), 1)).toEqual({
      kind: "digital",
      keywords: [],
      printing: {
        id: ids.digital,
        oracleId: "cbf8d277-35b7-4047-b17e-677a73c874f2",
        set: "yone",
        setId: "d34ef41f-624e-4bf2-9cec-7a7325e474c5",
        variation: false,
      },
    });
    expect(processPrintingLine(line(ids.notInPaper), 1)).toEqual({
      kind: "digital",
      keywords: ["Flash"],
      printing: {
        id: ids.notInPaper,
        oracleId: "b6a21e53-6f62-4874-b9cc-84ae177a0da6",
        set: "trk",
        setId: "b47039dc-da5a-448c-8feb-e77d458108a6",
        variation: false,
      },
    });
    // A variation says so (Grafted Identity mid 57†, on Arena alone).
    const variation = { ...JSON.parse(line(ids.digital)), variation: true };
    expect(processPrintingLine(JSON.stringify(variation), 1)).toMatchObject({
      printing: { variation: true },
    });
  });

  it("drops prices and purchase links, and keeps everything else", () => {
    const original = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    expect(original.prices).toBeDefined();
    expect(original.purchase_uris).toBeDefined();
    const printing = kept(ids.bolt);
    expect(printing.prices).toBeUndefined();
    expect(printing.purchase_uris).toBeUndefined();
    delete original.prices;
    delete original.purchase_uris;
    expect(printing).toEqual(original);
  });

  it("names the field when a printing's shape is wrong", () => {
    const printing = JSON.parse(line(ids.bolt)) as Record<string, unknown>;
    delete printing.collector_number;
    expect(processPrintingLine(JSON.stringify(printing), 7)).toEqual({
      kind: "odd",
      odd: {
        line: 7,
        id: ids.bolt,
        problem: "collector_number: Invalid input: expected string, received undefined",
      },
    });

    const numbered = processPrintingLine(JSON.stringify({ ...printing, collector_number: 149 }), 8);
    expect(numbered).toMatchObject({ kind: "odd", odd: { problem: /^collector_number: / } });

    // The content-warning lookup column reads it as true or false.
    const warned = { ...JSON.parse(line(ids.bolt)), content_warning: "maybe" };
    expect(processPrintingLine(JSON.stringify(warned), 12)).toMatchObject({
      kind: "odd",
      odd: { problem: /^content_warning: / },
    });

    const noOracle = { ...JSON.parse(line(ids.bolt)), oracle_id: undefined };
    expect(processPrintingLine(JSON.stringify(noOracle), 9)).toMatchObject({
      kind: "odd",
      odd: { problem: /^oracle_id: missing/ },
    });

    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { oracle_id: string }[] };
    reversible.card_faces[0]!.oracle_id = "not an id";
    expect(processPrintingLine(JSON.stringify(reversible), 11)).toMatchObject({
      kind: "odd",
      odd: { id: ids.reversible, problem: /^card_faces\.0\.oracle_id: / },
    });

    expect(processPrintingLine("{not json", 10)).toEqual({
      kind: "odd",
      odd: { line: 10, problem: "not valid JSON" },
    });
  });

  // The colour lookup columns read these as lists of colour letters (decision 52).
  it("turns away colours the colour lookup columns can't read", () => {
    expect(odd({ colors: ["X"] })).toMatch(/^colors\.0: /);
    expect(odd({ colors: "R" })).toMatch(/^colors: /);
    expect(odd({ color_identity: undefined })).toMatch(/^color_identity: /);
    expect(odd({ produced_mana: "R" })).toMatch(/^produced_mana: /);
    // The produced-mana column has a bit for each colour and for colourless only.
    expect(odd({ produced_mana: ["X"] })).toMatch(/^produced_mana\.0: /);
    // Sole Performer's "{T}: Add {T}{T}" makes tap mana, which Scryfall lists as T; it
    // sets no bit, so like Scryfall's produces: it matches no mana colour.
    expect(odd({ produced_mana: ["T"] })).toBe("printing");
    // A list that's there but null would read as colourless, not as the faces' colours.
    expect(odd({ colors: null }, ids.transform)).toMatch(/^colors: /);
    // Only a card with two faces, each with its colours, may leave out its own.
    expect(odd({ colors: undefined })).toMatch(/^colors: missing/);
    expect(odd({}, ids.transform)).toBe("printing");
    const transform = JSON.parse(line(ids.transform)) as { card_faces: { colors?: string[] }[] };
    delete transform.card_faces[1]!.colors;
    expect(odd(transform, ids.transform)).toMatch(/^colors: missing/);
    expect(
      odd(
        { card_faces: faces({ colors: ["G"] }, { colors: ["B"] }, { colors: [] }) },
        ids.transform,
      ),
    ).toMatch(/^colors: missing/);
  });

  // The mana value and stat lookup columns read cmc as a number and the stats as
  // text, on the card and its first two faces (decision 52).
  it("turns away mana values and stats the lookup columns can't read", () => {
    expect(odd({ cmc: "1" })).toMatch(/^cmc: /);
    expect(odd({ power: 3 })).toMatch(/^power: /);
    expect(odd({ loyalty: 3 })).toMatch(/^loyalty: /);
    // Only a card with two faces, each with its mana value, may leave out its own.
    expect(odd({ cmc: undefined })).toMatch(/^cmc: missing/);
    // A mana value that's there but null would read as none, not as the sides' own.
    expect(odd({ cmc: null }, ids.reversible)).toMatch(/^cmc: /);
    expect(odd({}, ids.reversible)).toBe("printing");
    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { cmc?: number }[] };
    delete reversible.card_faces[1]!.cmc;
    expect(odd(reversible, ids.reversible)).toMatch(/^cmc: missing/);
    const transform = JSON.parse(line(ids.transform)) as { card_faces: object[] };
    expect(
      odd({ card_faces: [...transform.card_faces, ...faces({ power: "3" })] }, ids.transform),
    ).toMatch(/^card_faces: only the first two faces may have stats/);
    expect(odd({ card_faces: faces({ toughness: 4 }, {}) }, ids.transform)).toMatch(
      /^card_faces\.0\.toughness: /,
    );
  });

  // The mana cost lookup columns read mana costs as braced symbols, and type lines as
  // text, on the card and each face (decision 52).
  it("turns away mana costs and type lines the lookup columns can't read", () => {
    expect(odd({ mana_cost: "" })).toBe("printing");
    expect(odd({ mana_cost: "{1}{R} // {1}{U}" })).toBe("printing");
    expect(odd({ mana_cost: "R" })).toMatch(/^mana_cost: /);
    expect(odd({ mana_cost: "{R} //" })).toMatch(/^mana_cost: /);
    expect(odd({ mana_cost: 1 })).toMatch(/^mana_cost: /);
    expect(odd({ type_line: ["Instant"] })).toMatch(/^type_line: /);
    expect(odd({ card_faces: faces({ mana_cost: "{1}{R} // {R}" }, {}) }, ids.transform)).toMatch(
      /^card_faces\.0\.mana_cost: /,
    );
    expect(odd({ card_faces: faces({ type_line: 3 }, {}) }, ids.transform)).toMatch(
      /^card_faces\.0\.type_line: /,
    );
  });

  // The type line column takes the card's own, else joins its two sides' (decision 52).
  it("turns away a printing with no type line the lookup column can read", () => {
    expect(odd({ type_line: undefined })).toMatch(/^type_line: missing/);
    expect(odd({ type_line: null })).toMatch(/^type_line: missing/);
    expect(odd({}, ids.reversible)).toBe("printing");
    const reversible = JSON.parse(line(ids.reversible)) as { card_faces: { type_line?: string }[] };
    delete reversible.card_faces[1]!.type_line;
    expect(odd(reversible, ids.reversible)).toMatch(/^type_line: missing/);
  });

  // The rules text columns read the card's text, or each of up to five faces'; the
  // keyword column folds the keywords list's JSON text (decision 52).
  it("turns away a printing whose rules text or keywords the lookup columns can't read", () => {
    const split = () =>
      JSON.parse(line(ids.split)) as { card_faces: Record<string, unknown>[] } & Record<
        string,
        unknown
      >;
    expect(odd({ oracle_text: undefined })).toMatch(/^oracle_text: missing/);
    expect(odd({ oracle_text: null })).toMatch(/^oracle_text: missing/);
    expect(odd({ oracle_text: "" })).toBe("printing");
    const faceless = split();
    delete faceless.card_faces[1]!.oracle_text;
    expect(oddPrinting(faceless)).toMatch(/^oracle_text: missing/);
    const fiveFaces = split();
    fiveFaces.card_faces = [
      ...fiveFaces.card_faces,
      ...fiveFaces.card_faces,
      fiveFaces.card_faces[0]!,
    ];
    expect(oddPrinting(fiveFaces)).toBe("printing");
    const sixFaces = split();
    sixFaces.card_faces = [...sixFaces.card_faces, ...sixFaces.card_faces, ...sixFaces.card_faces];
    expect(oddPrinting(sixFaces)).toMatch(/^card_faces: /);
    // With ~ the columns write each face's name as ~ (the schema's withCardAsTilde).
    const nameless = split();
    delete nameless.card_faces[1]!.name;
    expect(oddPrinting(nameless)).toMatch(/^card_faces\.1\.name: /);
    const blankName = split();
    blankName.card_faces[0]!.name = "";
    expect(oddPrinting(blankName)).toMatch(/^card_faces\.0\.name: /);

    expect(odd({ keywords: undefined })).toMatch(/^keywords: /);
    expect(odd({ keywords: ["Flying", "Plain, Simple Garak", "Allons-y!"] })).toBe("printing");
    for (const keyword of ["Fly|ing", 'Say "hi"', "Back\\slash"]) {
      expect(odd({ keywords: [keyword] }), keyword).toMatch(/^keywords\.0: /);
    }
  });

  // The flavour text column reads the card's text, or each face's when it has faces
  // (decision 52). Not every card or face has flavour text.
  it("turns away a printing whose flavour text the lookup column can't read", () => {
    const split = () =>
      JSON.parse(line(ids.split)) as { card_faces: Record<string, unknown>[] } & Record<
        string,
        unknown
      >;
    expect(odd({ flavor_text: undefined })).toBe("printing");
    expect(odd({ flavor_text: "Bang." })).toBe("printing");
    expect(odd({ flavor_text: 5 })).toMatch(/^flavor_text: /);
    const oneFace = split();
    oneFace.card_faces[1]!.flavor_text = "Brr.";
    expect(oddPrinting(oneFace)).toBe("printing");
    oneFace.card_faces[0]!.flavor_text = ["Whoosh."];
    expect(oddPrinting(oneFace)).toMatch(/^card_faces\.0\.flavor_text: /);
    // An adventure card repeats its creature's flavour text on the card; the column
    // reads the faces, so flavour text found on the card alone is turned away.
    const repeated = split();
    repeated.card_faces[1]!.flavor_text = "Brr.";
    expect(oddPrinting({ ...repeated, flavor_text: "Brr." })).toBe("printing");
    expect(oddPrinting({ ...repeated, flavor_text: "Whoosh." })).toMatch(/^flavor_text: /);
  });

  it("turns away a rarity or EDHREC rank the lookup columns can't read", () => {
    // The rarity column may not be null.
    expect(odd({ rarity: "bonus" })).toBe("printing");
    expect(odd({ rarity: undefined })).toMatch(/^rarity: /);
    expect(odd({ rarity: "" })).toMatch(/^rarity: /);
    expect(odd({ rarity: 3 })).toMatch(/^rarity: /);
    // The EDHREC rank column is an integer, null for a card EDHREC doesn't rank.
    expect(odd({ edhrec_rank: undefined })).toBe("printing");
    expect(odd({ edhrec_rank: 21442 })).toBe("printing");
    expect(odd({ edhrec_rank: 1.5 })).toMatch(/^edhrec_rank: /);
    expect(odd({ edhrec_rank: "12" })).toMatch(/^edhrec_rank: /);
    expect(odd({ edhrec_rank: 2_147_483_648 })).toMatch(/^edhrec_rank: /);
  });

  it("turns away a Penny Dreadful rank or preview date the lookup columns can't read", () => {
    // The penny rank column is an integer, null for a card with none (#146).
    expect(odd({ penny_rank: undefined })).toBe("printing");
    expect(odd({ penny_rank: 364 })).toBe("printing");
    expect(odd({ penny_rank: 1.5 })).toMatch(/^penny_rank: /);
    expect(odd({ penny_rank: "364" })).toMatch(/^penny_rank: /);
    expect(odd({ penny_rank: 2_147_483_648 })).toMatch(/^penny_rank: /);
    // The preview date column reads the preview's date as a day; most printings have no
    // preview.
    const preview = (previewed_at: unknown) => ({
      preview: { source: "Wizards of the Coast", source_uri: "https://x.test/", previewed_at },
    });
    expect(odd({ preview: undefined })).toBe("printing");
    expect(odd(preview("2020-06-19"))).toBe("printing");
    expect(odd({ preview: { source: "Wizards of the Coast" } })).toBe("printing");
    expect(odd(preview("2020-13-45"))).toMatch(/^preview\.previewed_at: /);
    expect(odd(preview("0000-01-01"))).toMatch(/^preview\.previewed_at: /);
    expect(odd(preview(20200619))).toMatch(/^preview\.previewed_at: /);
    expect(odd({ preview: "2020-06-19" })).toMatch(/^preview: /);
  });

  it("turns away an artist or artist IDs the lookup columns can't read", () => {
    // The artist column folds text; a printing may name no artist.
    expect(odd({ artist: "John Avon & David Martin" })).toBe("printing");
    expect(odd({ artist: undefined, artist_ids: undefined })).toBe("printing");
    expect(odd({ artist: ["John Avon"] })).toMatch(/^artist: /);
    // The artist count counts a list of artist IDs.
    expect(odd({ artist_ids: "798f3932-30e0-4420-aa3f-db4d613f89ca" })).toMatch(/^artist_ids: /);
    expect(odd({ artist_ids: [7] })).toMatch(/^artist_ids\.0: /);
  });

  it("turns away a watermark, border or stamp the lookup columns can't read", () => {
    // The watermark column reads the card's and each face's as text; most have none.
    expect(odd({ watermark: "orzhov" })).toBe("printing");
    expect(odd({ watermark: ["orzhov"] })).toMatch(/^watermark: /);
    const faces = (watermark: unknown) => [
      { name: "Crime", oracle_text: "", watermark },
      { name: "Punishment", oracle_text: "" },
    ];
    expect(odd({ card_faces: faces("orzhov") })).toBe("printing");
    expect(odd({ card_faces: faces(7) })).toMatch(/^card_faces\.0\.watermark: /);
    // Every printing has a border colour; a stamp is text when there is one.
    expect(odd({ border_color: undefined })).toMatch(/^border_color: /);
    expect(odd({ border_color: "" })).toMatch(/^border_color: /);
    expect(odd({ security_stamp: "oval" })).toBe("printing");
    expect(odd({ security_stamp: undefined })).toBe("printing");
    expect(odd({ security_stamp: true })).toMatch(/^security_stamp: /);
  });

  it("turns away a face layout the lookup column can't read", () => {
    // The face layouts column lists each face's layout, which only a reversible printing's
    // faces have (#103).
    const faces = (layout: unknown) => [
      { name: "Bloomvine Regent", oracle_text: "", layout },
      { name: "Bloomvine Regent", oracle_text: "" },
    ];
    expect(odd({ card_faces: faces("adventure") })).toBe("printing");
    expect(odd({ card_faces: faces(undefined) })).toBe("printing");
    expect(odd({ card_faces: faces(null) })).toMatch(/^card_faces\.0\.layout: /);
    expect(odd({ card_faces: faces("") })).toMatch(/^card_faces\.0\.layout: /);
  });

  it("turns away a frame or frame effects the lookup columns can't read", () => {
    // Every printing has a frame edition; its frame effects, when it has any, are a
    // list of names.
    expect(odd({ frame: undefined })).toMatch(/^frame: /);
    expect(odd({ frame: "" })).toMatch(/^frame: /);
    expect(odd({ frame: 2015 })).toMatch(/^frame: /);
    expect(odd({ frame_effects: ["legendary", "showcase"] })).toBe("printing");
    expect(odd({ frame_effects: undefined })).toBe("printing");
    expect(odd({ frame_effects: "legendary" })).toMatch(/^frame_effects: /);
    expect(odd({ frame_effects: { legendary: true } })).toMatch(/^frame_effects: /);
    expect(odd({ frame_effects: [7] })).toMatch(/^frame_effects\.0: /);
  });

  it("turns away related cards, flags or promo types the lookup columns can't read", () => {
    // The meld role is the component of the printing's own entry in its related cards,
    // the one with its name.
    const part = { object: "related_card", id: ids.bolt, component: "meld_part", name: "x" };
    expect(odd({ all_parts: [part] })).toBe("printing");
    expect(odd({ all_parts: undefined })).toBe("printing");
    expect(odd({ all_parts: part })).toMatch(/^all_parts: /);
    expect(odd({ all_parts: [{ ...part, id: "bolt" }] })).toMatch(/^all_parts\.0\.id: /);
    expect(odd({ all_parts: [{ ...part, name: undefined }] })).toMatch(/^all_parts\.0\.name: /);
    expect(odd({ all_parts: [{ ...part, name: 7 }] })).toMatch(/^all_parts\.0\.name: /);
    expect(odd({ all_parts: [{ ...part, component: undefined }] })).toMatch(
      /^all_parts\.0\.component: /,
    );
    expect(odd({ all_parts: [{ ...part, component: 7 }] })).toMatch(/^all_parts\.0\.component: /);
    // The flags are read as true or false.
    const flags = ["game_changer", "reserved", "booster", "promo", "story_spotlight", "reprint"];
    for (const flag of flags) {
      expect(odd({ [flag]: true }), flag).toBe("printing");
      expect(odd({ [flag]: undefined }), flag).toBe("printing");
      expect(odd({ [flag]: "yes" }), flag).toMatch(new RegExp(`^${flag}: `));
      expect(odd({ [flag]: 1 }), flag).toMatch(new RegExp(`^${flag}: `));
    }
    // Promo types, when it has any, are a list of names.
    expect(odd({ promo_types: ["prerelease", "universesbeyond"] })).toBe("printing");
    expect(odd({ promo_types: undefined })).toBe("printing");
    expect(odd({ promo_types: "prerelease" })).toMatch(/^promo_types: /);
    expect(odd({ promo_types: [7] })).toMatch(/^promo_types\.0: /);
  });

  it("turns away picture flags the lookup columns can't read", () => {
    // Full art, high-resolution image, textless, oversized and variation are read as
    // true or false.
    for (const flag of ["full_art", "highres_image", "textless", "oversized", "variation"]) {
      expect(odd({ [flag]: true }), flag).toBe("printing");
      expect(odd({ [flag]: undefined }), flag).toBe("printing");
      expect(odd({ [flag]: "yes" }), flag).toMatch(new RegExp(`^${flag}: `));
      expect(odd({ [flag]: 1 }), flag).toMatch(new RegExp(`^${flag}: `));
    }
  });

  it("turns away fields present that the lookup columns can't read", () => {
    // The present-fields column lists each field the printing has; each must be what
    // Scryfall documents, so a field of the wrong kind can't count as present.
    const kinds: [field: string, good: unknown, bad: unknown][] = [
      ["color_indicator", ["U"], "U"],
      ["multiverse_ids", [580317], 580317],
      ["arena_id", 77123, "77123"],
      ["mtgo_id", 94338, "94338"],
      ["cardmarket_id", 581238, "581238"],
      ["resource_id", "d1Wh2nHDtSm", 7],
      ["illustration_id", "7fb3a4c0-d1d8-4d2a-ae1a-fcfdc1b8da57", "illustration"],
      ["flavor_name", "Mechagodzilla", 7],
      ["printed_name", "結晶の巨人", 7],
      ["printed_text", "飛行", 7],
      ["card_back_id", "0aeebaf5-8c7d-4636-9e82-8c27447861f7", "standard"],
      ["attraction_lights", [2, 3, 6], 2],
    ];
    for (const [field, good, bad] of kinds) {
      expect(odd({ [field]: good }), field).toBe("printing");
      expect(odd({ [field]: undefined }), field).toBe("printing");
      expect(odd({ [field]: bad }), field).toMatch(new RegExp(`^${field}: `));
    }
    expect(odd({ multiverse_ids: [] })).toBe("printing");
    expect(odd({ multiverse_ids: ["580317"] })).toMatch(/^multiverse_ids\.0: /);
    expect(odd({ attraction_lights: ["2"] })).toMatch(/^attraction_lights\.0: /);
    expect(odd({ color_indicator: ["blue"] })).toMatch(/^color_indicator\.0: /);
    // Scryfall puts these on a face too.
    const onFaces: [field: string, good: unknown, bad: unknown][] = [
      ["color_indicator", ["U"], "U"],
      ["illustration_id", "7fb3a4c0-d1d8-4d2a-ae1a-fcfdc1b8da57", "illustration"],
      ["artist", "Matt Stewart", 7],
      ["flavor_name", "Mechagodzilla", 7],
      ["printed_name", "結晶の巨人", 7],
      ["printed_text", "飛行", 7],
    ];
    const twoFaces = (face: Record<string, unknown>) => ({
      card_faces: faces({ oracle_text: "", ...face }, { oracle_text: "" }),
    });
    for (const [field, good, bad] of onFaces) {
      expect(odd(twoFaces({ [field]: good })), field).toBe("printing");
      expect(odd(twoFaces({ [field]: bad })), field).toMatch(
        new RegExp(`^card_faces\\.0\\.${field}: `),
      );
    }
  });

  it("turns away legalities or games the lookup columns can't read", () => {
    // The legalities column is Scryfall's object of format and legality, never null.
    expect(odd({ legalities: { modern: "legal", tlr: "banned" } })).toBe("printing");
    expect(odd({ legalities: undefined })).toMatch(/^legalities: /);
    expect(odd({ legalities: ["modern"] })).toMatch(/^legalities: /);
    expect(odd({ legalities: { modern: true } })).toMatch(/^legalities\.modern: /);
    // The games column is Scryfall's list of games, never null.
    expect(odd({ games: ["paper", "arena"] })).toBe("printing");
    expect(odd({ games: undefined })).toMatch(/^games: /);
    expect(odd({ games: "paper" })).toMatch(/^games: /);
  });

  it("lets new, unknown fields through", () => {
    const printing = { ...JSON.parse(line(ids.bolt)), brand_new_field: { anything: true } };
    const result = processPrintingLine(JSON.stringify(printing), 1);
    expect(result.kind).toBe("printing");
    if (result.kind === "printing")
      expect(JSON.parse(result.printing.json).brand_new_field).toEqual({ anything: true });
  });
});

describe("readPrintings", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lcb-printings-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  // `waitMs` holds the reading back before the first printing is asked for, as COPY's
  // start does in the real run (Greptile on #188).
  async function read(lines: string[], waitMs = 0) {
    const path = join(dir, `${Math.random()}.jsonl.gz`);
    await writeFile(path, gzipSync(lines.join("\n") + "\n"));
    const tally = new PrintingTally();
    const printings = [];
    const reading = readPrintings(path, tally);
    if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
    for await (const printing of reading) printings.push(printing);
    return { printings, tally };
  }

  it("starts reading the file only once a printing is asked for, so none is lost", async () => {
    const { printings, tally } = await read(fixtureLines, 200);
    expect(printings).toHaveLength(PAPER_PRINTINGS);
    expect(tally.lines).toBe(18);
  });

  it("streams the sample file and counts what it skipped", async () => {
    const { printings, tally } = await read(fixtureLines);
    expect(printings).toHaveLength(PAPER_PRINTINGS);
    expect(tally.summary()).toEqual({
      lines: 18,
      kept: PAPER_PRINTINGS,
      repeated: 0,
      digitalSkipped: 2,
      withoutTcgplayerProductId: 2,
      oddRecords: [],
    });
  });

  const changed = (id: string, changes: Record<string, unknown>) =>
    JSON.stringify({ ...(JSON.parse(line(id)) as object), ...changes });
  // A fixture printing's line with its keys written in the opposite order, its ID in
  // capitals and `changes` made: the same printing, stored the same, as jsonb keeps no
  // key order and Postgres reads a UUID in either case.
  const respelled = (id: string, changes: Record<string, unknown> = {}) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries({ ...JSON.parse(line(id)), id: id.toUpperCase(), ...changes }).reverse(),
      ),
    );
  const orders = <T>(rest: T[]): T[][] =>
    rest.length <= 1
      ? [rest]
      : rest.flatMap((first, i) =>
          orders(rest.filter((_, j) => j !== i)).map((order) => [first, ...order]),
        );
  // An order of the lines is the order of each printing ID's own lines and the places the
  // IDs take among each other. These orders take every order of each ID's own lines, all IDs
  // at once, every arrangement of the IDs' places, and every line of another ID between any
  // two lines of one ID, each at least once: the reader keeps state between two lines of an
  // ID, so a line in between can change what the second one does. That is 109 of the 720
  // orders of three IDs with two lines each, and 70 for two IDs with three. Each order takes
  // about 3 ms to read, so all 720 took most of a test's 5 s (LCB-249).
  function coveringOrders(lines: string[]): string[][] {
    const owner = lines.map((text) => (JSON.parse(text) as { id: string }).id.toLowerCase());
    const byOwner = (a: number, b: number) => owner.indexOf(owner[a]!) - owner.indexOf(owner[b]!);
    const seen = new Set<string>();
    return orders(lines.map((_, at) => at))
      .filter((order) => {
        const keys = [`places ${order.map((at) => owner[at])}`, `own ${order.toSorted(byOwner)}`];
        order.forEach((first, i) =>
          order.slice(i + 2).forEach((last, k) => {
            if (owner[last] !== owner[first]) return;
            for (const between of order.slice(i + 1, i + 2 + k))
              if (owner[between] !== owner[first]) keys.push(`between ${first} ${between} ${last}`);
          }),
        );
        const fresh = keys.filter((key) => !seen.has(key));
        for (const key of fresh) seen.add(key);
        return fresh.length > 0;
      })
      .map((order) => order.map((at) => lines[at]!));
  }

  // What a reading gives the save and --check, line numbers aside: each line counted
  // once, and what an odd printing ID's lines would store left out.
  async function settled(order: string[]) {
    const { printings, tally } = await read(order);
    const { oddRecords, ...counts } = tally.summary();
    const oddIds = new Set(oddRecords.map((odd) => odd.id));
    expect(counts.lines).toBe(
      counts.kept + counts.digitalSkipped + counts.repeated + oddRecords.length,
    );
    return {
      counts,
      oddIds: oddRecords.map((odd) => odd.id ?? "").sort(),
      staged: printings
        .filter((printing) => !oddIds.has(printing.id))
        .map((printing) => ({ id: printing.id, data: JSON.parse(printing.json) as unknown })),
      digitalPrintings: tally.digitalPrintings,
      digitalKeywords: [...tally.digitalKeywords].sort(),
      setCodes: [...tally.setCodes].sort(),
    };
  }

  // Decision 143.
  it("reads the lines of a repeated printing ID the same in any order", async () => {
    const lines = [
      line(ids.bolt),
      // Prices aren't stored, so this line stores what the one before does.
      changed(ids.bolt, { prices: { usd: "1.00" } }),
      line(ids.split),
      // The same ID as a digital-only printing.
      changed(ids.split, { digital: true }),
      changed(ids.transform, { collector_number: 1 }),
      line(ids.transform),
    ];
    const first = await settled(lines);
    expect(first).toEqual({
      counts: { lines: 6, kept: 1, repeated: 2, digitalSkipped: 0, withoutTcgplayerProductId: 0 },
      oddIds: [ids.split, ids.transform, ids.transform].sort(),
      staged: [{ id: ids.bolt, data: kept(ids.bolt) }],
      digitalPrintings: [],
      digitalKeywords: [],
      setCodes: ["m11"],
    });
    const covering = coveringOrders(lines);
    expect(covering).toHaveLength(109);
    for (const order of covering) expect(await settled(order)).toEqual(first);
  });

  it("reads one printing ID in either letter case, with its keys in any order, as one", async () => {
    const lines = [
      line(ids.bolt),
      respelled(ids.bolt, { prices: { usd: "9.99" } }),
      line(ids.digital),
      respelled(ids.digital, { set_id: "D34EF41F-624E-4BF2-9CEC-7A7325E474C5" }),
      // A digital-only printing and a paper one with an ID never stored.
      syntheticPrinting(1, { digital: true, keywords: ["Unseen"], set: "unlisted" }),
      syntheticPrinting(1, { id: syntheticId(1).toUpperCase() }),
    ];
    const first = await settled(lines);
    expect(first).toEqual({
      counts: { lines: 6, kept: 1, repeated: 3, digitalSkipped: 1, withoutTcgplayerProductId: 0 },
      oddIds: [syntheticId(1)],
      staged: [{ id: ids.bolt, data: kept(ids.bolt) }],
      digitalPrintings: [
        {
          id: ids.digital,
          oracleId: "cbf8d277-35b7-4047-b17e-677a73c874f2",
          set: "yone",
          setId: "d34ef41f-624e-4bf2-9cec-7a7325e474c5",
          variation: false,
        },
      ],
      digitalKeywords: [],
      setCodes: ["m11"],
    });
    for (const order of coveringOrders(lines)) expect(await settled(order)).toEqual(first);
  });

  it("counts nothing from the lines of a printing ID that turns odd, however many it has", async () => {
    const lines = [
      line(ids.transform),
      respelled(ids.transform),
      changed(ids.transform, { keywords: ["Phantom"], set: "unlisted" }),
      line(ids.notInPaper),
      respelled(ids.notInPaper, { variation: true }),
      changed(ids.notInPaper, { keywords: ["Flash", "Phantom"] }),
    ];
    const first = await settled(lines);
    expect(first).toEqual({
      counts: { lines: 6, kept: 0, repeated: 4, digitalSkipped: 0, withoutTcgplayerProductId: 0 },
      oddIds: [ids.notInPaper, ids.transform].sort(),
      staged: [],
      digitalPrintings: [],
      digitalKeywords: [],
      setCodes: [],
    });
    for (const order of coveringOrders(lines)) expect(await settled(order)).toEqual(first);
  });

  // A digital-only printing's keywords are what it stores for kw:, a set of them.
  it("reads a digital-only printing's lines as one when they list its keywords in another order", async () => {
    const keywords = (list: string[]) => changed(ids.notInPaper, { keywords: list });
    const same = await settled([keywords(["Flash", "Ward"]), keywords(["Ward", "Flash", "Ward"])]);
    expect(same).toMatchObject({
      counts: { kept: 0, repeated: 1, digitalSkipped: 1 },
      oddIds: [],
      digitalKeywords: ["Flash", "Ward"],
    });
    const other = await settled([keywords(["Flash", "Ward"]), keywords(["Flash"])]);
    expect(other).toMatchObject({ oddIds: [ids.notInPaper], digitalKeywords: [] });
  });

  // The file deleted or cut short once its first reading is done, before the reading again
  // that a repeated printing ID asks for. With no ID repeated it isn't read again.
  it.each([
    ["deleted", (path: string) => rm(path), /^ENOENT: no such file or directory, open /],
    [
      "cut short",
      async (path: string) => truncate(path, Math.floor((await stat(path)).size / 2)),
      /^unexpected end of file$/,
    ],
  ] as const)(
    "fails the reading when the file is %s before it is read again, and reads it once with no repeated ID",
    async (_, damage, error) => {
      async function readDamaged(lines: string[]) {
        const path = join(dir, `${Math.random()}.jsonl.gz`);
        await writeFile(path, gzipSync(lines.join("\n") + "\n"));
        const reading = readPrintings(path, new PrintingTally());
        const last = JSON.parse(lines.at(-1)!).id as string;
        for await (const printing of reading) if (printing.id === last) await damage(path);
      }
      const unique = [syntheticPrinting(1), line(ids.bolt)];
      await expect(readDamaged(unique)).resolves.toBeUndefined();
      const repeated = [syntheticPrinting(1), syntheticPrinting(1), line(ids.bolt)];
      await expect(readDamaged(repeated)).rejects.toThrow(error);
    },
  );

  it("skips and lists up to 10 odd records, and stops at 11", async () => {
    const bad = (n: number) => Array.from({ length: n }, () => '{"id": 1}');
    const ten = await read([...fixtureLines, ...bad(10)]);
    expect(ten.printings).toHaveLength(PAPER_PRINTINGS);
    expect(ten.tally.oddRecords).toHaveLength(10);
    await expect(read([...fixtureLines, ...bad(11)])).rejects.toThrow(
      /more than 10 odd records, so the format may have changed/,
    );
  });
});
