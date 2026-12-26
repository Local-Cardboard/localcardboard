import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  escapesAsRead,
  foldAeLigature,
  foldLettersAndDigits,
  holdsControlCharacter,
  lettersLowered,
  marksAsRead,
  nameLettersAsRead,
} from "@/db/fold";
import {
  cardKeyword,
  cardPrinting,
  cardType,
  indexedFlavorText,
  indexedFullRulesText,
  indexedRulesText,
} from "@/db/schema";
import { postgresPattern } from "@/lib/search/patterns";
import { MOST_FACES } from "@/lib/scryfall/shapes";
import type { Term } from "@/lib/search/reader";
import { hasType, textValue, typesFoundBy } from "./sql-helpers";
import type { SearchContext, ValueCheck, WordGroup } from "./word-group";

// The type line and text words, as Scryfall matches them (research note §1.3, §2 and §6).
// Each test is "some face matches", never "every face": the engine's NOT around it then
// rejects a card when any face matches, as Scryfall does.
export const textWords: WordGroup = {
  conditions: {
    t: typeCondition,
    o: rulesTextCondition,
    fo: rulesTextCondition,
    kw: keywordCondition,
    ft: flavourTextCondition,
  },
  checks: { kw: keywordCheck },
};

// Normalizes a non-regex `t:` value to the lowercase form stored in card_type.lowered,
// or null when the term isn't a plain/quoted `t:` term or ends in a stray backslash.
export function plainTypeValue(term: Term): string | null {
  if (term.word !== "t" || term.form === "regex") return null;
  const typed = escapesAsRead(foldAeLigature(marksAsRead(term.value)));
  if (typed === null) return null;
  return lettersLowered(typed.replace(/\s+/g, " ").trim());
}

// `t:` matches inside the whole type line across faces, whatever its capitals. But a word
// or phrase that names a type Scryfall knows matches only that whole type, in the type
// line or given by the rules text (#101, #102). The known types are Scryfall's type
// catalogs, which each Scryfall import stores in card_type.
function typeCondition(term: Term, { narrowedByName, knownTypes }: SearchContext): SQL {
  const inside = textMatches(cardPrinting.typeLine, term);
  if (term.form === "regex") return inside;
  const type = plainTypeValue(term);
  if (type === null) return sql`false`;
  const types = typesFoundBy(type);
  const whole = hasType(types);
  if (knownTypes?.has(type)) return whole;
  const known = sql`EXISTS (SELECT 1 FROM ${cardType} WHERE ${cardType.lowered} = ${type})`;
  if (narrowedByName) return sql`(CASE WHEN ${known} THEN ${whole} ELSE ${inside} END)`;
  return sql`((NOT ${known} AND ${inside}) OR (${known} AND ${whole}))`;
}

// `o:` and `fo:` match inside one face's rules text, `o:` without reminder text and `fo:`
// with it, so a pattern can't run from one face into the other.
function rulesTextCondition(term: Term, { narrowedByName, underNegation }: SearchContext): SQL {
  const matches = someFaceMatches(rulesTextFaces(term), term);
  if (narrowedByName || term.negated || underNegation) return matches;
  if (term.form === "regex") {
    if (term.word !== "o") return matches;
    const prefilter = rulesRegexPrefilter(term.value);
    if (!prefilter) return matches;
    return sql`(${indexedRulesText(cardPrinting)} ~ ${prefilter} AND ${matches})`;
  }
  const { value, minus } = textValue(term);
  const literal = literalText(value)
    ?.split("~")
    .find((piece) => /[a-z0-9]{3}/i.test(piece));
  if (!literal) return matches;
  // A hyphen in `o:` matches both `-` and Unicode `−`, so the trigram prefilter widens
  // `-` to LIKE's single-character `_` while keeping every trigram around it. `fo:` reads
  // a hyphen as written, and its text with reminder text has an index of its own.
  const pattern = minus ? likeEscaped(literal).replaceAll("-", "_") : likeEscaped(literal);
  const indexed =
    term.word === "fo" ? indexedFullRulesText(cardPrinting) : indexedRulesText(cardPrinting);
  return sql`(${indexed} ILIKE ${`%${pattern}%`} AND ${matches})`;
}

const REGEX_SHORTHAND = /^\\(?:smr|smh|smp|smm|spt|spp|sm|sc|ss)/;

// Rewrite a Scryfall regex into a sound superset pattern for indexedRulesText (which
// joins faces with spaces and keeps Unicode minus signs) so card_printing_rules_text_idx
// can narrow candidates without any false negatives. Returns undefined when the pattern
// uses constructs whose boundary or minus-sign semantics could miss a match, or has no
// required 3-character alphanumeric run for pg_trgm to index.
function rulesRegexPrefilter(raw: string): string | undefined {
  if (raw.includes("~")) return undefined;
  const read = foldAeLigature(marksAsRead(raw));
  let rewritten = "";
  let inClass = false;
  let depth = 0;
  let hasTopLevelAlternation = false;
  let hasTopLevelTrigram = false;
  let alnumRun = 0;
  for (let i = 0; i < read.length;) {
    const ch = read[i]!;
    if (inClass) {
      alnumRun = 0;
      if (ch === "]") {
        inClass = false;
        rewritten += ch;
        i += 1;
      } else if (ch === "\\") {
        const next = read[i + 1] ?? "";
        if (/[xuU0-7\-−]/.test(next)) return undefined;
        rewritten += read.slice(i, i + 2);
        i += 2;
      } else if (ch === "[" && ":.=".includes(read[i + 1] ?? "")) {
        return undefined;
      } else if (ch === "-" || ch === "−") {
        const prev = i > 0 ? read[i - 1]! : "";
        const next = read[i + 1] ?? "";
        const isSafeRange =
          ch === "-" &&
          /[a-zA-Z0-9]/.test(prev) &&
          /[a-zA-Z0-9]/.test(next) &&
          prev.charCodeAt(0) > 45 &&
          next.charCodeAt(0) > 45;
        if (!isSafeRange) return undefined;
        rewritten += ch;
        i += 1;
      } else {
        rewritten += ch;
        i += 1;
      }
      continue;
    }
    if (ch === "[") {
      alnumRun = 0;
      inClass = true;
      rewritten += ch;
      i += 1;
      if (read[i] === "^") {
        rewritten += "^";
        i += 1;
      }
      if (read[i] === "]") {
        rewritten += "]";
        i += 1;
      }
    } else if (ch === "(") {
      alnumRun = 0;
      if (read[i + 1] === "?") {
        if (read[i + 2] !== ":") return undefined;
        rewritten += "(?:";
        i += 3;
      } else {
        rewritten += "(";
        i += 1;
      }
      depth += 1;
    } else if (ch === ")") {
      alnumRun = 0;
      depth = Math.max(0, depth - 1);
      rewritten += ")";
      i += 1;
    } else if (ch === "|") {
      alnumRun = 0;
      if (depth === 0) hasTopLevelAlternation = true;
      rewritten += "|";
      i += 1;
    } else if (ch === "\\") {
      alnumRun = 0;
      const shorthand = REGEX_SHORTHAND.exec(read.slice(i))?.[0];
      if (shorthand) {
        rewritten += shorthand;
        i += shorthand.length;
      } else {
        const next = read[i + 1] ?? "";
        if (/[AZzxuU0-7\-−]/.test(next)) return undefined;
        rewritten += read.slice(i, i + 2);
        i += 2;
      }
    } else if (ch === "^") {
      alnumRun = 0;
      rewritten += "(?:^| )";
      i += 1;
    } else if (ch === "$") {
      alnumRun = 0;
      rewritten += "(?:$| )";
      i += 1;
    } else if (ch === "-") {
      alnumRun = 0;
      rewritten += "[-−]";
      i += 1;
    } else if (ch === "−") {
      return undefined;
    } else {
      if (depth === 0 && /[a-zA-Z0-9]/.test(ch)) {
        const quant = read[i + 1];
        if (quant === "?" || quant === "*" || (quant === "{" && read[i + 2] === "0")) {
          alnumRun = 0;
        } else {
          alnumRun += 1;
          if (alnumRun >= 3) hasTopLevelTrigram = true;
        }
      } else {
        alnumRun = 0;
      }
      rewritten += ch;
      i += 1;
    }
  }
  if (inClass || hasTopLevelAlternation || !hasTopLevelTrigram) return undefined;
  return postgresPattern(rewritten);
}

// A value holding ~ reads the text with the card itself written ~ (the schema's
// withCardAsTilde), so `o:"~ enters tapped"` finds "This land enters tapped". In a pattern
// ~ is a plain character.
function rulesTextFaces(term: Term) {
  const tilde = term.value.includes("~");
  if (term.word === "fo") {
    return tilde ? cardPrinting.faceTildeFullOracleText : cardPrinting.faceFullOracleText;
  }
  return tilde ? cardPrinting.faceTildeOracleText : cardPrinting.faceOracleText;
}

// `ft:` matches inside one face's flavour text, as `o:` does. A pattern reads the front
// face's flavour text only, as Scryfall's does. A card without flavour text has nothing
// to match, so -ft: keeps it.
//
// The front face's flavour text is read from the printing's JSON only where it can change
// the answer, as reading it for every printing ran past the time limit. The flavour text
// column's first entry is a card's own or its front face's, so it decides for a normal
// layout, which has one face.
function flavourTextCondition(term: Term, { narrowedByName, underNegation }: SearchContext): SQL {
  if (term.form === "regex") {
    const firstFace = sql`${cardPrinting.data}->'card_faces'->0->>'flavor_text'`;
    const wholeCard = sql`${cardPrinting.data}->>'flavor_text'`;
    const front = sql`coalesce(${firstFace}, ${wholeCard})`;
    const firstEntry = textMatches(sql`(${cardPrinting.faceFlavorText})[1]`, term);
    return sql`(CASE WHEN NOT COALESCE(${firstEntry}, false) THEN false
      WHEN ${cardPrinting.layout} = 'normal' THEN true
      ELSE COALESCE(${textMatches(front, term)}, false) END)`;
  }
  const matches = someFaceMatches(cardPrinting.faceFlavorText, term);
  if (narrowedByName || term.negated || underNegation) return matches;
  const { value } = textValue(term);
  const literal = literalText(value);
  if (!literal || !/[a-z0-9]{3}/i.test(literal)) return matches;
  return sql`(cardinality(${cardPrinting.faceFlavorText}) > 0
    AND ${indexedFlavorText(cardPrinting)} ILIKE ${`%${likeEscaped(literal)}%`}
    AND ${matches})`;
}

// Each face text column is generated from at most MOST_FACES faces, so unrolling avoids
// a correlated `EXISTS (SELECT FROM unnest(...))` SubPlan that blocks Parallel Seq Scan.
function someFaceMatches(faces: SQLWrapper, term: Term): SQL {
  const each = Array.from({ length: MOST_FACES }, (_, i) => {
    const index = sql.raw(String(i + 1));
    return sql`COALESCE(${textMatches(sql`(${faces})[${index}]`, term)}, false)`;
  });
  return sql`(${sql.join(each, sql` OR `)})`;
}

function literalText(value: string): string | null {
  const typed = escapesAsRead(value);
  return typed === null ? null : typed.replace(/\s+/g, " ");
}

// A pattern runs over the text as written. A word or phrase matches inside it, whatever
// its capitals, a run of spaces counting as one, with its escapes read after its marks
// (escapesAsRead): o:dr\aw is o:draw.
function textMatches(text: SQLWrapper, term: Term): SQL {
  const { value, minus } = textValue(term);
  const searched = minus ? sql`replace(${text}, '−', '-')` : text;
  if (term.form === "regex") return sql`${searched} ~ ${value}`;
  const typed = literalText(value);
  if (typed === null) return sql`false`;
  const inside = `%${likeEscaped(typed)}%`;
  return sql`${searched} ILIKE ${inside}`;
}

// `kw:` matches a whole keyword ability, ignoring capitals, accents, spaces and marks, as
// the folded keywords column holds them. The engine first drops a keyword no printing
// lists (keywordCheck).
function keywordCondition(term: Term): SQL {
  const folded = typedKeywordFolded(term.value);
  return sql`(${folded} <> '' AND ${cardPrinting.foldedKeywords} LIKE '%|' || ${folded} || '|%')`;
}

// A keyword Scryfall knows is one some printing in its card file lists, digital-only
// printings included, so kw:specialize is known though no paper card has it.
function keywordCheck(term: Term): ValueCheck {
  const folded = typedKeywordFolded(term.value);
  const listed = sql`EXISTS (SELECT 1 FROM ${cardKeyword} WHERE ${cardKeyword.folded} = ${folded} AND ${folded} <> '')`;
  return {
    known: holdsControlCharacter(term.value) ? sql`FALSE` : listed,
    reason: `unknown keyword "${term.value}"`,
  };
}

function typedKeywordFolded(value: string): SQL {
  const typed = nameLettersAsRead(value);
  return foldLettersAndDigits(sql`${typed}::text`);
}

// LIKE's own marks (\, % and _) taken literally, as Scryfall takes them.
function likeEscaped(text: string): string {
  return text.replace(/[\\%_]/g, "\\$&");
}
