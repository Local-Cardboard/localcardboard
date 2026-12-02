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
} from "@/db/fold";
import { rows, type TimedRead } from "@/db/query";
import { cardPrinting, exactNamesOf, flavorNameOf } from "@/db/schema";
import { isShown } from "@/db/shown-printings";
import { postgresPattern } from "@/lib/search/patterns";
import { readAnyLength, readSearch, type Part, type Term } from "@/lib/search/reader";
import { asNameWord } from "@/lib/search/words";
import type { WordGroup } from "./word-group";

// Names: plain words, quoted phrases, `!` exact names and `name:`, each a `name` term.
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
// pattern runs over the whole name as written, faces joined by " // " and accents kept:
// on Scryfall name:/^lightning bolt$/ finds only Lightning Bolt, and name:/lim-dul/
// nothing. In each, a typed mark is read as Scryfall reads it (marksAsRead): on Scryfall
// !“Urza’s Saga” finds Urza's Saga (Nov 23, 2026), and name:/human–time/ Human—Time Lord
// Meta-Crisis (Nov 24, 2026). Research note §2, "Exact names and quoted phrases" (#617).
//
// Each but a pattern also matches the printing's flavour name, as on Scryfall (research
// note §2, "Flavour names"; #614): `felix` finds Barrowgoyf by its sld 2702 printing,
// "Feral Felix" (Nov 24, 2026). A plain word matches inside the whole flavour name,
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
  // `fire // ice` finds Fire // Ice and Sword of Fire and Ice (#184), and on Scryfall
  // t:dragon date<2026-11-01 `…`, `!` and `!"%"` give its 428 cards (Nov 24, 2026; #620).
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

// A phrase of spaces alone matches every name: on Scryfall t:dragon date<2026-11-01 " "
// gives its 428 cards (Nov 24, 2026; #620).
function phraseCondition(read: string, matched: string): SQL {
  const phrase = phraseAsMatched(read);
  if (phrase === null) return sql`FALSE`;
  if (phrase.trim() === "") return sql`TRUE`;
  const folded = foldName(sql`${read}::text`);
  const typed = phraseCaseFolded(sql`${phrase}::text`);
  const holds = (text: SQL) => sql`strpos(${phraseCaseFolded(text)}, ${typed}) > 0`;
  const inName = sql`(${cardPrinting.foldedName} LIKE '%' || ${folded} || '%'
    AND ${holds(sql`${cardPrinting.name}`)})`;
  // Null for a printing whose back face alone has a flavour name, which a minus sign
  // would otherwise leave out.
  const inFront = sql`COALESCE(${holds(flavorName.front)}, FALSE)`;
  const flavorNameMatches = flavorNameHolds(folded, inFront);
  const inFlavorName = hasTrigram(matched) ? flavorNameMatches : foundOnce(flavorNameMatches);
  return sql`(${inName} OR ${inFlavorName})`;
}

// A word of fewer than three letters and digits has no trigram, so the folded name index
// returns every printing for it, and testing each one's flavour name there took about
// half as long again as finding the flavour names once (decision 120).
function hasTrigram(matched: string): boolean {
  return matched.replace(/[^a-z0-9]/g, "").length >= 3;
}

// The printings that meet `condition`, found once, which Postgres does through the
// present fields index.
function foundOnce(condition: SQL): SQL {
  return sql`${cardPrinting.scryfallId} IN (
    SELECT ${cardPrinting.scryfallId} FROM ${cardPrinting} WHERE ${condition})`;
}

const flavorName = flavorNameOf(cardPrinting);

export function exactNameInput(value: string) {
  const read = marksAsRead(value);
  return { matched: nameWordAsMatched(read), letters: nameLettersAsRead(read) };
}

export function exactNameCondition({
  matched,
  letters,
}: {
  matched: string | SQL;
  letters: string | SQL;
}): SQL {
  if (matched === "") return sql`TRUE`;
  const isName = sql`${exactNamesOf(cardPrinting)} @> ARRAY[${matched}::text]`;
  const isFlavorName = sql`${nameAsMatched(flavorName.whole)} = ${matched}`;
  const inFlavorName = flavorNameIs(foldName(sql`${letters}::text`), isFlavorName);
  const empty = typeof matched === "string" ? sql`` : sql`${matched} = '' OR `;
  return sql`(${empty}${isName} OR ${inFlavorName})`;
}

// The first two tests are the ones the folded flavour name index answers; every flavour
// name that `test` accepts passes them too.
function flavorNameHolds(folded: SQL, test: SQL): SQL {
  return sql`(${flavorName.present} AND ${flavorName.folded} LIKE '%' || ${folded} || '%'
    AND ${test})`;
}

// For an exact name: the flavour name folds to `folded` whole, which the folded flavour
// name index answers however short it is, where its LIKE read all 711 flavour names for
// one of under three letters (`!x` took 25 ms; LOC-156). Every flavour name `test`
// accepts passes it too: foldName keeps the letters and digits of what nameAsMatched
// keeps.
function flavorNameIs(folded: SQL, test: SQL): SQL {
  return sql`(${flavorName.present} AND ${flavorName.folded} = ${folded} AND ${test})`;
}

// "Did you mean" (spec #35 user story 4). The search's typed name words:
// plain words and quoted phrases, not `name:`, `!` or a pattern, as Scryfall offers one
// only for these (`lightening -t:instant` gets "lightning", `name:lightening` and
// `!"lightening bolt"` nothing; Nov 2, 2026). Only those in the "and" at the search's
// top: not negated, not in an "or", and not in brackets, for which Scryfall offers none
// (`(lightening bolt) -t:creature`, `t:instant (lightening bolt)`; Nov 3, 2026). A term
// search reads as the name word of its whole text (asNameWord) is one: o>rnithopterr
// (LOC-169).
function typedNameWords(search: Part): Term[] {
  return topParts(search).filter((part): part is Term => {
    if (part.type !== "term") return false;
    const word = asNameWord(part) ?? part;
    // Typed with no word before it, as `name:` is.
    return (
      word.word === "name" &&
      word.typed === "" &&
      !word.exact &&
      word.form !== "regex" &&
      !word.negated
    );
  });
}

// The parts of the "and" at the search's top, or the search itself.
function topParts(search: Part): Part[] {
  return search.type === "group" && search.join === "and" && !search.negated
    ? search.parts
    : [search];
}

// A suggestion is at least this similar to the name words, by pg_trgm's similarity of
// their trigrams: `lightening bolt` is 0.72 from Lightning Bolt, `bonecrusher gaint`
// 0.64 from Bonecrusher Giant, while below it are mostly wrong guesses (`brainstrom`
// is 0.47 from Brainstone, `thrax` 0.44 from Thrash; Nov 2, 2026).
const SUGGESTION_SIMILARITY = 0.5;

// The lookup finds names through the folded name index, whose trigrams ignore word
// order and spaces less kindly: `boltlightening` is 0.37 inside `lightningbolt`, so
// the bar for being looked at is lower than for being suggested.
const LOOKUP_WORD_SIMILARITY = 0.3;

// The lookup takes about 0.15 s on the full card database (Nov 2, 2026).
const SUGGESTION_TIME_LIMIT_MS = 1_000;

// A "did you mean": the name to suggest, and the corrected search its link runs.
export interface DidYouMean {
  name: string;
  // The search text with the typed name words replaced and the rest kept as typed. It
  // never carries the search area, which sits beside the text (decision 73).
  search: string;
}

// The name or face name most like the search's typed name words, among the shown
// printings the search's `extras` rule allows, for a search that found no card at all,
// and `text`, the search `search` was read from, corrected to it. `search` has every
// term, the display options and the ignored terms too. Undefined without name
// words, when no name comes close enough, or when the words alone match such a
// printing, as then the rest of the search found nothing, which no spelling fixes. Also
// undefined when the corrected search is longer than the reader takes (decision 71): a
// name longer than its typo can push a search at the limit past it. A card's faces are
// each a name, so `emeritus of conflct` gets Emeritus of Conflict. Stopped past
// SUGGESTION_TIME_LIMIT_MS.
export async function suggestCorrection(
  read: TimedRead,
  search: Part,
  extras: SQL,
  text: string,
): Promise<DidYouMean | undefined> {
  const words = typedNameWords(search);
  if (words.length === 0) return undefined;
  const name = await suggestedName(read, words, extras);
  if (name === undefined) return undefined;
  const rest = topParts(search).filter((part) => !words.includes(part as Term) && !leftOut(part));
  const corrected = correctedSearch(text, rest, name);
  return readSearch(corrected).ok ? { name, search: corrected } : undefined;
}

// Whether the link leaves the part out: a term the search ignored, but for one a later
// one of its word replaces, which can still count (unique:art's extras,
// display-options.ts); or brackets of only such terms.
function leftOut(part: Part): boolean {
  if (part.type === "group") return part.parts.every(leftOut);
  return part.treatment.kind !== "searched" && part.treatment.kind !== "replaced";
}

async function suggestedName(
  read: TimedRead,
  words: Term[],
  extras: SQL,
): Promise<string | undefined> {
  // A name word asNameWord makes is compared without its comparison, which no name holds:
  // o>rnithopterr as ornithopterr.
  const typedWords = words.map(({ typed, value }) => `${typed}${value}`).join(" ");
  const typed = sql`${typedWords}::text`;
  const spaced = nameLowered(typed);
  const folded = foldName(typed);
  const face = sql`face`;
  const spacedFace = nameLowered(face);
  const foldedFace = foldName(face);
  const score = sql`similarity(${spaced}, ${spacedFace})`;
  const faces = sql`unnest(string_to_array(${cardPrinting.name}, ' // ') || ${cardPrinting.name})`;
  const wordsMatch = sql.join(
    words.map((word) => nameCondition(asNameWord(word) ?? word)),
    sql` AND `,
  );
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
    ORDER BY score DESC, ${foldedFace}, face
    LIMIT 1`;
  const setting = {
    name: "pg_trgm.word_similarity_threshold",
    value: String(LOOKUP_WORD_SIMILARITY),
  };
  const [best] = await read((tx) => rows<{ name: string }>(tx, query), {
    maxMs: SUGGESTION_TIME_LIMIT_MS,
    setting,
  });
  return best?.name;
}

// The search with its typed name words replaced by `name`, as Scryfall's link writes it
// (research note §2, "Did you mean"; measured Nov 3, 2026): the name first, then the
// rest of the search in its order, so `t:instant -t:creature lightening c:r bolt` gives
// `lightning bolt t:instant -t:creature c:r`. Each other part of the search's top "and"
// stays as typed, joined by a space: an `and` typed between them goes, as in Scryfall's
// link (`t:instant and lightening and bolt` gives `lightning bolt t:instant`; Nov 4),
// and so does a term the search ignored (`lightening bolt kw:fly`), as leftOut says. The
// display options stay, where Scryfall's link drops them or Scryfall offers none
// (decision 73).
function correctedSearch(text: string, rest: Part[], name: string): string {
  const kept = rest.map(({ span }) => text.slice(span.start, span.end));
  return [spelledForLink(name), ...kept].join(" ");
}

// `name` as Scryfall's link spells it (measured Nov 3, 2026): in small letters, as plain
// words even when typed in quotes, and without the name's own `"` and `:`, so Henzie
// "Toolbox" Torre gives `henzie toolbox torre` and Circle of Protection: Red gives
// `circle of protection red`. In quotes when plain words would still read as something
// else, or when a word starts with `'`, which a mark in the rest of the search would
// close: `light 'em up -o:don't` reads `'em up -o:don'` as one phrase (#558).
function spelledForLink(name: string): string {
  const lower = name.toLowerCase().replace(/[":]/g, "");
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
  const plain =
    !/(^|[\s/])'/.test(lower) &&
    skipped.length === 0 &&
    words.length === parts.length &&
    words.join(" ") ===
      lower
        .split(/[\s/]+/)
        .filter(Boolean)
        .join(" ");
  return plain ? lower : `"${lower}"`;
}
