import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { answerCard } from "@/db/card-endpoint";
import { refreshCardNames } from "@/db/card-names";
import { search } from "@/db/search/engine";
import { loadShops } from "@/db/shops";
import { checkDeck } from "@/lib/deck/check";
import { isTestArgv } from "@/tools/card-database-tests.mjs";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  TABLES_REPLY,
  verified,
  withSilentDaemon,
  type RunningDaemon,
} from "../search-daemon-fixture";
import {
  criteriaLines,
  historyLines,
  historySetLines,
  idIn,
  layoutLines,
  loadPrintings,
  loadSets,
  loadStock,
  suggestSetLines,
  testShops,
} from "../search-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

// Laws between two parts of the code that don't hold today, each on an input the code
// accepts. A test here goes red once its law holds: make it a plain `it` then, and move it
// beside the tests of the code it covers.

const gate = daemonTestGate("test/counterexamples/cross.test.ts");

// One card with two printings. tdm 381 is reversible, and its own name is longer.
const REGENT = "Bloomvine Regent // Claim Territory";
const plainRegent = idIn(layoutLines, REGENT);
const reversibleRegent = idIn(layoutLines, `${REGENT} // Bloomvine Regent`);
const boltKey = "4457ed35-7c10-48c8-9776-456485fdf070";

const inSet = (code: string, lines: string[]) =>
  lines.filter((line) => (JSON.parse(line) as { set?: string }).set === code);
const withCode = (code: string, lines: string[]) =>
  lines.filter((line) => (JSON.parse(line) as { code: string }).code === code);

describe.skipIf(gate.skip)("two parts of the site", () => {
  let database: TestDatabase;
  let running: RunningDaemon;
  let generation: string;

  beforeAll(async () => {
    const binary = gate.requireBinary();
    database = await openTestDatabase();
    await resetShops(database);
    await loadShops(database.db, testShops);
    await resetScryfall(database);
    await loadSets(database, [
      ...withCode("iko", suggestSetLines),
      ...withCode("cei", historySetLines),
    ]);
    await loadPrintings(database, [
      syntheticPrinting(1),
      ...layoutLines.filter((line) => line.includes(REGENT)),
      ...inSet("iko", criteriaLines),
      ...inSet("cei", historyLines),
    ]);
    await refreshCardNames(database.db);
    const shopPrice = "2.00";
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: reversibleRegent, finish: "foil", shopPrice },
    ]);
    running = await startSearchDaemon(binary, "lcb-counterexamples-");
    generation = running.checkedGeneration();
  });

  afterAll(async () => {
    try {
      await running?.stop();
    } finally {
      await closeDaemonDatabase(database);
    }
  });

  beforeEach(async () => {
    await verified(database, generation);
    vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    return () => vi.unstubAllEnvs();
  });

  async function find(text: string) {
    const found = await search(database.db, { text });
    if (!found.ok) throw new Error(found.message);
    return found.cards;
  }

  async function page(key: string, query = "") {
    const request = new Request(`http://localhost/api/cards/${key}${query}`);
    return (await answerCard(database.db, request, { cardKey: key })).response;
  }

  // An exact name is compared with each printing's own name, so it leaves out tdm 381. The
  // deck check and the card page take every printing with the card's key. Nobody has settled
  // whether ! should find both: check what Scryfall answers first.
  describe("a card with a printing under a longer name", () => {
    it("is found with both printings by its front face's name", async () => {
      const [card] = await find('!"Bloomvine Regent"');
      expect(card!.printing.scryfallId).toBe(reversibleRegent);
      expect(card!.shops).toMatchObject([{ slug: "test-downtown", lowestShopPrice: "2.00" }]);
    });

    it.fails("has the same shops and prices in a deck check as in a search for its name", async () => {
      const checked = await checkDeck(database.db, {
        source: { kind: "paste" },
        entries: [{ section: "main", quantity: 1, name: REGENT }],
        leftOut: [],
      });
      if (!checked.ok) throw new Error(checked.refusal);
      const covering = checked.cover.shops.flatMap(({ shop, needs }) =>
        needs[0]!.lines.map((line) => [shop.slug, line.shopPriceCents]),
      );
      const [card] = await find(`!"${REGENT}" include:extras include:unstocked`);
      const shown = card!.shops.map((shop) => [shop.slug, Number(shop.lowestShopPrice) * 100]);
      expect(shown).toEqual(covering);
    });

    it.fails("has the same picture first on its page as in a search for its name", async () => {
      const [card] = await find(`!"${REGENT}" include:extras include:unstocked`);
      const { printings } = (await (await page(card!.cardKey)).json()) as {
        printings: { scryfallId: string }[];
      };
      expect(printings.map(({ scryfallId }) => scryfallId).toSorted()).toEqual(
        [plainRegent, reversibleRegent].toSorted(),
      );
      expect(card!.printing.scryfallId).toBe(printings[0]!.scryfallId);
    });
  });

  // Postgres lowers İ to i. JavaScript makes it an i and a combining dot, and the site lowers
  // a set code with it before it asks the daemon.
  describe("a set code typed with a Turkish capital I", () => {
    const names = async (text: string) => {
      const cards = await find(`${text} include:unstocked`);
      return cards.map(({ name }) => name);
    };
    const SEARCHES = [
      ["the set's cards", "s:İKO", "Crystalline Giant"],
      // The name finds the card, and the set code only decides whether an extra shows.
      ["the set's extras", '!"Shivan Dragon" or s:CEİ', "Shivan Dragon"],
    ];

    it.each(SEARCHES)(
      "shows %s in Postgres, and in the daemon with a plain I",
      async (_, text, name) => {
        expect(await names(text!.replace("İ", "I"))).toEqual([name]);
        vi.stubEnv("LCB_SEARCH_SOCKET", "");
        expect(await names(text!)).toEqual([name]);
      },
    );

    it.fails.each(SEARCHES)("shows %s in the daemon", async (_, text, name) => {
      expect(await names(text!)).toEqual([name]);
    });
  });

  // deploy/dev/sync.sh restarts the API on the new release and only then runs search.sh, which
  // stops the old daemon. Until then the new API reads the old daemon's replies, and nothing in
  // them says which release wrote them. No release has moved a part of a row yet.
  describe("a search daemon from another release", () => {
    const AS_NOW = [boltKey, 1, "Lightning Bolt", syntheticId(1), "m11", "s1", "2010-07-16", 0];
    const MOVED = [boltKey, 1, syntheticId(1), "m11", "Lightning Bolt", "s1", "2010-07-16", 0];

    async function namesFrom(row: unknown[]) {
      await verified(database, TABLES_REPLY.generation);
      const reply = { total: 1, leftOut: 0, rows: [row], images: [null], areaShops: [] };
      let names: string[] = [];
      await withSilentDaemon(
        TABLES_REPLY,
        async () => {
          names = (await find("lightning bolt include:unstocked")).map(({ name }) => name);
        },
        { search: reply },
      );
      return names;
    }

    it("is read when its rows are as this release writes them", async () => {
      expect(await namesFrom(AS_NOW)).toEqual(["Lightning Bolt"]);
    });

    it.fails("is never read as this release's", async () => {
      vi.stubEnv("LCB_SEARCH_FALLBACK", "postgres");
      expect(await namesFrom(MOVED)).toEqual(["Lightning Bolt"]);
    });
  });

  // contract.ts calls every Scryfall ID a lowercase UUID.
  describe("the printing ID in a refused card page", () => {
    it.fails("is in lower case, whatever case was asked for", async () => {
      const missing = "ABCDEF00-0000-4000-8000-0000000000AB";
      const response = await page(boltKey, `?printing=${missing}`);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ requestedPrintingId: missing.toLowerCase() });
    });
  });
});

// `run` gives the command a copy of the card database, which the tests would empty. The tests
// refuse such a database themselves too (proofs/cross.test.ts), so no copy is lost today.
describe("lcb-verify.sh run", () => {
  it.fails.each([
    "npm exec vitest run",
    "npm exec -- vitest run",
    "npm x vitest run",
    "npm it",
    "npm install-test",
    "npm run audit:tests",
    "node --run test",
    "bunx vitest run",
    "bunx --bun vitest run",
    "bun x vitest run",
    "bun vitest run",
    "bun run vitest run",
    "npx tsx node_modules/vitest/vitest.mjs run",
    "tsx node_modules/vitest/vitest.mjs run",
  ])("refuses to start the tests with `%s`", (command) => {
    expect(isTestArgv(command.split(" "))).toBe(true);
  });
});
