import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ASPECT_TOKENS, cn, PALETTE_TYPE_ROLES, SHADOW_TOKENS, TRACKING_TOKENS } from "@/lib/cn";

const css = readFileSync("src/app/globals.css", "utf8");
const theme = css.slice(
  css.indexOf("@theme inline"),
  css.indexOf("\n}\n", css.indexOf("@theme inline")),
);

function themeNames(namespace: string): string[] {
  const names = [...theme.matchAll(new RegExp(`--${namespace}-([a-z0-9]+(?:-[a-z0-9]+)*):`, "g"))];
  return [...new Set(names.map((m) => m[1] ?? ""))].sort();
}

describe("cn with the search palette type roles", () => {
  it("registers every --text-palette-* role in globals.css", () => {
    const declared = new Set(
      [...css.matchAll(/--text-(palette-[a-z0-9]+(?:-[a-z0-9]+)*):/g)].map((m) => m[1]),
    );
    expect([...declared].sort()).toEqual([...PALETTE_TYPE_ROLES].sort());
  });

  it("keeps the colour class beside a role", () => {
    expect(cn("text-muted-foreground", "text-palette-caption")).toBe(
      "text-muted-foreground text-palette-caption",
    );
  });

  // As inside a primitive, where a variant's role follows the classes every size shares. A
  // page never passes a role to a primitive's className (layout-only-classname): the
  // primitive takes it through a variant, as Kbd does (test/server-render.test.tsx).
  it("lets a role replace the size, line height, weight and tracking before it", () => {
    expect(cn("text-sm text-primary-foreground", "text-palette-label")).toBe(
      "text-primary-foreground text-palette-label",
    );
    expect(cn("text-xs leading-4 text-muted-foreground", "text-palette-label-sm")).toBe(
      "text-muted-foreground text-palette-label-sm",
    );
    expect(cn("font-medium tracking-tight", "text-palette-title")).toBe("text-palette-title");
    expect(cn("text-xs leading-4 font-medium tracking-kbd", "text-palette-label-sm")).toBe(
      "text-palette-label-sm",
    );
  });

  it("lets a later size replace a role, and keeps a later weight", () => {
    expect(cn("text-palette-body", "text-sm")).toBe("text-sm");
    expect(cn("text-palette-body", "font-semibold")).toBe("text-palette-body font-semibold");
  });
});

describe("cn with the theme's own shadow, aspect and tracking tokens", () => {
  it("registers every one in globals.css", () => {
    expect(themeNames("shadow")).toEqual([...SHADOW_TOKENS].sort());
    expect(themeNames("aspect")).toEqual([...ASPECT_TOKENS].sort());
    expect(themeNames("tracking")).toEqual([...TRACKING_TOKENS].sort());
  });

  it("merges them with the built-in scale", () => {
    expect(cn("shadow-sm", "shadow-card")).toBe("shadow-card");
    expect(cn("shadow-primary-action", "shadow-none")).toBe("shadow-none");
    expect(cn("shadow-card", "shadow-black/20")).toBe("shadow-card shadow-black/20");
    expect(cn("aspect-square", "aspect-card")).toBe("aspect-card");
    expect(cn("tracking-tight", "tracking-kbd")).toBe("tracking-kbd");
  });
});
