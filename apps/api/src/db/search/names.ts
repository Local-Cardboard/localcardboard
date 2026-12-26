import { sql, type SQL } from "drizzle-orm";
import {
  foldName,
  holdsControlCharacter,
  marksAsRead,
  nameAsMatched,
  nameLettersAsRead,
  nameLowered,
  nameWordAsMatched,
  phraseAsMatched,
  phraseCaseFolded,
  phraseValueCaseFolded,
} from "@/db/fold";
import { cardName } from "@/db/card-names";
import { rows, type TimedRead } from "@/db/query";
import { cardPrinting, flavorNameOf } from "@/db/schema";
import { isShown } from "@/db/shown-printings";
import { postgresPattern } from "@/lib/search/patterns";
import { readAnyLength, readSearch, type Part, type Term } from "@/lib/search/reader";
import { asNameWord } from "@/lib/search/words";
import { exactNameCondition, exactNameInput } from "./exact-name-check";
import { extraByName } from "./extras";
import { hasTrigram } from "./sql-helpers";
import type { WordGroup } from "./word-group";

export function requiresNameFragment(part: Part): boolean {
  if (part.negated) return false;
  if (part.type === "group") return part.join === "and" && part.parts.some(requiresNameFragment);
  return part.word === "name" && part.form !== "regex" && /[a-z0-9]{4}/i.test(part.value);
}

export const nameWords: WordGroup = {
  conditions: { name: nameCondition },
};

// Name words, as Scryfall matches them (research note §2). A plain word matches inside
// names, ignoring accents, capitals, spaces and the marks Scryfall drops
// (nameWordAsMatched), so `limdul` finds Lim-Dûl the Necromancer and `bolt` finds
// Boltwing Marauder, while `+` finds +2 Mace alone. An exact name (`!`) is a whole name
// or one face's name, read the same way, so `!"lim dul's hex"` finds Lim-Dûl's Hex and
// `!wasteland` Waste Land too. A quoted phrase matches inside the whole name as written,
// capitals aside (phraseAsMatched), so `"lim-dul"` and `"lim dûl"` find nothing. A
// pattern runs over the whole name as written, faces joined by " // " and accents kept,
// so name:/lim-dul/ finds nothing. In each, a typed mark is read as Scryfall reads it
// (marksAsRead), so !“Urza’s Saga” finds Urza's Saga. Research note §2, "Exact names and
// quoted phrases" (#617).
//
// Each but a pattern also matches the printing's flavour name, as on Scryfall (research
// note §2, "Flavour names"; #614). A plain word matches inside the whole flavour name,
// every face's, and a quoted phrase inside the front face's alone; an exact name is the
// whole flavour name, not one face's.
function nameCondition(term: Term): SQL {
  if (term.exact) return exactNameCondition(exactNameInput(term.value));
  const read = marksAsRead(term.value);
  if (term.form === "regex") {
    const pattern = postgresPattern(read);
    return sql`${cardPrinting.name} ~ ${pattern}`;
  }
  const matched = nameWordAsMatched(read);
  if (term.form === "quoted" && !term.exact) return phraseCondition(read, matched);
  const value = sql`${nameLettersAsRead(read)}::text`;
  // A word or an exact name of nothing but what a name word drops matches every name:
  // `fire // ice` finds Fire // Ice and Sword of Fire and Ice (#184), and `…`, `!` and
  // `!"%"` find every card, as on Scryfall (#620).
  if (matched === "") return sql`TRUE`;
  if (holdsControlCharacter(read)) return sql`FALSE`;
  const folded = foldName(value);
  const holdsMoreThanLettersAndDigits = /[^a-z0-9]/.test(matched);
  const within = (text: SQL) => sql`strpos(${nameAsMatched(text)}, ${matched}) > 0`;
  const inName = sql`${cardPrinting.foldedName} LIKE '%' || ${folded} || '%'`;
  const nameMatches = holdsMoreThanLettersAndDigits
    ? sql`(${inName} AND ${within(sql`${cardPrinting.name}`)})`
    : inName;
  const test = holdsMoreThanLettersAndDigits ? within(flavorName.whole) : sql`TRUE`;
  const flavorNameMatches = flavorNameHolds(folded, test);
  const inFlavorName = hasTrigram(matched) ? flavorNameMatches : foundOnce(flavorNameMatches);
  return sql`(${nameMatches} OR ${inFlavorName})`;
}

// A phrase of spaces alone matches every name, as on Scryfall (#620).
function phraseCondition(read: string, matched: string): SQL {
  const phrase = phraseAsMatched(read);
  if (phrase === null) return sql`FALSE`;
  if (phrase.trim() === "") return sql`TRUE`;
  const folded = foldName(sql`${read}::text`);
  const typed = sql`${phraseValueCaseFolded(phrase)}::text`;
  const holds = (text: SQL) => sql`strpos(${phraseCaseFolded(text)}, ${typed}) > 0`;
  const inName = sql`(${cardPrinting.foldedName} LIKE '%' || ${folded} || '%'
    AND ${holds(sql`${cardPrinting.name}`)})`;
  const inFront = sql`COALESCE(${holds(flavorName.front)}, FALSE)`;
  const flavorNameMatches = flavorNameHolds(folded, inFront);
  const inFlavorName = hasTrigram(matched) ? flavorNameMatches : foundOnce(flavorNameMatches);
  return sql`(${inName} OR ${inFlavorName})`;
}

function foundOnce(condition: SQL): SQL {
  return sql`${cardPrinting.scryfallId} IN (
    SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting} WHERE ${condition})`;
}

const flavorName = flavorNameOf(cardPrinting);

function flavorNameHolds(folded: SQL, test: SQL): SQL {
  return sql`(${flavorName.present} AND ${flavorName.folded} LIKE '%' || ${folded} || '%'
    AND ${test})`;
}

// "Did you mean" (spec #35 user story 4). The search's typed name words:
// plain words and quoted phrases, not `name:`, `!` or a pattern, as Scryfall offers one
// only for these (`lightening -t:instant` gets "lightning", `name:lightening` and
// `!"lightening bolt"` nothing). Only those in the "and" at the search's top: not
// negated, not in an "or", and not in brackets, for which Scryfall offers none. A term
// search reads as the name word of its whole text (asNameWord) is one: o>rnithopterr
// (LOC-169).
export function typedNameWords(search: Part): Term[] {
  return topParts(search).filter((part): part is Term => {
    if (part.type !== "term") return false;
    const word = asNameWord(part) ?? part;
    return (
      word.word === "name" &&
      word.typed === "" &&
      !word.exact &&
      word.form !== "regex" &&
      !word.negated
    );
  });
}

function topParts(search: Part): Part[] {
  return search.type === "group" && search.join === "and" && !search.negated
    ? search.parts
    : [search];
}

export const SUGGESTION_SIMILARITY = 0.5;

// The lookup finds names through the folded name index, whose trigrams ignore word
// order and spaces less kindly: `boltlightening` is 0.37 inside `lightningbolt`, so
// the bar for being looked at is lower than for being suggested.
const LOOKUP_WORD_SIMILARITY = 0.3;

const SUGGESTION_TIME_LIMIT_MS = 1_000;

export interface DidYouMean {
  name: string;
  search: string;
}

export async function suggestCorrection(
  read: TimedRead,
  search: Part,
  extras: SQL,
  text: string,
  defaultExtras = false,
): Promise<DidYouMean | undefined> {
  const words = typedNameWords(search);
  if (words.length === 0) return undefined;
  const name = await suggestedName(read, words, extras, defaultExtras);
  return name === undefined ? undefined : correction(search, text, words, name);
}

export function correction(
  search: Part,
  text: string,
  words: Term[],
  name: string,
): DidYouMean | undefined {
  const rest = topParts(search).filter((part) => !words.includes(part as Term) && !leftOut(part));
  const spelled = spelledForLink(name);
  if (spelled === undefined) return undefined;
  const corrected = correctedSearch(text, rest, spelled);
  const reading = readSearch(corrected);
  if (!reading.ok || !reading.root) return undefined;
  // With the name words gone, a quote mark that was a space can open a phrase, and one that
  // opened a phrase can be a space (Reader's strayQuote). The rest then asks for other cards.
  const kept = topParts(reading.root).slice(-rest.length);
  if (rest.length > 0 && meaningOf(kept) !== meaningOf(rest)) return undefined;
  return { name, search: corrected };
}

// What parts of a search ask for, wherever they stand. Not their treatments, some of which
// come from the rest of the search or the database.
function meaningOf(parts: Part[]): string {
  return JSON.stringify(parts, (key, value) =>
    key === "span" || key === "treatment" ? undefined : value,
  );
}

function leftOut(part: Part): boolean {
  if (part.type === "group") return part.parts.every(leftOut);
  return part.treatment.kind !== "searched" && part.treatment.kind !== "replaced";
}

function plainCardNameCondition(term: Term): SQL {
  const read = marksAsRead(term.value);
  const matched = nameWordAsMatched(read);
  if (matched === "") return sql`TRUE`;
  if (holdsControlCharacter(read)) return sql`FALSE`;
  const folded = foldName(sql`${nameLettersAsRead(read)}::text`);
  const inName = sql`${cardName.folded} LIKE '%' || ${folded} || '%'`;
  return /[^a-z0-9]/.test(matched)
    ? sql`(${inName} AND strpos(${nameAsMatched(sql`${cardName.name}`)}, ${matched}) > 0)`
    : inName;
}

// Same as nameCondition for a plain word, without foundOnce: used only when filtering
// the small set of printings with a flavour name after a candidate has already been found.
function plainNameOrFlavorCondition(term: Term): SQL {
  const read = marksAsRead(term.value);
  const matched = nameWordAsMatched(read);
  if (matched === "") return sql`TRUE`;
  if (holdsControlCharacter(read)) return sql`FALSE`;
  const folded = foldName(sql`${nameLettersAsRead(read)}::text`);
  const holdsMoreThanLettersAndDigits = /[^a-z0-9]/.test(matched);
  const within = (text: SQL) => sql`strpos(${nameAsMatched(text)}, ${matched}) > 0`;
  const inName = sql`${cardPrinting.foldedName} LIKE '%' || ${folded} || '%'`;
  const nameMatches = holdsMoreThanLettersAndDigits
    ? sql`(${inName} AND ${within(sql`${cardPrinting.name}`)})`
    : inName;
  const test = holdsMoreThanLettersAndDigits ? within(flavorName.whole) : sql`TRUE`;
  return sql`(${nameMatches} OR ${flavorNameHolds(folded, test)})`;
}

async function suggestedName(
  read: TimedRead,
  words: Term[],
  extras: SQL,
  defaultExtras: boolean,
): Promise<string | undefined> {
  const typedWords = words.map(({ typed, value }) => `${typed}${value}`).join(" ");
  const typed = sql`${typedWords}::text`;
  const spaced = nameLowered(typed);
  const folded = foldName(typed);
  const setting = {
    name: "pg_trgm.word_similarity_threshold",
    value: String(LOOKUP_WORD_SIMILARITY),
  };
  const resolved = words.map((word) => asNameWord(word) ?? word);
  if (defaultExtras && resolved.every((word) => word.form === "plain")) {
    const face = sql`u.f`;
    const score = sql`similarity(${spaced}, ${nameLowered(face)})`;
    const faces = sql`unnest(string_to_array(${cardName.name}, ' // ') || ${cardName.name}) AS u (f)`;
    const cardNameWordsMatch = sql.join(resolved.map(plainCardNameCondition), sql` AND `);
    const flavorWordsMatch = sql.join(resolved.map(plainNameOrFlavorCondition), sql` AND `);
    // Correlating best.name IS NOT NULL inside NOT EXISTS keeps the flavour-name check
    // from running unless a candidate was found, while staying a single timed statement.
    const query = sql`
      WITH best AS MATERIALIZED (
        SELECT f AS name FROM (
          SELECT ${face} AS f, ${score} AS score
          FROM ${cardName}, ${faces}
          WHERE ${cardName.face} = ${cardName.name}
            AND ${folded} <> '' AND ${folded} <% ${cardName.folded}
        ) AS candidates
        WHERE score >= ${SUGGESTION_SIMILARITY}
          AND NOT EXISTS (
            SELECT FROM ${cardName}
            WHERE ${cardName.face} = ${cardName.name} AND ${cardNameWordsMatch})
        ORDER BY score DESC, ${foldName(sql`f`)} COLLATE "C", f COLLATE "C"
        LIMIT 1
      )
      SELECT best.name FROM best
      WHERE NOT EXISTS (
        SELECT FROM ${cardPrinting}
        WHERE best.name IS NOT NULL
          AND ${isShown} AND NOT ${extraByName} AND ${flavorName.present} AND ${flavorWordsMatch})`;
    const [best] = await read((tx) => rows<{ name: string }>(tx, query), {
      maxMs: SUGGESTION_TIME_LIMIT_MS,
      setting,
    });
    return best?.name;
  }
  const face = sql`face`;
  const spacedFace = nameLowered(face);
  const foldedFace = foldName(face);
  const score = sql`similarity(${spaced}, ${spacedFace})`;
  const faces = sql`unnest(string_to_array(${cardPrinting.name}, ' // ') || ${cardPrinting.name})`;
  const wordsMatch = sql.join(resolved.map(nameCondition), sql` AND `);
  const query = sql`
    SELECT face AS name FROM (
      SELECT face, ${score} AS score
      FROM ${cardPrinting}, ${faces} AS face
      WHERE ${folded} <> '' AND ${folded} <% ${cardPrinting.foldedName}
        AND ${isShown} AND ${extras}
    ) AS candidates
    WHERE score >= ${SUGGESTION_SIMILARITY}
      AND NOT EXISTS (
        SELECT FROM ${cardPrinting} WHERE ${isShown} AND ${extras} AND ${wordsMatch})
    ORDER BY score DESC, ${foldedFace} COLLATE "C", face COLLATE "C"
    LIMIT 1`;
  const [best] = await read((tx) => rows<{ name: string }>(tx, query), {
    maxMs: SUGGESTION_TIME_LIMIT_MS,
    setting,
  });
  return best?.name;
}

// The search with its typed name words replaced by the name as spelledForLink spells it,
// as Scryfall's link writes it (research note §2, "Did you mean"): the name first, then the
// rest of the search in its order, so `t:instant -t:creature lightening c:r bolt` gives
// `lightning bolt t:instant -t:creature c:r`. Each other part of the search's top "and"
// stays as typed, joined by a space: an `and` typed between them goes, as in Scryfall's
// link (`t:instant and lightening and bolt` gives `lightning bolt t:instant`),
// and so does a term the search ignored (`lightening bolt kw:fly`), as leftOut says. The
// display options stay, where Scryfall's link drops them or Scryfall offers none.
function correctedSearch(text: string, rest: Part[], spelled: string): string {
  const kept = rest.map(({ span }) => text.slice(span.start, span.end));
  return [spelled, ...kept].join(" ");
}

// `name` as Scryfall's link spells it: in small letters, as plain
// words even when typed in quotes, and without the name's own `"` and `:`, so Henzie
// "Toolbox" Torre gives `henzie toolbox torre` and Circle of Protection: Red gives
// `circle of protection red`. In quotes when plain words would still read as something
// else, or when a word starts with `'`, which a mark in the rest of the search would
// close: `light 'em up -o:don't` reads `'em up -o:don'` as one phrase (#558). A phrase finds
// only the name's own marks, so in quotes it keeps them, in single ones when it holds a `"`:
// `'meet and greet "sisay"'`. A name with both kinds of quote mark can't be written so. It
// is plain words without the `'` that starts one, which name words ignore, or no link.
function spelledForLink(name: string): string | undefined {
  const whole = name.toLowerCase();
  const lower = whole.replace(/[":]/g, "");
  if (readsAsItsWords(lower)) return lower;
  if (!whole.includes('"')) return `"${whole}"`;
  if (!whole.includes("'")) return `'${whole}'`;
  const bare = lower.replace(/(?<=^|[\s/])'+/g, "");
  return readsAsItsWords(bare) ? bare : undefined;
}

function readsAsItsWords(lower: string): boolean {
  const { root, skipped } = readAnyLength(lower);
  const parts =
    root?.type === "group" && root.join === "and" && !root.negated ? root.parts : [root];
  const words = parts
    .filter(
      (part): part is Term =>
        part?.type === "term" &&
        part.word === "name" &&
        part.typed === "" &&
        part.form === "plain" &&
        !part.exact &&
        !part.negated,
    )
    .map((term) => term.value);
  return (
    !/(^|[\s/])'/.test(lower) &&
    skipped.length === 0 &&
    words.length === parts.length &&
    words.join(" ") ===
      lower
        .split(/[\s/]+/)
        .filter(Boolean)
        .join(" ")
  );
}
