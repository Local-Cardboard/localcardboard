import { describe, expect, it } from "vitest";
import { search } from "@/db/search/engine";
import { setDisplayOption } from "@/lib/search/display-options";
import { database, expectPlaced, names, searchData } from "./search-data";
import { searchLines } from "./search-fixtures";

// Brackets that don't pair (LOC-122, decision 141; research note §2, "Brackets that
// don't pair"). Scryfall refuses a search with a ) that closes nothing or a ( left open,
// "Your search contains unclosed parentheses.", and so does search, with the brackets as
// the reader reads them. Which ( is a bracket and which runs on in a name word is the
// reader's rule, tested in search-reader.test.ts.

searchData({ printings: searchLines, control: "Lightning Bolt" });

// The search with include:unstocked first, as these tests load no stock (decision 60),
// so it is never inside a bracket the text leaves open.
async function run(text: string) {
  const searched = `include:unstocked ${text}`;
  const result = await search(database.db, { text: searched });
  expectPlaced(searched, result.warnings);
  return result;
}

const CLOSES_NOTHING = {
  ok: false,
  refusal: "unpaired-bracket",
  message: "This search has a ) that closes no bracket.",
};
const LEFT_OPEN = {
  ok: false,
  refusal: "unpaired-bracket",
  message: "This search has a ( that no ) closes.",
};

describe("brackets that don't pair", () => {
  // Scryfall, each after game:paper t:dragon date<2026-11-01 unless it says otherwise
  // (Nov 27, 2026): t:legendary), t:legendary)), ), dra)gon, -dragon(t:legendary),
  // dragon( t:legendary), is:surgefoil.(t:legendary) and order:name) are refused, and so
  // are game:paper dragon(t:legendary), t:pest –(blex) and t:goblin ‑‑(c:r), and foo:bar)
  // alone, before its "All of your terms were ignored.".
  it("refuse a search with a ) that closes nothing, as Scryfall does, and mark the )", async () => {
    const texts = [
      "t:instant)",
      "t:instant))",
      ")",
      ")t:instant(",
      "bo)lt",
      "bolt(t:instant)",
      "-bolt(t:instant)",
      "bolt( t:instant)",
      "!(t:instant)",
      "t:instant –(shock)",
      "t:instant ‑‑(shock)",
      "t:instant order:name)",
      "foo:bar)",
    ];
    for (const text of texts) {
      const result = await run(text);
      expect(result, text).toMatchObject(CLOSES_NOTHING);
      expect(result.warnings, text).toContainEqual(
        expect.objectContaining({ text: ")", kind: "skipped", reason: "has no opening bracket" }),
      );
    }
  });

  // Scryfall, each after game:paper t:dragon date<2026-11-01 (Nov 27, 2026): (t:legendary,
  // ((t:legendary), -(t:legendary, t:dragon(, ( and (o:flying are refused, and so are
  // game:paper !shock( and ( alone.
  it("refuse a search with a ( left open, as Scryfall does", async () => {
    for (const text of [
      "(t:instant",
      "((t:instant)",
      "-(t:instant",
      "t:instant (shock or bolt",
      "t:instant(",
      "!shock(",
      "(",
    ]) {
      expect(await run(text), text).toMatchObject(LEFT_OPEN);
    }
  });

  // Scryfall refuses game:paper t:dragon date<2026-11-01 (o:"flying, and answers
  // (o:"flying) and ("flying), reading a " with no " after it as part of its word, so
  // the ) closes the bracket there. Here such a " runs to the end of the text (not
  // followed, #165), the ) with it, so the bracket is left open (Nov 27, 2026).
  it('refuse a ( left open where a " with no " after it takes in the rest, and say so', async () => {
    for (const text of ['(o:"damage', '(o:"damage)', '("shock)']) {
      expect(await run(text), text).toMatchObject({
        ...LEFT_OPEN,
        message:
          'This search has a ( that no ) closes: a " with no " after it takes in the rest of the search.',
      });
    }
  });

  // Scryfall, each after game:paper t:dragon date<2026-11-01 (Nov 27, 2026):
  // (order:name is refused with "Display options may not be specified inside
  // parentheses.", and order:name) with "Your search contains unclosed parentheses.".
  it("leave a display option inside a ( left open to its own refusal, as Scryfall does", async () => {
    expect(await search(database.db, { text: "t:instant (order:name" })).toMatchObject({
      ok: false,
      refusal: "option-in-brackets",
    });
    expect(await search(database.db, { text: "t:instant order:name)" })).toMatchObject(
      CLOSES_NOTHING,
    );
  });

  it("are closed by a display option the selector writes at the end, and the search runs", async () => {
    const sorted = setDisplayOption("(t:instant", "order", "usd");
    expect(sorted).toBe("(t:instant) order:usd");
    expect(await names(sorted)).toEqual(await names("t:instant order:usd"));
    const shown = setDisplayOption("t:instant (shock or bolt", "include", "unstocked");
    expect(shown).toBe("t:instant (shock or bolt) include:unstocked");
    expect((await search(database.db, { text: shown })).ok).toBe(true);
    // Writing over a term already there leaves the rest as typed, so the search stays
    // refused.
    const rewritten = setDisplayOption("order:name (t:instant", "order", "usd");
    expect(rewritten).toBe("order:usd (t:instant");
    expect(await search(database.db, { text: rewritten })).toMatchObject(LEFT_OPEN);
  });
});

describe("brackets that pair", () => {
  // Scryfall, each after game:paper t:dragon date<2026-11-01 (Nov 27, 2026): (t:legendary)
  // gives t:legendary's 137, dra(gon dragon's 151, o:"(", o:/\)/ and (o:'flying) nothing,
  // with no refusal, and () "All of your terms were ignored.".
  it("still search, as do a ( a name word runs on through and a bracket in quotes or a pattern", async () => {
    expect(await names("(t:instant)")).toEqual(await names("t:instant"));
    expect(await names("bo(lt")).toEqual(await names("bolt"));
    expect(await names("bolt(")).toEqual(await names("bolt"));
    for (const text of ['t:instant o:"("', "t:instant o:/\\)/", "(o:'damage)"]) {
      expect((await run(text)).ok, text).toBe(true);
    }
    expect(await run("()")).toMatchObject({ ok: false, refusal: "all-ignored" });
  });

  // Scryfall refuses game:paper t:pest —(blex) and --(blex), and o:"flying), the " being
  // part of its word there and the ) closing nothing. Here the em dash ends the name word
  // before the bracket (Ronny, Nov 24, 2026; #610, not followed), and the " runs to the
  // end of the text, the ) with it (#165, not followed), so each pairs (Nov 27, 2026).
  it("still search where a reading not followed pairs them", async () => {
    expect(await names("t:instant —(shock)")).toEqual(["Shock"]);
    expect(await names("t:instant --(shock)")).toEqual(["Shock"]);
    expect((await run('o:"damage)')).ok).toBe(true);
  });
});
