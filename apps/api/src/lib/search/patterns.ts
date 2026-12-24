// Scryfall's regular expressions (`/…/`), rewritten for PostgreSQL's engine, which is
// the engine Scryfall itself appears to run (spec #35, "Matching rules"; research
// note §2, "Regular expressions"). No database here: the patterns for names, type
// lines, rules text and flavour text all come through this one rewriting. Whether a
// pattern is valid only PostgreSQL can say, so search asks it.
//
// The result is an ARE for `~` or `~*`. It opens with embedded options: `i` for case,
// and `n` so `.` doesn't match a newline and `^` and `$` match at each line, as
// Scryfall's regex page says ("newline-sensitive").
//
// \smr adds a group of its own, so a number the player types names another group in the
// result than in what they typed.
export function postgresPattern(scryfall: string): string {
  let out = "(?in)";
  let groups = 0;
  // The number each of the player's own groups has in the result.
  const typed: number[] = [];
  // Whether each parenthesis still open is a lookaround's. PostgreSQL numbers no group in one.
  const open: boolean[] = [];
  let i = 0;
  while (i < scryfall.length) {
    const char = scryfall[i]!;
    let read = 1;
    if (char === "[") {
      read = bracketEnd(scryfall, i) - i;
      out += scryfall.slice(i, i + read);
    } else if (scryfall.startsWith("(?#", i)) {
      const close = scryfall.indexOf(")", i);
      read = (close === -1 ? scryfall.length : close + 1) - i;
      out += scryfall.slice(i, i + read);
    } else if (char === "\\") {
      const rest = scryfall.slice(i);
      const shorthand = SHORTHAND.exec(rest)?.[0];
      const number = BACK_REFERENCE.exec(rest)?.[1];
      read = shorthand?.length ?? (number ? number.length + 1 : 2);
      if (shorthand === "\\smr") {
        const own = groups + 1;
        if (!open.includes(true)) groups = own;
        // The outer group keeps a digit after it from joining the number.
        out += `(?:(${SHORTHANDS["\\sm"]})\\${own})`;
      } else if (shorthand) {
        out += SHORTHANDS[shorthand];
      } else if (number) {
        // Any other number stays: an octal character, or the group of a \smr.
        out += `\\${typed[Number(number) - 1] ?? number}`;
      } else {
        const next = scryfall[i + 1] ?? "";
        // In PostgreSQL \b is a backspace; Scryfall's \b is a word boundary, PostgreSQL's \y.
        out += next === "b" ? "\\y" : `\\${next}`;
      }
    } else {
      if (char === "(") {
        if (scryfall[i + 1] !== "?" && !open.includes(true)) typed.push((groups += 1));
        open.push(/^\(\?<?[=!]/.test(scryfall.slice(i, i + 4)));
      } else if (char === ")") {
        open.pop();
      }
      out += char;
    }
    i += read;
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
const SHORTHAND = /^\\(?:smr|smh|smp|smm|spt|spp|sm|sc|ss)/;
// PostgreSQL reads every digit after the backslash at once, so \12 is never \1 and a 2.
const BACK_REFERENCE = /^\\([1-9][0-9]*)/;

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
