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
  indexedFullRulesText,
  indexedRulesText,
} from "@/db/schema";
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
function rulesTextCondition(term: Term, { narrowedByName }: SearchContext): SQL {
  const matches = someFaceMatches(rulesTextFaces(term), term);
  if (narrowedByName || term.negated || term.form === "regex") return matches;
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
function flavourTextCondition(term: Term): SQL {
  if (term.form !== "regex") return someFaceMatches(cardPrinting.faceFlavorText, term);
  const firstFace = sql`${cardPrinting.data}->'card_faces'->0->>'flavor_text'`;
  const wholeCard = sql`${cardPrinting.data}->>'flavor_text'`;
  const front = sql`coalesce(${firstFace}, ${wholeCard})`;
  const firstEntry = textMatches(sql`(${cardPrinting.faceFlavorText})[1]`, term);
  return sql`(CASE WHEN NOT COALESCE(${firstEntry}, false) THEN false
    WHEN ${cardPrinting.layout} = 'normal' THEN true
    ELSE COALESCE(${textMatches(front, term)}, false) END)`;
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
