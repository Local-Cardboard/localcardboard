import { parseArgs } from "node:util";
import { describe, expect, it } from "vitest";
import { commandArgs } from "@/lib/command-args";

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
