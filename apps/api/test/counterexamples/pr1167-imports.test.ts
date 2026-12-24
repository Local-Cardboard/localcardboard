// A law of a card's rulings that doesn't hold yet. The test states the right behaviour, so it
// turns red once it does. Then drop its `.fails`.
import { describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import type { CardFound } from "@localcardboard/contracts";
import { fakeRulingsHost, rulingLine, withEmptyImports } from "../fake-import-sources";
import { loadPrintings, TWO_CARD_REVERSIBLE_ID, twoCardReversibleLine } from "../search-fixtures";

const database = withEmptyImports();

describe("a card's rulings", () => {
  // Its key is its own ID, which no ruling has. No real printing is one (Nov 4, 2026).
  it.fails("include those of both sides of a reversible printing of two cards", async () => {
    await loadPrintings(database, [twoCardReversibleLine()]);
    const cardKey = TWO_CARD_REVERSIBLE_ID;
    const openCard = async () => {
      const request = new Request(`http://localhost/api/cards/${cardKey}`);
      const { response } = await answerCard(database.db, request, { cardKey });
      return (await response.json()) as CardFound;
    };
    const sides = (await openCard()).faces.map((face) => face.oracleId!);
    await fakeRulingsHost(database.db).load(
      1,
      sides.map((side) => rulingLine(side, side)),
    );
    const { rulings } = await openCard();
    expect(rulings.map(({ text }) => text).toSorted()).toEqual(sides.toSorted());
  });
});
