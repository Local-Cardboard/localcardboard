// Laws the set symbol and rulings imports should keep and don't yet. Each test states the
// right behaviour, so it turns red when the import is fixed. Then drop its `.fails`.
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { cardRulings, setSymbol } from "@/db/schema";
import type { CardFound } from "@localcardboard/contracts";
import {
  drawing,
  fakeRulingsHost,
  fakeSymbolHost,
  noSuchSymbol,
  otherRulings,
  rulingLine,
  setsWithSymbols,
  symbolAddress,
  symbolReply,
  withEmptyImports,
} from "../fake-import-sources";
import { syntheticId } from "../scryfall-fixtures";
import {
  loadPrintings,
  loadSets,
  TWO_CARD_REVERSIBLE_ID,
  twoCardReversibleLine,
} from "../search-fixtures";

const database = withEmptyImports();

const CARD = syntheticId(900);

async function storedRulings(oracleId: string): Promise<string[]> {
  const [row] = await database.db
    .select({ rulings: cardRulings.rulings })
    .from(cardRulings)
    .where(sql`${cardRulings.oracleId} = ${oracleId}::uuid`);
  return (row?.rulings ?? []).map(({ text }) => text);
}

const storedSymbols = () =>
  database.db.select({ name: setSymbol.name, svg: setSymbol.svg }).from(setSymbol);

describe("the set symbol import", () => {
  // Every run starts from the first name and stops after ten problems.
  it.fails("gets each symbol it can, however many before it keep failing", async () => {
    const gone = Array.from({ length: 10 }, (_, i) => `a${i}`);
    await loadSets(database, setsWithSymbols([...gone, "neo"].map(symbolAddress)));
    const { load } = fakeSymbolHost(database.db, (name) =>
      name === "neo" ? symbolReply(drawing("M0 0h9v9z")) : noSuchSymbol(),
    );
    for (let night = 1; night <= 3; night++) await load();
    expect((await storedSymbols()).map(({ name }) => name)).toEqual(["neo"]);
  });

  // It looks for "<svg" anywhere in the text and for nothing else.
  it.fails("keeps its good copy when --force gets a drawing cut short", async () => {
    await loadSets(database, setsWithSymbols([symbolAddress("neo")]));
    const good = drawing("M0 0h9v9z");
    await fakeSymbolHost(database.db, () => symbolReply(good)).load();
    await fakeSymbolHost(database.db, () => symbolReply(good.slice(0, 50))).load(true);
    expect(await storedSymbols()).toEqual([{ name: "neo", svg: good }]);
  });

  it.fails("refuses a web page sent as an SVG", async () => {
    await loadSets(database, setsWithSymbols([symbolAddress("neo")]));
    const page = "<html><!-- <svg > --><body>Down for maintenance</body></html>";
    await fakeSymbolHost(database.db, () => symbolReply(page)).load();
    expect(await storedSymbols()).toEqual([]);
  });
});

describe("the rulings import", () => {
  it.fails("lists a ruling once when the file repeats its line", async () => {
    const line = rulingLine(CARD, "Once.");
    await fakeRulingsHost(database.db).load(1, [line, line]);
    expect(await storedRulings(CARD)).toEqual(["Once."]);
  });

  // Every import that compares file dates does this.
  it.fails("loads the next real file after one dated ahead of time", async () => {
    const { load } = fakeRulingsHost(database.db);
    await load(36_500, otherRulings());
    await load(2, [...otherRulings(), rulingLine(CARD, "New.")]);
    expect(await storedRulings(CARD)).toEqual(["New."]);
  });

  // JSON allows both characters inside a string, and Node's readline ends a line at each.
  // Every import that reads a file by lines does this.
  it.fails("reads a ruling that holds a line or paragraph separator", async () => {
    const line = rulingLine(CARD, "One.\u2028Two.\u2029Three.");
    expect(await fakeRulingsHost(database.db).check([line, ...otherRulings(1)])).toMatchObject({
      rulings: 2,
      oddRecords: [],
    });
  });
});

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
