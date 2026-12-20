import { parseArgs } from "node:util";
import { describe, expect, it } from "vitest";
import { commandArgs, readArea } from "@/lib/command-args";

describe("commandArgs", () => {
  function parse(args: string[]) {
    const { values, positionals } = parseArgs({
      args: commandArgs(args),
      allowPositionals: true,
      options: { names: { type: "string" }, extras: { type: "boolean" } },
    });
    return { values, searches: positionals.map((search) => search.trim()) };
  }

  it("reads a search that starts with a minus as a search, in its place", () => {
    expect(parse(["t:goblin", "-is:digital", "-t:land o:draw"]).searches).toEqual([
      "t:goblin",
      "-is:digital",
      "-t:land o:draw",
    ]);
  });

  it("still reads the long options and their values", () => {
    expect(parse(["--names", "0", "--extras", "-is:digital"])).toEqual({
      values: { names: "0", extras: true },
      searches: ["-is:digital"],
    });
  });

  it("still refuses an unknown long option", () => {
    expect(() => parse(["--nmes", "0"])).toThrow(/Unknown option '--nmes'/);
  });
});

describe("readArea", () => {
  const PLACE = "--place takes a latitude from -90 to 90 and a longitude from -180 to 180";

  it("reads a place and a distance, and none without either", () => {
    expect(readArea("36.154,-95.9928", "10")).toEqual({
      place: { lat: 36.154, lng: -95.9928 },
      miles: 10,
    });
    expect(readArea("-90,180", "0.5")).toEqual({ place: { lat: -90, lng: 180 }, miles: 0.5 });
    // Still a number of metres, so still an area.
    expect(readArea("90,-180", "1e305")).toEqual({ place: { lat: 90, lng: -180 }, miles: 1e305 });
    expect(readArea(undefined, undefined)).toBeUndefined();
  });

  it("uses the last --place and --miles when the flags repeat", () => {
    const { values } = parseArgs({
      args: commandArgs(["--place", "bad", "--miles", "0", "--place", "-90,180", "--miles", "0.5"]),
      options: { place: { type: "string" }, miles: { type: "string" } },
    });
    expect(readArea(values.place, values.miles)).toEqual({
      place: { lat: -90, lng: 180 },
      miles: 0.5,
    });
  });

  it.each([
    "999,999",
    "91,0",
    "-90.5,0",
    "0,180.5",
    "0,-181",
    "Infinity,0",
    ",",
    "36.154,",
    ",-95.9928",
    " ,1",
    "36.154",
    "1,2,3",
    "a,b",
    "",
  ])("refuses %j, which is no place on the earth", (place) => {
    expect(() => readArea(place, "10")).toThrow(`${PLACE}, such as 36.154,-95.9928, not ${place}`);
  });

  it("refuses one of --place and --miles without the other", () => {
    expect(() => readArea("36.154,-95.9928", undefined)).toThrow("--place needs --miles");
    expect(() => readArea(undefined, "10")).toThrow("--miles needs --place");
    expect(() => readArea("bad", undefined)).toThrow(PLACE);
  });

  // 1e308 miles is too many metres to be a number.
  it.each(["0", "-5", "abc", "", "Infinity", "1e308", String(Number.MAX_VALUE)])(
    "refuses %j miles",
    (miles) => {
      expect(() => readArea("36.154,-95.9928", miles)).toThrow(
        `--miles takes a distance above 0, not ${miles}`,
      );
    },
  );
});
