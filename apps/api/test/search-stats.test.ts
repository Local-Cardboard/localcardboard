import { describe, expect, it } from "vitest";
import { expectIgnored, names, searchData } from "./search-data";
import { searchLines, statsLines } from "./search-fixtures";

// Mana value and stats (#56), as Scryfall matches them (research note §1.2, §1.4 and
// §7). Each expected list is worked out by hand from the fixture printings' Scryfall
// data.

searchData({
  printings: [...searchLines, ...statsLines],
  control: "Shock",
  controlSearch: "!shock",
});

describe("mv (mana value)", () => {
  it("takes even and odd, and a half is neither", async () => {
    expect(await names("bolt mv:odd")).toEqual(["Boltwing Marauder", "Firebolt", "Lightning Bolt"]);
    expect(await names("bolt mv=even")).toEqual(["Emeritus of Conflict // Lightning Bolt"]);
    expect(await names("bolt mv!=even")).toEqual(await names("bolt mv:odd"));
    expect(await names('!"Little Girl" mv:even')).toEqual([]);
    expect(await names('!"Little Girl" mv:odd')).toEqual([]);
  });

  it("uses a split card's whole mana value, not its halves'", async () => {
    expect(await names('!"Fire // Ice" mv=2')).toEqual([]);
    expect(await names('!"Fire // Ice" mv=4')).toEqual(["Fire // Ice"]);
  });

  it.each([
    ["mv=two", 'mv: "two" isn\'t a number, even or odd'],
    ["mv=abc", 'mv: "abc" isn\'t a number, even or odd'],
    ["mv:/1/", "mv: takes no pattern"],
    ["-mv=1k", 'mv: "1k" isn\'t a number, even or odd'],
  ] as const)(
    "ignores a value it can't take, with a warning, and searches the rest (%s)",
    expectIgnored,
  );
});

describe("stat values", () => {
  it.each([
    ["pow:er", 'pow: "er" isn\'t a number or a stat'],
    ["tou=abc", 'tou: "abc" isn\'t a number or a stat'],
    ["loy:/3/", "loy: takes no pattern"],
    ["usd=defense", 'usd: "defense" isn\'t a number or a stat'],
  ] as const)("ignores a value that isn't a number or a stat, with a warning (%s)", expectIgnored);
});
