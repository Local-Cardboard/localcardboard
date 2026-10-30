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
    // A backslash, then the letter b.
    expect(postgresPattern("\\\\b")).toBe(`${OPTIONS}\\\\b`);
    // Inside brackets \b is a backspace in both engines.
    expect(postgresPattern("[\\b]x")).toBe(`${OPTIONS}[\\b]x`);
    expect(postgresPattern("[]\\b]")).toBe(`${OPTIONS}[]\\b]`);
    expect(postgresPattern("[^]\\b]")).toBe(`${OPTIONS}[^]\\b]`);
    expect(postgresPattern("[[:alpha:]\\b]")).toBe(`${OPTIONS}[[:alpha:]\\b]`);
  });

  it("keeps \\/, Scryfall's way of writing / inside a pattern", () => {
    // An escaped / is a / in PostgreSQL too.
    expect(postgresPattern("land \\/\\/ legendary")).toBe(`${OPTIONS}land \\/\\/ legendary`);
  });
});

// Scryfall's shorthands (its regex page, "Scryfall Extensions"). Which symbols count as
// mana, coloured, hybrid or Phyrexian comes from Scryfall's symbology list
// (api.scryfall.com/symbology, Oct 30, 2026). The regex page names {P} as Phyrexian,
// but {P} is now Bloomburrow's paw print, and Scryfall's o:/\smp/ leaves out the cards
// that say it (Season of Loss among them; 42 cards, Oct 30, 2026).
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
  // around the first.
  it("expands \\smr, numbering its group after the pattern's own", () => {
    expect(postgresPattern("\\smr")).toBe(`${OPTIONS}(${MANA})\\1`);
    expect(postgresPattern("(a)(?:b)[(]\\(\\smr")).toBe(`${OPTIONS}(a)(?:b)[(]\\((${MANA})\\2`);
    expect(postgresPattern("\\smr \\smr")).toBe(`${OPTIONS}(${MANA})\\1 (${MANA})\\2`);
  });

  it("leaves \\s, whitespace, alone when no shorthand follows", () => {
    expect(postgresPattern("\\sx\\s")).toBe(`${OPTIONS}\\sx\\s`);
  });

  it("leaves shorthands inside brackets alone", () => {
    expect(postgresPattern("[\\sm]")).toBe(`${OPTIONS}[\\sm]`);
  });
});
