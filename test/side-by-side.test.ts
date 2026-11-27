import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { SearchResult } from "@/db/search/engine";
import { readSearchList, runOursOnly, runSideBySide } from "@/db/search/side-by-side";
import { createHttpClient, userAgent } from "@/lib/http-client";
import { searchScryfall } from "@/lib/scryfall/search";

describe("readSearchList", () => {
  it("reads each line's label, Scryfall's options and search, skipping comments and blank lines", () => {
    const list = [
      "# #148 (15a): measured searches",
      "q01 id<=bg t:pest",
      "",
      "q26 --extras t:pest",
      'q20   --unique prints  !"Lightning Bolt"  ',
      'q09 -t:goblin or o:"~  dies"',
    ].join("\n");

    expect(readSearchList(list)).toEqual([
      { label: "q01", query: "id<=bg t:pest", includeExtras: false },
      { label: "q26", query: "t:pest", includeExtras: true },
      { label: "q20", query: '!"Lightning Bolt"', unique: "prints", includeExtras: false },
      { label: "q09", query: '-t:goblin or o:"~  dies"', includeExtras: false },
    ]);
  });

  it.each([
    ["q01", "line 1 has a label but no search"],
    ["q01 --names 5 t:pest", "line 1: --names isn't an option"],
    ["q01 --unique all t:pest", "line 1: --unique takes cards, art or prints, not all"],
    ["q01 t:pest\nq01 t:elf", "line 2: q01 is listed twice"],
  ])("refuses %j", (list, message) => {
    expect(() => readSearchList(list)).toThrow(message);
  });

  it("reads the list in the repository", async () => {
    const list = await readFile(new URL("../src/tools/side-by-side.txt", import.meta.url), "utf8");

    const labels = readSearchList(list).map(({ label }) => label);

    expect(labels.slice(0, 3)).toEqual(["q01", "q02", "q03"]);
  });
});

function found(total: number, warnings: SearchResult["warnings"] = []): SearchResult {
  return { ok: true, cards: [], total, leftOut: 0, page: 1, pageSize: 175, warnings };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// A made-up Scryfall: each query's answer, by the query it is sent.
function madeUpScryfall(answers: Record<string, () => Response>) {
  const sent: { query: string; url: URL; headers: Record<string, string> }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const query = url.searchParams.get("q")!;
    sent.push({ query, url, headers: init?.headers as Record<string, string> });
    return answers[query]!();
  };
  const client = createHttpClient({ fetch, sleep: async () => {} });
  const scryfall = (query: string, options: Parameters<typeof searchScryfall>[2]) =>
    searchScryfall(client, query, options);
  return { scryfall, sent };
}

const cardList = (total: number) => () => json({ object: "list", total_cards: total, data: [] });

describe("runSideBySide", () => {
  it("prints each search with our count, Scryfall's and the difference, counted like for like", async () => {
    const searches = readSearchList(
      ["q01 id<=bg t:pest", "q02 otag:death-trigger", "q26 --extras --unique prints t:pest"].join(
        "\n",
      ),
    );
    const ourCounts: Record<string, number> = {
      "id<=bg t:pest include:unstocked": 8,
      "otag:death-trigger include:unstocked": 1605,
      "t:pest include:unstocked include:extras unique:prints": 17,
    };
    const asked: string[] = [];
    const ours = async (text: string) => (asked.push(text), found(ourCounts[text]!));
    const { scryfall, sent } = madeUpScryfall({
      "(id<=bg t:pest) game:paper": cardList(8),
      "(otag:death-trigger) game:paper": cardList(1611),
      "(t:pest) game:paper": cardList(15),
    });
    const printed: string[] = [];

    await runSideBySide(
      searches,
      { ours, scryfall },
      (line) => printed.push(line),
      new Date(2026, 10, 2, 21, 5),
    );

    expect(printed).toEqual([
      "Run on 2026-11-02 21:05 (this machine's time)",
      "label  search                               ours  Scryfall  difference",
      "q01    id<=bg t:pest                           8         8           0",
      "q02    otag:death-trigger                  1,605     1,611          -6",
      "q26    --extras --unique prints t:pest        17        15          +2",
      "3 searches: 1 the same, 2 different, 0 refused",
    ]);
    expect(asked).toEqual(Object.keys(ourCounts));
    expect(sent[2]!.url.searchParams.get("include_extras")).toBe("true");
    expect(sent[2]!.url.searchParams.get("unique")).toBe("prints");
    expect(sent[0]!.headers["User-Agent"]).toBe(userAgent);
  });

  it("leaves Scryfall's search alone when it names game: itself", async () => {
    const { scryfall, sent } = madeUpScryfall({ "t:pest game:arena": cardList(3) });

    await runSideBySide(
      readSearchList("q01 t:pest game:arena"),
      { ours: async () => found(0), scryfall },
      () => {},
    );

    expect(sent.map(({ query }) => query)).toEqual(["t:pest game:arena"]);
  });

  it("shows a refusal on either side with no difference, and what each side ignored or warned about", async () => {
    const { scryfall } = madeUpScryfall({
      "(foo:bar) game:paper": () =>
        json(
          {
            object: "error",
            status: 400,
            details: "All of your terms were ignored.",
            warnings: ["Unknown keyword “foo”"],
          },
          400,
        ),
      "(t:pest def=3) game:paper": () =>
        json(
          {
            object: "error",
            status: 404,
            details: "Your query didn't match any cards.",
            warnings: ["Unknown keyword “def”"],
          },
          404,
        ),
    });
    const ignored = {
      text: "def=3",
      kind: "unknown",
      reason: "not a search word",
      span: { start: 7, end: 12 },
    } as const;
    const ours = async (text: string): Promise<SearchResult> =>
      text.startsWith("foo:bar")
        ? { ok: false, refusal: "all-ignored", message: "Every term was ignored.", warnings: [] }
        : found(0, [ignored]);
    const printed: string[] = [];

    await runSideBySide(
      readSearchList("q17 foo:bar\nq42 t:pest def=3"),
      { ours, scryfall },
      (line) => printed.push(line),
      new Date(2026, 10, 2, 9, 0),
    );

    expect(printed.slice(2)).toEqual([
      "q17    foo:bar        refused   refused",
      "       ours refused (all-ignored): Every term was ignored.",
      "       Scryfall warned: Unknown keyword “foo”",
      "       Scryfall: All of your terms were ignored.",
      "q42    t:pest def=3         0         0           0",
      "       ours ignored: def=3 (not a search word)",
      "       Scryfall warned: Unknown keyword “def”",
      "       Scryfall: Your query didn't match any cards.",
      "2 searches: 1 the same, 0 different, 1 refused",
    ]);
  });

  it("keeps a search's brackets as typed on both sides, so each refuses one that doesn't pair as typed", async () => {
    const unclosed = () =>
      json(
        {
          object: "error",
          status: 400,
          details: "Your search contains unclosed parentheses.",
          warnings: [],
        },
        400,
      );
    const { scryfall, sent } = madeUpScryfall({
      "game:paper (t:instant": unclosed,
      "game:paper )t:legendary(": unclosed,
      "game:paper t:goblin)": unclosed,
      "((t:goblin or t:elf) c:r) game:paper": cardList(40),
    });
    const asked: string[] = [];
    const ours = async (text: string): Promise<SearchResult> => (
      asked.push(text),
      text.includes("t:elf")
        ? found(40)
        : {
            ok: false,
            refusal: "unpaired-bracket",
            message: "This search has brackets that don't pair.",
            warnings: [],
          }
    );

    await runSideBySide(
      readSearchList(
        [
          "b1 (t:instant",
          "b2 --extras --unique prints )t:legendary(",
          "b3 t:goblin)",
          "b4 (t:goblin or t:elf) c:r",
        ].join("\n"),
      ),
      { ours, scryfall },
      () => {},
    );

    // Our words go before a search that leaves a bracket open, outside it.
    expect(asked).toEqual([
      "include:unstocked (t:instant",
      "include:unstocked include:extras unique:prints )t:legendary(",
      "t:goblin) include:unstocked",
      "(t:goblin or t:elf) c:r include:unstocked",
    ]);
    // In brackets, the `)` that closes nothing would close the one added before it.
    expect(sent.map(({ query }) => query)).toEqual([
      "game:paper (t:instant",
      "game:paper )t:legendary(",
      "game:paper t:goblin)",
      "((t:goblin or t:elf) c:r) game:paper",
    ]);
  });

  it("goes on past a search Scryfall answers with its HTML Bad Request page", async () => {
    const page = "<!DOCTYPE html><title>Bad Request · Scryfall Magic: The Gathering Search</title>";
    const { scryfall } = madeUpScryfall({
      "(goblin\0) game:paper": () =>
        new Response(page, { status: 400, headers: { "Content-Type": "text/html" } }),
      "(t:pest) game:paper": cardList(14),
    });
    const ours = async (text: string): Promise<SearchResult> =>
      text.startsWith("goblin")
        ? { ok: false, refusal: "nul-character", message: "Holds a NUL.", warnings: [] }
        : found(14);
    const printed: string[] = [];

    await runSideBySide(
      readSearchList("q01 goblin\0\nq02 t:pest"),
      { ours, scryfall },
      (line) => printed.push(line),
      new Date(2026, 10, 24, 9, 0),
    );

    expect(printed.slice(2)).toEqual([
      "q01    goblin\0   refused   refused",
      "       ours refused (nul-character): Holds a NUL.",
      "       Scryfall: Bad Request",
      "q02    t:pest         14        14           0",
      "2 searches: 1 the same, 0 different, 1 refused",
    ]);
  });
});

// For a change that should give the same counts, run before and after and diff the two.
describe("runOursOnly", () => {
  it("prints each search's label and our count alone, asking Scryfall nothing", async () => {
    const searches = readSearchList(
      ["q01 id<=bg t:pest", "q26 --extras --unique prints t:pest", "q30 order:cmc"].join("\n"),
    );
    const asked: string[] = [];
    const ours = async (text: string): Promise<SearchResult> => {
      asked.push(text);
      if (text.startsWith("order:cmc")) {
        return { ok: false, refusal: "all-ignored", message: "nothing to search", warnings: [] };
      }
      return found(text.includes("extras") ? 1234 : 8);
    };
    const printed: string[] = [];

    await runOursOnly(searches, ours, (line) => printed.push(line));

    expect(printed).toEqual(["q01  8", "q26  1,234", "q30  refused (all-ignored)"]);
    expect(asked).toEqual([
      "id<=bg t:pest include:unstocked",
      "t:pest include:unstocked include:extras unique:prints",
      "order:cmc include:unstocked",
    ]);
  });

  it("puts our words before a search that leaves a quote or bracket open, not inside it", async () => {
    const asked: string[] = [];
    const ours = async (text: string) => (asked.push(text), found(0));

    await runOursOnly(
      readSearchList(['q01 t:pest o:"dies', "q02 --extras (t:instant"].join("\n")),
      ours,
      () => {},
    );

    expect(asked).toEqual([
      'include:unstocked t:pest o:"dies',
      "include:unstocked include:extras (t:instant",
    ]);
  });
});
