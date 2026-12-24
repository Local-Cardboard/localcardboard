import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { runSearchCommand } from "@/db/search/command";
import { loadShops } from "@/db/shops";
import { writeShopStock } from "@/db/stock";
import { errorMessage } from "@/lib/error-message";
import type { TagKind } from "@/lib/scryfall/shapes";

// Other files in this Vitest worker may have loaded the command with the real list, or load it next.
vi.hoisted(() => vi.resetModules());
afterAll(() => vi.resetModules());

// --every-word runs these three, not its 433 searches, so the test knows what each one finds:
// 0 cards, 1 card, and refused. search-word-list.test.ts tests the real list.
vi.mock(import("@/lib/search/words"), async (load) => ({
  ...(await load()),
  everyWordSearch: () => ["boltwing", "boltwing include:unstocked", "is:online"],
}));

type Ran = { status: number; stdout: string; stderr: string };
import {
  hasRealPostgres,
  openTestDatabase,
  resetScryfall,
  resetShops,
  resetTags,
  type TestDatabase,
} from "./db";
import {
  importTags,
  loadPrintings,
  loadStock,
  printingId,
  searchLines,
  testShops,
  testTags,
} from "./search-fixtures";
import { syntheticId, syntheticPrinting } from "./scryfall-fixtures";

// npm run search itself (src/db/search/command.ts): what it prints for each flag, and
// its exit code, on the search test cards with made-up stock. The search it runs is
// tested through search() in the other search-*.test.ts files. Most tests run it in
// this process through runSearchCommand, on the test database.

const tagIdOf = (kind: TagKind, slug: string) => {
  const found = testTags.find((tag) => tag.kind === kind && tag.slug === slug);
  if (!found) throw new Error(`no ${kind} test tag ${slug}`);
  return found.id;
};

// An --each line with its time taken out, as that changes from run to run: "SLOW " when
// marked slow, then what the search found and the search.
function untimed(line: string): string {
  const match = /^(SLOW | {5}) ?\d+\.\d\d s {2}(.*)$/.exec(line);
  return match ? `${match[1]!.trim() ? "SLOW " : ""}${match[2]}` : `not an --each line: ${line}`;
}

const eachLines = (stdout: string) => stdout.trimEnd().split("\n").map(untimed);

// A made-up card with one printing more than a page holds, so unique:prints shows it
// over two pages.
const PAGED_CARD = "Pagination Tester";
const pagedPrintings = Array.from({ length: 176 }, (_, n) =>
  syntheticPrinting(n, { name: PAGED_CARD, oracle_id: "11111111-2222-4333-8444-555555555555" }),
);

const allReported = "Coverage: all-reported, 3 of 3 counted shops have sent stock";
const cardLines = ({ stdout }: Ran) => stdout.split("\n").filter((line) => line.startsWith("  "));

describe.runIf(hasRealPostgres)("npm run search", { timeout: 30_000 }, () => {
  let database: TestDatabase;

  // What the command prints for these arguments and its exit code, a thrown error
  // printed as the command prints it.
  const search = async (...args: string[]): Promise<Ran> => {
    let stdout = "";
    const print = (text: string) => (stdout += `${text}\n`);
    try {
      const status = await runSearchCommand(args, { withDb: (work) => work(database.db), print });
      return { status, stdout, stderr: "" };
    } catch (error) {
      return { status: 1, stdout, stderr: `search: ${errorMessage(error)}\n` };
    }
  };

  beforeAll(async () => {
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    await resetTags(database);
    await loadShops(database.db, testShops);
    await loadPrintings(database, [...searchLines, ...pagedPrintings]);
    await importTags(database, testTags, searchLines);
    await loadStock(database, [
      { shop: "test-downtown", scryfallId: printingId("Shock"), quantity: 1 },
      { shop: "test-downtown", scryfallId: printingId("Lightning Bolt", "m11") },
      {
        shop: "test-midtown",
        scryfallId: printingId("Emeritus of Conflict // Lightning Bolt"),
        shopPrice: null,
      },
      {
        shop: "test-oklahoma-city",
        scryfallId: printingId("Shock"),
        quantity: 4,
        shopPrice: "0.25",
      },
      { shop: "test-oklahoma-city", scryfallId: printingId("Firebolt") },
      { shop: "test-unlisted", scryfallId: printingId("Shock"), quantity: 9 },
    ]);
  });

  afterAll(async () => {
    await database.close();
  });

  it("prints the count, then each card's printing, release date and the shops with their lowest price", async () => {
    expect(await search("bolt or shock")).toEqual({
      status: 0,
      stdout: [
        "4 cards, page 1 of 1",
        allReported,
        "1 more with no matching copies reported; add include:unstocked to see them",
        "  Emeritus of Conflict // Lightning Bolt  sos 113      2026-04-24  test-midtown",
        "  Firebolt                                mh1 122      2019-06-14  test-oklahoma-city $1.00",
        "  Lightning Bolt                          m11 149      2010-07-16  test-downtown $1.00",
        "  Shock                                   m21 159      2020-07-03  test-downtown $1.00, test-oklahoma-city $0.25",
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("joins separate words into one search, and marks cards with no matching copies reported", async () => {
    expect(await search("bolt", "include:unstocked")).toMatchObject({
      status: 0,
      stdout: [
        "4 cards, page 1 of 1",
        allReported,
        "  Boltwing Marauder                       dtk 214      2015-03-27  no matching copies reported",
        "  Emeritus of Conflict // Lightning Bolt  sos 113      2026-04-24  test-midtown",
        "  Firebolt                                mh1 122      2019-06-14  test-oklahoma-city $1.00",
        "  Lightning Bolt                          m11 149      2010-07-16  test-downtown $1.00",
        "",
      ].join("\n"),
    });
  });

  it("with --place and --miles, gives only the shops in the area, each with its distance", async () => {
    expect(await search("--place", "36.154,-95.9928", "--miles", "10", "bolt")).toMatchObject({
      status: 0,
      stdout: [
        "2 cards, page 1 of 1",
        "Coverage: all-reported, 2 of 2 counted shops have sent stock",
        "2 more with no matching copies reported; add include:unstocked to see them",
        "  Emeritus of Conflict // Lightning Bolt  sos 113      2026-04-24  test-midtown 5.5 mi",
        "  Lightning Bolt                          m11 149      2010-07-16  test-downtown $1.00 0.7 mi",
        "",
      ].join("\n"),
    });
  });

  it("marks each shop that has made-up stock, and no other shop", async () => {
    const undo = new Error("undo");
    let printed = "";
    const ran = database.db.transaction(async (tx) => {
      await writeShopStock(tx, {
        shop: "test-midtown",
        source: "made-up",
        arrivedAt: new Date(),
        lines: [
          {
            scryfallId: printingId("Shock"),
            finish: "nonfoil",
            condition: "near_mint",
            lang: "en",
            quantity: 1,
            shopPrice: "0.35",
          },
        ],
      });
      const args = ["--place", "36.154,-95.9928", "--miles", "10", "shock"];
      await runSearchCommand(args, {
        withDb: (work) => work(tx),
        print: (text) => (printed += text),
      });
      throw undo;
    });
    await expect(ran).rejects.toBe(undo);
    expect(printed.split("\n").at(-1)).toBe(
      "  Shock  m21 159      2020-07-03  test-downtown $1.00 0.7 mi, test-midtown $0.35 5.5 mi (includes made-up stock)",
    );
  });

  it("shows coverage even when no shop in the area reports a match", async () => {
    const result = await search("--place", "36.154,-95.9928", "--miles", "1", "boltwing");
    expect(result.stdout.split("\n")).toContain(
      "Coverage: all-reported, 1 of 1 counted shop has sent stock",
    );
  });

  it("with --ids, prints each card as its printing's Scryfall ID, set and number, then its name", async () => {
    expect(await search("--ids", "bolt or shock")).toEqual({
      status: 0,
      stdout: [
        "4 cards, page 1 of 1",
        allReported,
        "1 more with no matching copies reported; add include:unstocked to see them",
        `  ${printingId("Emeritus of Conflict // Lightning Bolt", "sos")}  sos 113  Emeritus of Conflict // Lightning Bolt`,
        `  ${printingId("Firebolt", "mh1")}  mh1 122  Firebolt`,
        `  ${printingId("Lightning Bolt", "m11")}  m11 149  Lightning Bolt`,
        `  ${printingId("Shock", "m21")}  m21 159  Shock`,
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("with --page all, prints every page's cards in order under one count", async () => {
    const text = `!"${PAGED_CARD}" unique:prints include:unstocked`;
    const [first, second, every] = await Promise.all([
      search("--ids", text),
      search("--ids", "--page", "2", text),
      search("--ids", "--page", "all", text),
    ]);
    expect(first.stdout.split("\n")[0]).toBe("176 cards, page 1 of 2");
    expect(cardLines(first)).toHaveLength(175);
    expect(every).toEqual({
      status: 0,
      stdout: [
        "176 cards, every page",
        allReported,
        ...cardLines(first),
        ...cardLines(second),
        "",
      ].join("\n"),
      stderr: "",
    });
    const shownIds = cardLines(every).map((card) => card.trim().split(" ")[0]);
    expect(shownIds.toSorted()).toEqual(pagedPrintings.map((_, n) => syntheticId(n)).toSorted());
  });

  it("refuses a --page past the last page, naming the last page", async () => {
    expect(await search("--page", "2", "bolt")).toEqual({
      status: 1,
      stdout: "",
      stderr: "search: page 2 isn't a page; the last is page 1\n",
    });
    // Its first card would be past what Postgres can skip.
    expect(await search("--page", "100000000000000000", "bolt")).toEqual({
      status: 1,
      stdout: "",
      stderr: "search: page 100000000000000000 isn't a page; the last is page 1\n",
    });
  });

  it("suggests a name when a name search finds no card", async () => {
    expect(await search("Lightnin Bolte")).toMatchObject({
      status: 0,
      stdout: `0 cards, page 1 of 1\n${allReported}\nDid you mean Lightning Bolt? Search: lightning bolt\n`,
    });
  });

  it("lists the words it ignored and the ones that match nothing", async () => {
    expect(await search("bolt is:online shop:nowhere")).toMatchObject({
      status: 0,
      stdout: [
        "0 cards, page 1 of 1",
        allReported,
        "Ignored:",
        '  is:online: unknown value "online" for is:',
        "Matches nothing:",
        '  shop:nowhere: no shop matches "nowhere"',
        "",
      ].join("\n"),
    });
  });

  it("exits with 1 on a refused search, after saying why", async () => {
    expect(await search("is:online")).toEqual({
      status: 1,
      stdout: [
        "Refused: Every search word was ignored, so there's nothing to search for.",
        "Ignored:",
        '  is:online: unknown value "online" for is:',
        "",
      ].join("\n"),
      stderr: "",
    });
  });

  it("with --hide, once for each tag ID, ignores those tags and runs the rest", async () => {
    const text = "otag:burn art:squirrel shock";
    expect(await search(text)).toMatchObject({
      status: 0,
      stdout: `0 cards, page 1 of 1\n${allReported}\n`,
    });
    const hide = ["--hide", tagIdOf("function", "burn"), "--hide", tagIdOf("art", "squirrel")];
    expect(await search(...hide, text)).toMatchObject({
      status: 0,
      stdout: [
        "1 card, page 1 of 1",
        allReported,
        "  Shock  m21 159      2020-07-03  test-downtown $1.00, test-oklahoma-city $0.25",
        "Ignored:",
        '  otag:burn: the function tag "burn" is hidden',
        '  art:squirrel: the art tag "squirrel" is hidden',
        "",
      ].join("\n"),
    });
  });

  it("with --each, prints one line for each search, and exits with 1 when one is refused", async () => {
    const all = await search("--each", "bolt", "bolt is:online shop:nowhere", "shock");
    expect(all).toMatchObject({ status: 0, stderr: "" });
    expect(eachLines(all.stdout)).toEqual([
      "3 cards  bolt",
      "0 cards, 1 ignored, 1 matching nothing  bolt is:online shop:nowhere",
      "1 card  shock",
    ]);
    const refused = await search("--each", "Lightnin Bolte", "is:online");
    expect(refused).toMatchObject({ status: 1, stderr: "" });
    expect(eachLines(refused.stdout)).toEqual([
      "0 cards (did you mean Lightning Bolt? lightning bolt)  Lightnin Bolte",
      "refused (all-ignored), 1 ignored  is:online",
    ]);
  });

  // Boltwing Marauder is in no shop's stock, so it is found only on include:unstocked
  // (LCB-269). A refused search is counted as refused, not as finding 0 cards.
  it("with --every-word, prints a line for each search, then counts the slow, refused and 0-card ones", async () => {
    const { stdout } = await search("--every-word");
    const [first, second, third, count] = stdout.split("\n");
    expect(eachLines([first, second, third].join("\n"))).toEqual([
      "0 cards  boltwing",
      "1 card  boltwing include:unstocked",
      "refused (all-ignored), 1 ignored  is:online",
    ]);
    expect(count).toBe("3 searches: 0 slow, 1 refused, 1 found 0 cards");
  });
});
