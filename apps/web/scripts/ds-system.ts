import { readdirSync, readFileSync } from "node:fs";
import type { ComponentMeta } from "../components/ui/component-meta.ts";
import { generateTheme } from "./ds-theme.ts";
import { fail, readTokens } from "./ds-tokens.ts";

// What DESIGN.md and the .meta.ts files say, for the lint rules and the validator. They keep
// no list of their own, so a new token or component needs no change to either.

export const web = new URL("../", import.meta.url);
export const read = (path: string) => readFileSync(new URL(path, web), "utf8");

const design = read("DESIGN.md");
export const { colors } = readTokens(design);
export const theme = generateTheme(design);

/** The folder that holds the reusable components. */
export const folder =
  /^Reusable components live in `([^`]+)`/m.exec(design)?.[1] ??
  fail("needs a line that starts: Reusable components live in `folder`");

/** Plain form controls that only a component may use. */
export const controls = [
  ...(
    /^Pages can't use a plain (.+?), apart from/m.exec(design)?.[1] ??
    fail("needs a line that starts: Pages can't use a plain `element`, apart from")
  ).matchAll(/`(\w+)`/g),
].map(([, element = ""]) => element);

export const files = readdirSync(new URL(`${folder}/`, web));

export const metas: { file: string; meta: ComponentMeta }[] = await Promise.all(
  files
    .filter((file) => file.endsWith(".meta.ts"))
    .map(async (file) => {
      // oxlint-disable-next-line local/restricted-syntax -- reads every component's notes, including new ones
      const module = await import(new URL(`${folder}/${file}`, web).href);
      return { file, meta: Object.values(module)[0] as ComponentMeta };
    }),
);

const HEX = String.raw`#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])`;
const COLOR = String.raw`${HEX}|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]`;
/** A whole string that is a color, so "CLU #141" and "#components" pass. */
export const ONLY_COLOR = new RegExp(`^(?:${COLOR})`, "i");
export const ANY_COLOR = new RegExp(COLOR, "gi");
/** A color typed into a class, such as bg-[#333]. */
export const CLASS_COLOR = new RegExp(String.raw`\[(?:${COLOR})`, "i");

const TOKEN = String.raw`--(?:color|font|text|radius|shadow|ease|transition-duration)-[\w-]+`;
export const TOKEN_DECLARED = new RegExp(String.raw`(?<![\w(-])(${TOKEN})\s*:`, "g");
const TOKEN_USED = new RegExp(String.raw`\(\s*(${TOKEN})`, "g");
const known = new Set(theme.match(/--[\w-]+/g));

export function unknownTokens(text: string) {
  return [...text.matchAll(TOKEN_USED)].flatMap(([, name = ""]) => (known.has(name) ? [] : [name]));
}

/** Says what to use instead of a raw color. Several roles can share a value, so it never picks one. */
export function colorAdvice(value: string) {
  const short = /^#([\da-f])([\da-f])([\da-f])$/i.exec(value);
  const digits = short?.slice(1).map((digit) => digit + digit);
  const hex = (digits ? "#" + digits.join("") : value).toLowerCase();
  const matches = (["light", "dark"] as const).flatMap((mode) => {
    const roles = Object.keys(colors[mode]).filter((role) => colors[mode][role] === hex);
    return roles.length ? [`${roles.join(", ")} (${mode})`] : [];
  });
  const same = matches.length ? ` This one matches ${matches.join(" and ")}.` : "";
  return `Raw color. Use a role from DESIGN.md, chosen by its job.${same}`;
}
