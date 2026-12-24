import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CARD_NAME_INDEX_VERSION,
  cardName,
  rebuildCardNameIndex,
  refreshCardNames,
} from "@/db/card-names";
import { connectForImport } from "@/db/client";
import {
  cardNameIndex,
  cardNameMwkey,
  cardNameVkey,
  cardNameVocab,
  cardPrinting,
} from "@/db/schema";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { KEY_KIND, ROW_KIND, suggestKey, type KeyKind } from "@/lib/search/suggest-keys";
import { hasRealPostgres, openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { editedLine, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { fakeScryfall, syntheticId } from "./scryfall-fixtures";

// card_name, the names card-name autocomplete matches: built by the Scryfall import from
// the shown printings, extras left out.
let database: TestDatabase;

beforeAll(async () => (database = await openTestDatabase()));
beforeEach(() => resetScryfall(database));
afterAll(() => database.close());

const lineNamed = (name: string) => {
  const found = suggestCardLines.filter((line) => JSON.parse(line).name === name);
  if (found.length !== 1) throw new Error(`${found.length} test cards named ${name}`);
  return found[0]!;
};

const sets = suggestSetLines.map((line) => JSON.parse(line) as Record<string, unknown>);

// A card Commander and Vintage both ban, unranked, like an ante card.
const anteCard = editedLine(lineNamed("Dockside Extortionist"), 1, {
  oracle_id: syntheticId(2),
  name: "Contract from Below",
  legalities: { commander: "banned", vintage: "banned" },
});

// A reversible card whose first side is a two-faced card, so its name holds three faces.
const threeFaced = editedLine(lineNamed("Lightning Bolt"), 3, {
  oracle_id: syntheticId(4),
  name: "Marang River Regent // Coil and Catch // Marang River Regent",
  edhrec_rank: 3120,
});

const godzillaBolt = editedLine(lineNamed("Lightning Bolt"), 7, {
  flavor_name: "Godzilla, King of the Monsters",
});
const rickRing = editedLine(lineNamed("Sol Ring"), 8, { printed_name: "Rick, Steadfast Leader" });
const solRingAgain = editedLine(lineNamed("Sol Ring"), 9, { printed_name: "Sol Ring" });
const japaneseRing = editedLine(lineNamed("Sol Ring"), 10, {
  lang: "ja",
  printed_name: "太陽の指輪",
  flavor_name: "太陽の指輪",
});

const boltReprint = editedLine(lineNamed("Lightning Bolt"), 11, { set: "2xm" });
const gameChanger = editedLine(lineNamed("Dockside Extortionist"), 12, { game_changer: true });

// EDHREC ranks no basic land.
const basicLand = (n: number, name: string, typeLine: string) =>
  editedLine(lineNamed("Lightning Bolt"), n, {
    oracle_id: syntheticId(n + 1),
    name,
    type_line: typeLine,
    edhrec_rank: undefined,
  });
const island = basicLand(13, "Island", "Basic Land — Island");
const snowIsland = basicLand(15, "Snow-Covered Island", "Basic Snow Land — Island");

const printings = [
  ...[
    "Sol Ring",
    "Sol Ring // Sol Ring",
    "Lightning Bolt",
    "Emeritus of Conflict // Lightning Bolt",
  ],
  ...["Fire // Ice", "Delver of Secrets // Insectile Aberration", "Dockside Extortionist"],
  // A token, an emblem, a plane, Jumpstart's front card, and a card with a content warning.
  ...["Treasure", "Ajani Steadfast Emblem", "Agyrem", "Lightning", "Crusade"],
].map(lineNamed);

function importRun(fake: ReturnType<typeof fakeScryfall>, allowMissing = false) {
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  return importScryfall({ db: database.db, client, allowMissing });
}

// The next night's file, a day newer, with these printings.
function nextFile(fake: ReturnType<typeof fakeScryfall>, lines: string[]) {
  const next = new Date(Date.parse(fake.state.updatedAt) + 24 * 60 * 60 * 1000);
  Object.assign(fake.state, { lines, updatedAt: next.toISOString().replace("Z", "+00:00") });
  return fake;
}

async function load(lines: string[]) {
  const fake = fakeScryfall({ lines, sets, symbols: [] });
  const outcome = await importRun(fake);
  if (outcome.status !== "succeeded") throw new Error(`import ${outcome.status}`);
  return fake;
}

interface NameRow {
  name: string;
  face: string;
  prior: number | null;
}

const nameRows = () =>
  database.rows<NameRow>(
    sql`SELECT ${cardName.name}, ${cardName.face}, ${cardName.prior} FROM ${cardName}
      ORDER BY ${cardName.name}, ${cardName.face}`,
  );

const faces = async () => (await nameRows()).map(({ name, face }) => `${name}: ${face}`);

interface IndexedName {
  rowId: number;
  name: string;
  face: string;
  rowKind: number;
  prior: number | null;
  sets: number;
  gameChanger: boolean;
  indexVersion: number;
}

const indexed = () => {
  const { rowId, name, face, rowKind, prior, sets, gameChanger, indexVersion } = cardNameIndex;
  return database.rows<IndexedName>(
    sql`SELECT ${rowId} AS "rowId", ${name}, ${face}, ${rowKind} AS "rowKind", ${prior}, ${sets},
      ${gameChanger} AS "gameChanger", ${indexVersion} AS "indexVersion"
      FROM ${cardNameIndex} ORDER BY ${cardNameIndex.namedRank}`,
  );
};

const indexedCard = async (name: string) => {
  const found = (await indexed()).filter((row) => row.name === name && row.face === name);
  if (found.length !== 1) throw new Error(`${found.length} index rows of ${name}`);
  return found[0]!;
};

const keyed = async (
  table: typeof cardNameVkey | typeof cardNameMwkey,
  kind: KeyKind,
  text: string,
) => {
  const list = "wordIds" in table ? table.wordIds : table.rowIds;
  const found = await database.rows<{ ids: number[] }>(
    sql`SELECT ${list} AS ids FROM ${table} WHERE ${table.k} = ${suggestKey(kind, text)}::bigint`,
  );
  return found.map(({ ids }) => ids);
};

const wordId = async (word: string) => {
  const found = await database.rows<{ id: number }>(
    sql`SELECT ${cardNameVocab.wordId} AS id FROM ${cardNameVocab} WHERE ${cardNameVocab.word} = ${word}`,
  );
  return found[0]?.id;
};

const rowsHolding = async (letters: string) => {
  const found = await database.rows<{ ids: number[] }>(
    sql`SELECT array_agg(${cardNameIndex.rowId} ORDER BY ${cardNameIndex.namedRank}) AS ids
      FROM ${cardNameIndex} WHERE strpos(${cardNameIndex.folded}, ${letters}) > 0`,
  );
  return found[0]?.ids;
};

describe("card_name", () => {
  it("holds each face's name and a two-faced card's whole name, of shown printings, extras and content warnings left out", async () => {
    await load([...printings, anteCard, threeFaced]);
    expect(await faces()).toEqual([
      "Contract from Below: Contract from Below",
      "Delver of Secrets // Insectile Aberration: Delver of Secrets",
      "Delver of Secrets // Insectile Aberration: Delver of Secrets // Insectile Aberration",
      "Delver of Secrets // Insectile Aberration: Insectile Aberration",
      "Dockside Extortionist: Dockside Extortionist",
      "Emeritus of Conflict // Lightning Bolt: Emeritus of Conflict",
      "Emeritus of Conflict // Lightning Bolt: Emeritus of Conflict // Lightning Bolt",
      "Emeritus of Conflict // Lightning Bolt: Lightning Bolt",
      "Fire // Ice: Fire",
      "Fire // Ice: Fire // Ice",
      "Fire // Ice: Ice",
      "Lightning Bolt: Lightning Bolt",
      "Marang River Regent // Coil and Catch: Coil and Catch",
      "Marang River Regent // Coil and Catch: Marang River Regent",
      "Marang River Regent // Coil and Catch: Marang River Regent // Coil and Catch",
      "Sol Ring: Sol Ring",
    ]);
  });

  it("names a reversible card repeating its card's name as the card, each face once (LOC-80)", async () => {
    await load([lineNamed("Sol Ring // Sol Ring")]);
    expect(await faces()).toEqual(["Sol Ring: Sol Ring"]);
  });

  it("folds each face as a name word folds it, and keeps its words apart", async () => {
    await load([lineNamed("Delver of Secrets // Insectile Aberration")]);
    const rows = await database.rows<{ face: string; folded: string; spaced: string }>(
      sql`SELECT ${cardName.face}, ${cardName.folded}, ${cardName.spaced} FROM ${cardName}
        ORDER BY ${cardName.face}`,
    );
    expect(rows).toEqual([
      { face: "Delver of Secrets", folded: "delverofsecrets", spaced: "delver of secrets" },
      {
        face: "Delver of Secrets // Insectile Aberration",
        folded: "delverofsecretsinsectileaberration",
        spaced: "delver of secrets insectile aberration",
      },
      {
        face: "Insectile Aberration",
        folded: "insectileaberration",
        spaced: "insectile aberration",
      },
    ]);
  });

  it("reads ø, þ, ß, œ and the other letters a typed name word reads as others so (LOC-84)", async () => {
    await load([editedLine(lineNamed("Lightning Bolt"), 6, { name: "Bjørn, Þe Straße Phœnix" })]);
    const rows = await database.rows<{ folded: string; spaced: string }>(
      sql`SELECT ${cardName.folded}, ${cardName.spaced} FROM ${cardName}`,
    );
    expect(rows).toEqual([
      { folded: "bjornthestrassephoenix", spaced: "bjorn the strasse phoenix" },
    ]);
  });

  it("ranks a card by its best EDHREC rank, a card Commander bans for its strength first, and one Vintage bans too not at all", async () => {
    const bolt = lineNamed("Lightning Bolt");
    const lessPopular = editedLine(bolt, 5, { edhrec_rank: 90000 });
    await load([bolt, lessPopular, lineNamed("Dockside Extortionist"), anteCard]);
    const priors = Object.fromEntries((await nameRows()).map(({ face, prior }) => [face, prior]));
    expect(priors).toEqual({
      "Lightning Bolt": (JSON.parse(bolt) as { edhrec_rank: number }).edhrec_rank,
      "Dockside Extortionist": 0,
      "Contract from Below": null,
    });
  });

  it("follows each Scryfall import: a new card's names come in, a missing printing's card goes", async () => {
    const fake = await load(printings);
    expect(await faces()).toContain("Sol Ring: Sol Ring");
    const withoutSolRing = printings.filter(
      (line) => !JSON.parse(line).name.startsWith("Sol Ring"),
    );
    const outcome = await importRun(nextFile(fake, [...withoutSolRing, anteCard]), true);
    expect(outcome.status).toBe("succeeded");
    const after = await faces();
    expect(after).toContain("Contract from Below: Contract from Below");
    expect(after.filter((row) => row.startsWith("Sol Ring"))).toEqual([]);
    const index = await indexed();
    expect(index.map(({ name, face }) => `${name}: ${face}`).sort()).toEqual(after);
  });

  it("follows a set's type, which alone can make a printing an extra", async () => {
    const fake = await load([lineNamed("Lightning Bolt")]);
    const bolt = JSON.parse(lineNamed("Lightning Bolt")) as { set: string };
    const asTokens = sets.map((set) =>
      set.code === bolt.set ? { ...set, set_type: "token" } : set,
    );
    // The card file is unchanged, so its printings are left alone; the sets still change.
    Object.assign(fake.state, { sets: asTokens });
    expect((await importRun(fake)).status).toBe("unchanged");
    expect(await faces()).toEqual([]);
    expect(await indexed()).toEqual([]);
  });

  it("fails the import, changing nothing, when it can't be refreshed", async () => {
    const fake = await load(printings);
    const before = await faces();
    const indexBefore = await indexed();
    const index = sql.identifier("card_name_card_key_face_idx");
    // Without its unique key the view can't be refreshed concurrently.
    await database.rows(sql`DROP INDEX ${index}`);
    try {
      const outcome = await importRun(nextFile(fake, [...printings, anteCard]));
      expect(outcome).toMatchObject({ status: "failed" });
      const count = await database.rows<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM ${cardPrinting}`,
      );
      expect(count).toEqual([{ n: printings.length }]);
      expect(await faces()).toEqual(before);
      expect(await indexed()).toEqual(indexBefore);
    } finally {
      await database.rows(
        sql`CREATE UNIQUE INDEX ${index} ON ${cardName} (${sql.identifier("card_key")}, ${sql.identifier("face")})`,
      );
    }
  });

  // drizzle-kit builds the view again whenever its definition changes, which drops its
  // indexes: a migration changing it must make them again (drizzle/*_card_name_indexes).
  it("keeps the unique key the import's concurrent refresh needs and its trigram indexes", async () => {
    const indexes = await database.rows<{ indexdef: string }>(
      sql`SELECT indexdef FROM pg_indexes WHERE tablename = 'card_name' ORDER BY indexname`,
    );
    expect(indexes.map(({ indexdef }) => indexdef.replace(/public\./g, ""))).toEqual([
      "CREATE UNIQUE INDEX card_name_card_key_face_idx ON card_name USING btree (card_key, face)",
      "CREATE INDEX card_name_folded_trgm_idx ON card_name USING gin (folded gin_trgm_ops)",
      "CREATE INDEX card_name_spaced_trgm_idx ON card_name USING gin (spaced gin_trgm_ops)",
    ]);
  });
});

describe("card_name_index", () => {
  it.runIf(hasRealPostgres)(
    "lets suggestions read the old index while the new one is uncommitted",
    async () => {
      await database.db.transaction(async (tx) => {
        await rebuildCardNameIndex(tx);
        // Take the locks a reader needs, without waiting on the import.
        await connectForImport().withSession((reader) =>
          reader.transaction((read) =>
            read.execute(sql`LOCK TABLE card_name_index, card_name_vocab, card_name_vkey, card_name_mwkey
          IN ACCESS SHARE MODE NOWAIT`),
          ),
        );
      });
    },
  );

  // Autovacuum can measure the printings while an import is still storing them, and then counts
  // none. With nested loops, Postgres would group all the printings again for each name.
  it.runIf(hasRealPostgres)(
    "takes no longer to build when Postgres thinks there are no printings",
    async () => {
      const bolt = lineNamed("Lightning Bolt");
      const lines = Array.from({ length: 2_400 }, (_, n) =>
        editedLine(bolt, 9000 + n, { oracle_id: syntheticId(9000 + n), name: `Sol Wyrm ${n}` }),
      );
      await database.db.transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO ${cardPrinting} (data)
          SELECT jsonb_array_elements(${`[${lines.join(",")}]`}::text::jsonb)`);
        await connectForImport().withSession((other) =>
          other.execute(sql`ANALYZE ${cardPrinting}`),
        );
        await tx.execute(sql`REFRESH MATERIALIZED VIEW ${cardName}`);
        // Building it takes about 0.15 s, or 8 s with nested loops.
        await tx.execute(sql`SET LOCAL statement_timeout = '3s'`);
        await rebuildCardNameIndex(tx);
      });
      expect(await indexed()).toHaveLength(lines.length);
    },
    30_000,
  );

  it("holds each card_name row, then each card's other printed names", async () => {
    await load([...printings, godzillaBolt, rickRing, solRingAgain, japaneseRing]);
    const index = await indexed();
    const cardRows = index.filter(({ rowKind }) => rowKind < ROW_KIND.flavorName);
    expect(cardRows.map(({ name, face }) => `${name}: ${face}`).sort()).toEqual(await faces());
    expect(index.filter(({ rowKind }) => rowKind >= ROW_KIND.flavorName)).toEqual([
      expect.objectContaining({
        name: "Sol Ring",
        face: "Rick, Steadfast Leader",
        rowKind: ROW_KIND.printedName,
        prior: 1,
      }),
      expect.objectContaining({
        name: "Lightning Bolt",
        face: "Godzilla, King of the Monsters",
        rowKind: ROW_KIND.flavorName,
        prior: (JSON.parse(lineNamed("Lightning Bolt")) as { edhrec_rank: number }).edhrec_rank,
      }),
    ]);
    expect(new Set(index.map(({ indexVersion }) => indexVersion))).toEqual(
      new Set([CARD_NAME_INDEX_VERSION]),
    );
    expect(index.map(({ rowId }) => rowId).sort((a, b) => a - b)).toEqual(
      index.map((_, rowId) => rowId),
    );
  });

  it("ranks the basic lands EDHREC leaves unranked, and counts each card's sets and game changers", async () => {
    await load([...printings, boltReprint, gameChanger, island, snowIsland]);
    expect(await indexedCard("Island")).toMatchObject({ prior: 5, sets: 1 });
    expect(await indexedCard("Snow-Covered Island")).toMatchObject({ prior: 150 });
    expect(await indexedCard("Lightning Bolt")).toMatchObject({ sets: 2, gameChanger: false });
    expect(await indexedCard("Dockside Extortionist")).toMatchObject({ gameChanger: true });
    const first = (await indexed()).slice(0, 3);
    expect(first.map(({ face, prior }) => [face, prior])).toEqual([
      ["Dockside Extortionist", 0],
      ["Sol Ring", 1],
      ["Island", 5],
    ]);
  });

  it("lists each word's rows and keys it and each name, so a misspelling finds them", async () => {
    await load([...printings, godzillaBolt, island, lineNamed("Jace, the Mind Sculptor")]);
    const vocab = await database.rows<{ word: string; docFreq: number; rowIds: number[] }>(
      sql`SELECT ${cardNameVocab.word}, ${cardNameVocab.docFreq} AS "docFreq",
        ${cardNameVocab.firstCount} AS "firstCount", ${cardNameVocab.firstMinPrior} AS "firstMinPrior",
        ${cardNameVocab.rowIds} AS "rowIds"
        FROM ${cardNameVocab} ORDER BY ${cardNameVocab.wordId}`,
    );
    const words = vocab.map(({ word }) => word);
    expect(words).toEqual([...words].sort());
    expect(vocab.find(({ word }) => word === "bolt")).toEqual({
      word: "bolt",
      docFreq: 3,
      firstCount: 0,
      firstMinPrior: 65535,
      rowIds: await rowsHolding("bolt"),
    });
    expect(vocab.find(({ word }) => word === "island")).toMatchObject({
      firstCount: 1,
      firstMinPrior: 5,
    });
    expect(vocab.find(({ word }) => word === "godzilla")).toMatchObject({
      firstCount: 1,
      firstMinPrior: 10_000,
    });

    expect(await keyed(cardNameVkey, KEY_KIND.wordDelete, "islnd")).toEqual([
      [await wordId("island")],
    ]);
    expect(await keyed(cardNameVkey, KEY_KIND.wordDelete, "ing")).toEqual([
      [await wordId("king"), await wordId("ring")],
    ]);
    expect(await keyed(cardNameMwkey, KEY_KIND.trigram, "bol")).toEqual([await rowsHolding("bol")]);
    const jace = (await indexedCard("Jace, the Mind Sculptor")).rowId;
    expect(await keyed(cardNameMwkey, KEY_KIND.acronym, "jtms")).toEqual([[jace]]);
    const solRing = (await indexedCard("Sol Ring")).rowId;
    expect(await keyed(cardNameMwkey, KEY_KIND.nameDelete, "slring")).toEqual([[solRing]]);
  });

  // The shape check now turns null faces away, but a printing stored before it did may
  // still hold them.
  it("ignores a stored printing whose card_faces field is JSON null", async () => {
    await load([lineNamed("Lightning Bolt")]);
    await database.rows(
      sql`UPDATE ${cardPrinting} SET data = jsonb_set(data, '{card_faces}', 'null'::jsonb)`,
    );
    await refreshCardNames(database.db);
    expect((await indexed()).map(({ face }) => face)).toEqual(["Lightning Bolt"]);
  });

  it("fails the import, changing nothing, when the index can't be written", async () => {
    const fake = await load(printings);
    const before = { names: await faces(), index: await indexed() };
    const keys = () =>
      database.rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${cardNameMwkey}`);
    const keysBefore = await keys();
    const check = sql.identifier("test_unwritable");
    await database.rows(
      sql`ALTER TABLE ${cardNameMwkey} ADD CONSTRAINT ${check} CHECK (false) NOT VALID`,
    );
    try {
      const outcome = await importRun(nextFile(fake, [...printings, anteCard]));
      expect(outcome).toMatchObject({ status: "failed" });
      expect(await faces()).toEqual(before.names);
      expect(await indexed()).toEqual(before.index);
      expect(await keys()).toEqual(keysBefore);
    } finally {
      await database.rows(sql`ALTER TABLE ${cardNameMwkey} DROP CONSTRAINT ${check}`);
    }
  });
});
