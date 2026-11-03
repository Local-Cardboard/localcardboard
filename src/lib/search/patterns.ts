// Scryfall's regular expressions (`/…/`), rewritten for PostgreSQL's engine, which is
// the engine Scryfall itself appears to run (spec #35, "Matching rules"; research
// note §2, "Regular expressions"). No database here: the patterns for names, type
// lines, rules text and flavour text all come through this one rewriting. Whether a
// pattern is valid only PostgreSQL can say, so search asks it.
//
// The result is an ARE for `~` or `~*`. It opens with embedded options: `i` for case,
// and `n` so `.` doesn't match a newline and `^` and `$` match at each line, as
// Scryfall's regex page says ("newline-sensitive").
export function postgresPattern(scryfall: string): string {
  let out = "(?in)";
  // Capturing groups opened so far, for \smr's back-reference.
  let groups = 0;
  let i = 0;
  while (i < scryfall.length) {
    const char = scryfall[i]!;
    if (char === "[") {
      const end = bracketEnd(scryfall, i);
      out += scryfall.slice(i, end);
      i = end;
    } else if (char === "\\") {
      const shorthand = SHORTHAND.exec(scryfall.slice(i))?.[0];
      if (shorthand === "\\smr") {
        groups += 1;
        out += `(${SHORTHANDS["\\sm"]})\\${groups}`;
      } else if (shorthand) {
        out += SHORTHANDS[shorthand];
      } else {
        const next = scryfall[i + 1] ?? "";
        // In PostgreSQL \b is a backspace; Scryfall's \b is a word boundary, PostgreSQL's \y.
        out += next === "b" ? "\\y" : `\\${next}`;
      }
      i += shorthand?.length ?? 2;
    } else {
      if (char === "(" && scryfall[i + 1] !== "?") groups += 1;
      out += char;
      i += 1;
    }
  }
  return out;
}

// Scryfall's shorthands (its regex page, "Scryfall Extensions"). Which symbols count as
// mana, coloured, hybrid or Phyrexian follows Scryfall's symbology list
// (api.scryfall.com/symbology, Oct 30, 2026). The regex page names {P} as Phyrexian,
// but {P} is now Bloomburrow's paw print, and Scryfall's o:/\smp/ leaves it out (42
// cards, none saying only {P}; Oct 30, 2026). Each is a group, so a quantifier after
// it repeats all of it.
const MANA_SYMBOL =
  "[0-9]+|[WUBRGCSXYZLH½∞]|H[WR]|[WUBRG]\\/[WUBRG](?:\\/P)?|[2C]\\/[WUBRG]|[WUBRGC]\\/P";
const COLOURED_SYMBOL = "[WUBRG]|H[WR]|[WUBRG]\\/[WUBRG](?:\\/P)?|[2C]\\/[WUBRG]|[WUBRG]\\/P";
// Monocoloured Phyrexian symbols aren't hybrid, Scryfall says.
const HYBRID_SYMBOL = "[WUBRG]\\/[WUBRG](?:\\/P)?|[2C]\\/[WUBRG]";
const PHYREXIAN_SYMBOL = "H|[WUBRGC]\\/P|[WUBRG]\\/[WUBRG]\\/P";
// A power or toughness: 3, X or *; a boost, +3 or +X; rules text writes -1/-1 with a
// hyphen, and one card with a minus sign.
const AMOUNT = "(?:[0-9]+|X|\\*)";
const BOOST = "(?:[0-9]+|X)";

const SHORTHANDS: Record<string, string> = {
  "\\sm": `(?:\\{(?:${MANA_SYMBOL})\\})`,
  "\\sc": `(?:\\{(?:${COLOURED_SYMBOL})\\})`,
  "\\ss": "(?:\\{[^{}]+\\})",
  "\\smh": `(?:\\{(?:${HYBRID_SYMBOL})\\})`,
  "\\smp": `(?:\\{(?:${PHYREXIAN_SYMBOL})\\})`,
  "\\spt": `(?:${AMOUNT}\\/${AMOUNT})`,
  "\\spp": `(?:\\+${BOOST}\\/\\+${BOOST})`,
  "\\smm": `(?:[-−]${BOOST}\\/[-−]${BOOST})`,
};
// The longest first, so \smr isn't read as \sm and an r. \smr is a mana symbol, then
// the same one again, by a back-reference to the group around the first ({G}{G}).
const SHORTHAND = /^\\(?:smr|smh|smp|smm|spt|spp|sm|sc|ss)/;

// Where the bracket expression opening at `start` ends: past its `]`, or the end of
// the pattern when nothing closes it. Inside one, escapes keep their meaning (\b is
// a backspace there in both engines), a `]` first is a literal, and `[:alpha:]`,
// `[.x.]` and `[=x=]` hold their own brackets.
function bracketEnd(pattern: string, start: number): number {
  let i = start + 1;
  if (pattern[i] === "^") i += 1;
  if (pattern[i] === "]") i += 1;
  while (i < pattern.length) {
    const char = pattern[i]!;
    if (char === "]") return i + 1;
    if (char === "\\") {
      i += 2;
    } else if (char === "[" && ":.=".includes(pattern[i + 1] ?? "]")) {
      const close = pattern.indexOf(`${pattern[i + 1]}]`, i + 2);
      i = close === -1 ? pattern.length : close + 2;
    } else {
      i += 1;
    }
  }
  return pattern.length;
}
