import { sql } from "drizzle-orm";
import { foldName } from "@/db/fold";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";
import { hasKeyword } from "./keywords";
import { CREATURE, LAND, typeLineHas } from "./type-line";
import type { WordGroup } from "./word-group";

// The card-shape nicknames (#131, part of #44): rules we write from card fields, as
// Scryfall publishes none (decision 64), measured against its counts (research note §2,
// "Card shapes"). Each reads every face's rules text with its reminder text, as
// Scryfall's do.

const fullRulesText = sql`array_to_string(${cardPrinting.faceFullOracleText}, E'\\n')`;

// A line that starts with a keyword ability: its name (the part read as the keyword),
// then the line's end; a cost of mana symbols that ends the line or meets reminder
// text, " — " (Prototype {1}{B} — 1/1) or a comma not followed by another cost (so not
// "Waterbend {5}, {T}: …"); an em dash (Escape—{3}{R}{G}, …; Ward—Pay 2 life.); a
// comma (Flying, protection from red); or reminder text. A number (Modular 1), a
// semicolon (Flying; swampwalk), a colon (Waterbend {4}: …) or more words (Protection
// from white, Affinity for artifacts) after the name don't make the line one.
const KEYWORD_LINE = String.raw`^([^,;{(—0-9]*[^,;{(—0-9 ])(?:$| (?:\{[^}]*\})+(?:$| \(| —|,(?! ?\{))|—|,| \()`;
// Keywords Scryfall doesn't count, though the line has the shape: Plot (Djinn of
// Fool's Fall, "Flying" and "Plot {3}{U}", isn't one; Nov 2, 2026).
const NOT_COUNTED = inList(["plot"]);
const lineKeyword = foldName(sql`substring(line.text from ${KEYWORD_LINE})`);
const everyLineAKeyword = sql`NOT EXISTS (
  SELECT FROM unnest(${cardPrinting.faceFullOracleText}) AS face (text),
    regexp_split_to_table(face.text, E'\\n') AS line (text)
  WHERE line.text <> '' AND NOT COALESCE(${lineKeyword} NOT IN (${NOT_COUNTED})
    AND ${cardPrinting.foldedKeywords} LIKE '%|' || ${lineKeyword} || '|%', false))`;

// The front face has rules text.
const frontHasRules = sql`btrim(COALESCE(${cardPrinting.faceFullOracleText}[1], '')) <> ''`;

// A line of modes: a bullet, Spree's "+ {cost} —" or a paw-print cost (Season of
// Gathering's "{P}{P} — …").
const MODE_LINE = String.raw`(^|\n)(•|\+ \{|(\{P\})+ —)`;

export const cardShapeWords: WordGroup = {
  isWords: {
    // A creature, on any face, and no land, with keyword abilities alone: rules text on
    // its front face, and every line of it on every face starts with one of the card's
    // keywords (KEYWORD_LINE). So a vanilla creature isn't one, nor an Adventure
    // creature, whose spell has other rules text. A later face with none is passed over
    // (Soldier // Soldier, a double-faced token: Lifelink, then nothing), but a front
    // face with none isn't (Goblin // Soldier: nothing, then Lifelink).
    frenchvanilla: () =>
      sql`(${typeLineHas(CREATURE)} AND NOT (${typeLineHas(LAND)})
        AND ${cardPrinting.foldedKeywords} <> '||' AND ${frontHasRules}
        AND ${everyLineAKeyword})`,
    // Has modes to choose from: a line of modes on any face (MODE_LINE). "Choose one of
    // them" (Blackmail) isn't one.
    modal: () => sql`${fullRulesText} ~ ${MODE_LINE}`,
    // Says "enters" somewhere in its rules text, reminder text included, as fo:enters
    // finds it: Fabricate's reminder text makes Accomplished Automaton one.
    etb: () => sql`${fullRulesText} ILIKE '%enters%'`,
    // Has the Companion keyword (Lurrus of the Dream-Den), not Doctor's companion.
    companion: () => hasKeyword(["companion"]),
  },
};
