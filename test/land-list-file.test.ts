import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { landLists, parseLandListFile } from "@/lib/land-list-file";

// The land nicknames' lists of card names (#127, decision 64).

const FETCHLANDS = ["Arid Mesa", "Scalding Tarn"];

describe("data/land-lists.json", () => {
  it("is a valid land list file, and the search's lists", () => {
    const file: unknown = JSON.parse(readFileSync("data/land-lists.json", "utf8"));
    expect(landLists()).toEqual(parseLandListFile(file));
  });

  it("holds the five first lists, each of 10 cards as on Scryfall (Nov 2, 2026)", () => {
    const sizes = Object.fromEntries(landLists().map((list) => [list.nickname, list.names.length]));
    expect(sizes).toMatchObject({
      fetchland: 10,
      dual: 10,
      shockland: 10,
      checkland: 10,
      painland: 10,
    });
  });
});

describe("parseLandListFile", () => {
  it("reads each nickname's names, and the cycle tag it was first filled from", () => {
    expect(
      parseLandListFile([
        { nickname: "fetchland", tag: "cycle-fetchland", names: FETCHLANDS },
        { nickname: "dual", names: ["Tundra"] },
      ]),
    ).toEqual([
      { nickname: "fetchland", tag: "cycle-fetchland", names: FETCHLANDS },
      { nickname: "dual", names: ["Tundra"] },
    ]);
  });

  it("takes only an is: word's own value, each once", () => {
    expect(() => parseLandListFile([{ nickname: "fetch", names: FETCHLANDS }])).toThrow(
      /list 1: nickname "fetch" isn't an is: word/,
    );
    // An alias goes in the search word list, not here.
    expect(() => parseLandListFile([{ nickname: "karoo", names: FETCHLANDS }])).toThrow(
      /list 1: nickname "karoo" isn't an is: word/,
    );
    expect(() =>
      parseLandListFile([
        { nickname: "fetchland", names: FETCHLANDS },
        { nickname: "fetchland", names: ["Marsh Flats"] },
      ]),
    ).toThrow(/list 2: nickname is listed twice/);
  });

  it("requires names, each one line and once", () => {
    expect(() => parseLandListFile([{ nickname: "dual", names: [] }])).toThrow(
      /list 1: names must list a card/,
    );
    expect(() => parseLandListFile([{ nickname: "dual", names: ["Tundra", " "] }])).toThrow(
      /list 1: name 2 is required/,
    );
    expect(() => parseLandListFile([{ nickname: "dual", names: [" Tundra"] }])).toThrow(
      /list 1: name 1 has spaces around it/,
    );
    expect(() => parseLandListFile([{ nickname: "dual", names: ["Tun\ndra"] }])).toThrow(
      /list 1: name 1 must be one line/,
    );
    expect(() => parseLandListFile([{ nickname: "dual", names: ["Tundra", "Tundra"] }])).toThrow(
      /list 1: name 2 is listed twice/,
    );
  });

  it("rejects other fields, a tag that isn't a cycle tag, and a file that isn't a list", () => {
    expect(() =>
      parseLandListFile([{ nickname: "dual", names: ["Tundra"], aliases: ["abu"] }]),
    ).toThrow(/aliases/);
    expect(() =>
      parseLandListFile([{ nickname: "dual", tag: "fetchland", names: ["Tundra"] }]),
    ).toThrow(/list 1: tag must be a Scryfall cycle tag's short name/);
    expect(() => parseLandListFile({ dual: ["Tundra"] })).toThrow(/the land list file is invalid/);
  });
});
