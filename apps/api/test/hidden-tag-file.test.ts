import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { hiddenTagIds, parseHiddenTagFile } from "@/lib/hidden-tag-file";

const squirrel = "963f4924-4857-4831-9fd5-1f44f8f6e3fd";
const sundial = "dce46046-f9f6-4d8f-bf8d-0006f2d1f911";

describe("data/hidden-tags.json", () => {
  it("is a valid hidden tag file, and the search's default list", () => {
    const file: unknown = JSON.parse(readFileSync("data/hidden-tags.json", "utf8"));
    const ids = parseHiddenTagFile(file).map((entry) => entry.id);
    expect(hiddenTagIds()).toEqual(ids);
  });
});

describe("parseHiddenTagFile", () => {
  it("reads tag IDs, each with its reason", () => {
    expect(
      parseHiddenTagFile([
        { id: squirrel, reason: "vandalised on 2026-11-02" },
        { id: sundial, reason: "tags the wrong pictures" },
      ]),
    ).toEqual([
      { id: squirrel, reason: "vandalised on 2026-11-02" },
      { id: sundial, reason: "tags the wrong pictures" },
    ]);
  });

  // Scryfall's IDs needn't follow RFC 9562, and the tag import stores any.
  it("reads an ID of no version", () => {
    const id = "963f4924-4857-0831-1fd5-1f44f8f6e3fd";
    expect(parseHiddenTagFile([{ id, reason: "vandalised" }])).toEqual([
      { id, reason: "vandalised" },
    ]);
  });

  it("requires a one-line reason on each entry", () => {
    expect(() => parseHiddenTagFile([{ id: squirrel }])).toThrow(/entry 1: reason/);
    expect(() => parseHiddenTagFile([{ id: squirrel, reason: "  " }])).toThrow(
      /entry 1: reason is required/,
    );
    expect(() => parseHiddenTagFile([{ id: squirrel, reason: "one\ntwo" }])).toThrow(
      /entry 1: reason must be one line/,
    );
  });

  it("takes a tag's ID, not its slug, and each tag once", () => {
    expect(() => parseHiddenTagFile([{ id: "squirrel", reason: "slug" }])).toThrow(
      /entry 1: id must be a Scryfall tag ID/,
    );
    expect(() =>
      parseHiddenTagFile([
        { id: squirrel, reason: "first" },
        { id: squirrel, reason: "again" },
      ]),
    ).toThrow(/entry 2: id is listed twice/);
  });

  it("rejects other fields and a file that isn't a list", () => {
    expect(() => parseHiddenTagFile([{ id: squirrel, reason: "r", slug: "squirrel" }])).toThrow(
      /slug/,
    );
    expect(() => parseHiddenTagFile({ id: squirrel, reason: "r" })).toThrow(/invalid/);
  });
});
