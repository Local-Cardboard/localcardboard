// A law the card route should keep and doesn't yet. The test states the right behaviour, so it
// turns red when someone fixes it. Then drop its `.fails`.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import type { CardFound } from "@localcardboard/contracts";
import { openTestDatabase, resetScryfall, type TestDatabase } from "../db";
import { syntheticPrinting } from "../scryfall-fixtures";
import { loadPrintings } from "../search-fixtures";

describe("with a card database", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await openTestDatabase();
  });
  beforeEach(() => resetScryfall(database));
  afterAll(async () => {
    await resetScryfall(database);
    await database.close();
  });

  // The website takes the picture of the printing it opened from its details, and the others'
  // from the list. The list looks at the first face alone.
  it.fails("shows the same picture for a printing in its details and in the list", async () => {
    const BOLT = "4457ed35-7c10-48c8-9776-456485fdf070";
    const { image_uris, ...rest } = JSON.parse(syntheticPrinting(1)) as { image_uris: unknown };
    const face = { object: "card_face", mana_cost: "", type_line: "Instant", oracle_text: "" };
    const card_faces = [
      { ...face, name: "Front" },
      { ...face, name: "Back", image_uris },
    ];
    await loadPrintings(database, [
      JSON.stringify({ ...rest, layout: "transform", name: "Front // Back", card_faces }),
    ]);
    const request = new Request(`http://localhost/api/cards/${BOLT}`);
    const { response } = await answerCard(database.db, request, { cardKey: BOLT });
    const { printing, printings } = (await response.json()) as CardFound;
    expect(printings[0]!.thumbnail).toBe(printing.images[0]?.urls.thumb ?? null);
  });
});
