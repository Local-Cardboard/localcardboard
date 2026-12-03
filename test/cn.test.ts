import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cn, PALETTE_TYPE_ROLES } from "@/lib/cn";

describe("cn with the search palette type roles", () => {
  it("registers every --text-palette-* role in globals.css", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const declared = new Set(
      [...css.matchAll(/--text-(palette-[a-z]+(?:-[a-z]+)*):/g)].map((m) => m[1]),
    );
    expect([...declared].sort()).toEqual([...PALETTE_TYPE_ROLES].sort());
  });

  it("keeps the colour class beside a role", () => {
    expect(cn("text-muted-foreground", "text-palette-caption")).toBe(
      "text-muted-foreground text-palette-caption",
    );
  });

  it("lets a role replace a primitive's size and line height", () => {
    expect(cn("text-sm text-primary-foreground", "text-palette-label")).toBe(
      "text-primary-foreground text-palette-label",
    );
    expect(cn("text-xs leading-4 text-muted-foreground", "text-palette-label-sm")).toBe(
      "text-muted-foreground text-palette-label-sm",
    );
  });
});
