import { parse } from "yaml";

// Reads the tokens in DESIGN.md, with each color role resolved to its value.

type Type = {
  fontFamily: string;
  fontSize: string;
  fontWeight: number;
  lineHeight: number;
  letterSpacing?: string;
};
type ColorGroup = { [name: string]: string | ColorGroup };
type Tokens = {
  colors: ColorGroup & { light: Record<string, string>; dark: Record<string, string> };
  typography: Record<string, Type>;
  rounded: Record<string, string>;
  shadows: Record<string, string>;
  motion: Record<string, { duration: string; timingFunction: string }>;
};

export function fail(message: string): never {
  throw new Error(`DESIGN.md: ${message}`);
}

export function readTokens(design: string): Tokens {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(design)?.[1] ?? fail("has no front matter");
  const tokens: Tokens = parse(block);

  const resolve = (value: string, role: string) => {
    const path = /^\{(.+)\}$/.exec(value)?.[1] ?? fail(`${role} must point at a primitive`);
    let found: unknown = tokens;
    for (const key of path.split("."))
      found = (found as Record<string, unknown> | undefined)?.[key];
    return typeof found === "string" ? found : fail(`${role} points at a missing ${path}`);
  };
  for (const mode of ["light", "dark"] as const) {
    for (const [role, value] of Object.entries(tokens.colors[mode])) {
      tokens.colors[mode][role] = resolve(value, `${mode}.${role}`);
    }
  }
  const roles = (mode: "light" | "dark") => Object.keys(tokens.colors[mode]).sort().join();
  if (roles("light") !== roles("dark")) fail("light and dark must have the same roles");
  return tokens;
}
