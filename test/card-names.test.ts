import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { cardName } from "@/db/card-names";
import { cardPrinting } from "@/db/schema";
import { createHttpClient } from "@/lib/http-client";
import { importScryfall } from "@/lib/scryfall/import";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { editedLine, suggestCardLines, suggestSetLines } from "./search-fixtures";
import { fakeScryfall, syntheticId } from "./scryfall-fixtures";

// card_name, the names card-name autocomplete matches: built by the Scryfall import from
// the shown printings, extras left out.
let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
});

afterAll(async () => {
  await database.close();
});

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

const printings = [
  "Sol Ring",
  "Sol Ring // Sol Ring",
  "Lightning Bolt",
  "Emeritus of Conflict // Lightning Bolt",
  "Fire // Ice",
  "Delver of Secrets // Insectile Aberration",
  "Dockside Extortionist",
  // A token, an emblem, a plane, Jumpstart's front card, and a card with a content warning.
  "Treasure",
  "Ajani Steadfast Emblem",
  "Agyrem",
  "Lightning",
  "Crusade",
].map(lineNamed);

function importRun(fake: ReturnType<typeof fakeScryfall>, allowMissing = false) {
  const client = createHttpClient({
    fetch: fake.fetch,
    sleep: async () => {},
  });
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
  });

  it("fails the import, changing nothing, when it can't be refreshed", async () => {
    const fake = await load(printings);
    const before = await faces();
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
