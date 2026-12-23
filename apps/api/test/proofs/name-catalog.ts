import { resetScryfall, type TestDatabase } from "../db";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "../search-fixtures";
import { syntheticId } from "../scryfall-fixtures";

// A made-up card: its name, its EDHREC rank and the other names its printings go by.
// A name with " // " in it makes a card with two faces.
export interface NamedCard {
  name: string;
  rank?: number;
  otherNames?: string[];
}

interface CardLine {
  name: string;
  layout: string;
  card_faces: Record<string, unknown>[];
}

const oneFaced = suggestCardLines[0]!;
const twoFaced = suggestCardLines.find(
  (line) => (JSON.parse(line) as CardLine).layout === "split",
)!;

/** Replaces the database's cards with these, by running the Scryfall import on them. */
export async function importNamedCards(database: TestDatabase, cards: NamedCard[]): Promise<void> {
  let printing = 0;
  const lines = cards.flatMap(({ name, rank, otherNames = [] }, card) => {
    const faces = name.split(" // ");
    const base = faces.length > 1 ? twoFaced : oneFaced;
    const written = (JSON.parse(base) as CardLine).card_faces;
    return [undefined, ...otherNames].map((flavorName) =>
      editedLine(base, ++printing, {
        oracle_id: syntheticId(1_000_000 + card),
        name,
        edhrec_rank: rank,
        flavor_name: flavorName,
        ...(faces.length > 1 && {
          card_faces: faces.map((face, i) => ({ ...written[i], name: face })),
        }),
      }),
    );
  });
  await resetScryfall(database);
  await importSnapshot(database, { sets: suggestSetLines, printings: lines });
}
