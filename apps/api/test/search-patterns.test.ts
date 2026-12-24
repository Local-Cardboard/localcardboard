import { describe, expect, it } from "vitest";
import { postgresPattern } from "@/lib/search/patterns";

// Scryfall's regular expressions, rewritten for PostgreSQL's engine (#67; spec #35,
// "Matching rules"; research note §2, "Regular expressions"). The expected patterns
// are worked out by hand from Scryfall's regex page and PostgreSQL's regex docs.

// Case-insensitive and newline-sensitive, as Scryfall's regex page says.
const OPTIONS = "(?in)";

describe("postgresPattern", () => {
  it("makes a pattern case-insensitive and newline-sensitive", () => {
    expect(postgresPattern("land.*creature")).toBe(`${OPTIONS}land.*creature`);
  });

  it("turns \\b, a word boundary, into PostgreSQL's \\y", () => {
    expect(postgresPattern("\\btrample\\b")).toBe(`${OPTIONS}\\ytrample\\y`);
    // PostgreSQL's own \y works as written (research note q34).
    expect(postgresPattern("\\ytrample\\y")).toBe(`${OPTIONS}\\ytrample\\y`);
  });

  it("leaves an escaped backslash, and \\b inside brackets, alone", () => {
    // A backslash, then the letter b; then \b inside brackets, a backspace in both engines.
    for (const pattern of ["\\\\b", "[\\b]x", "[]\\b]", "[^]\\b]", "[[:alpha:]\\b]"]) {
      expect(postgresPattern(pattern), pattern).toBe(`${OPTIONS}${pattern}`);
    }
  });

  it("keeps \\/, Scryfall's way of writing / inside a pattern", () => {
    // An escaped / is a / in PostgreSQL too.
    expect(postgresPattern("land \\/\\/ legendary")).toBe(`${OPTIONS}land \\/\\/ legendary`);
  });
});

// Scryfall's shorthands (its regex page, "Scryfall Extensions"). Which symbols count as
// mana, coloured, hybrid or Phyrexian comes from Scryfall's symbology list
// (api.scryfall.com/symbology). The regex page names {P} as Phyrexian,
// but {P} is now Bloomburrow's paw print, and Scryfall's o:/\smp/ leaves out the cards
// that say it (Season of Loss among them; 42 cards).
const MANA =
  "(?:\\{(?:[0-9]+|[WUBRGCSXYZLH½∞]|H[WR]|[WUBRG]\\/[WUBRG](?:\\/P)?|[2C]\\/[WUBRG]|[WUBRGC]\\/P)\\})";
const COLOURED =
  "(?:\\{(?:[WUBRG]|H[WR]|[WUBRG]\\/[WUBRG](?:\\/P)?|[2C]\\/[WUBRG]|[WUBRG]\\/P)\\})";
const SYMBOL = "(?:\\{[^{}]+\\})";
const HYBRID = "(?:\\{(?:[WUBRG]\\/[WUBRG](?:\\/P)?|[2C]\\/[WUBRG])\\})";
const PHYREXIAN = "(?:\\{(?:H|[WUBRGC]\\/P|[WUBRG]\\/[WUBRG]\\/P)\\})";
const AMOUNT = "(?:[0-9]+|X|\\*)";
const BOOST = "(?:[0-9]+|X)";

describe("postgresPattern's shorthands", () => {
  it.each([
    ["\\sm", MANA],
    ["\\sc", COLOURED],
    ["\\ss", SYMBOL],
    ["\\smh", HYBRID],
    ["\\smp", PHYREXIAN],
    ["\\spt", `(?:${AMOUNT}\\/${AMOUNT})`],
    ["\\spp", `(?:\\+${BOOST}\\/\\+${BOOST})`],
    // Rules text writes -1/-1 with a hyphen; one card has a minus sign.
    ["\\smm", `(?:[-−]${BOOST}\\/[-−]${BOOST})`],
  ])("expands %s", (shorthand, expanded) => {
    expect(postgresPattern(`add ${shorthand}+`)).toBe(`${OPTIONS}add ${expanded}+`);
  });

  // {G}{G}: a mana symbol, then the same one again, by a back-reference to the group
  // around the first. Another group around both keeps a digit after \smr out of the number.
  const twice = (group: number) => `(?:(${MANA})\\${group})`;

  it("expands \\smr, numbering its group after the pattern's own", () => {
    expect(postgresPattern("\\smr")).toBe(OPTIONS + twice(1));
    expect(postgresPattern("\\smr2")).toBe(`${OPTIONS}${twice(1)}2`);
    expect(postgresPattern("(a)(?:b)[(]\\(\\smr")).toBe(`${OPTIONS}(a)(?:b)[(]\\(${twice(2)}`);
    expect(postgresPattern("\\smr \\smr")).toBe(`${OPTIONS}${twice(1)} ${twice(2)}`);
  });

  it("numbers no group in a comment or a lookaround, as PostgreSQL doesn't", () => {
    for (const before of ["(?#(a)", "(?=(a))", "(?!(a)|(b))", "(?<=(a))", "(?<!(a))"]) {
      expect(postgresPattern(`${before}\\smr`)).toBe(OPTIONS + before + twice(1));
    }
  });

  it("keeps a typed number on the group the player gave it", () => {
    expect(postgresPattern("(a)\\smr(b)\\1\\2")).toBe(`${OPTIONS}(a)${twice(2)}(b)\\1\\3`);
    expect(postgresPattern("(a)\\1 \\2 \\12")).toBe(`${OPTIONS}(a)\\1 \\2 \\12`);
    const ten = "(a)".repeat(10);
    expect(postgresPattern(`\\smr${ten}\\10\\11`)).toBe(`${OPTIONS}${twice(1)}${ten}\\11\\11`);
  });

  it("leaves \\s, whitespace, alone when no shorthand follows", () => {
    expect(postgresPattern("\\sx\\s")).toBe(`${OPTIONS}\\sx\\s`);
  });

  it("leaves shorthands inside brackets alone", () => {
    expect(postgresPattern("[\\sm]")).toBe(`${OPTIONS}[\\sm]`);
  });
});
