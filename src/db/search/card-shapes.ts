import { sql } from "drizzle-orm";
import { foldLettersAndDigits } from "@/db/fold";
import { cardPrinting } from "@/db/schema";
import { inList } from "./compare";
import { hasKeyword } from "./keywords";
import { CREATURE, LAND, typeLineHas } from "./type-line";
import type { WordGroup } from "./word-group";

const fullRulesText = sql`array_to_string(${cardPrinting.faceFullOracleText}, E'\\n')`;

const KEYWORD_LINE = String.raw`^([^,;{(—0-9]*[^,;{(—0-9 ])(?:$| (?:\{[^}]*\})+(?:$| \(| —|,(?! ?\{))|—|,| \()`;
// Keywords Scryfall doesn't count, though the line has the shape: Plot (Djinn of
// Fool's Fall, "Flying" and "Plot {3}{U}", isn't one; Nov 2, 2026).
const NOT_COUNTED = inList(["plot"]);
const lineKeyword = foldLettersAndDigits(sql`substring(line.text from ${KEYWORD_LINE})`);
const everyLineAKeyword = sql`NOT EXISTS (
  SELECT FROM unnest(${cardPrinting.faceFullOracleText}) AS face (text),
    regexp_split_to_table(face.text, E'\\n') AS line (text)
  WHERE line.text <> '' AND NOT COALESCE(${lineKeyword} NOT IN (${NOT_COUNTED})
    AND ${cardPrinting.foldedKeywords} LIKE '%|' || ${lineKeyword} || '|%', false))`;

const frontHasRules = sql`btrim(COALESCE(${cardPrinting.faceFullOracleText}[1], '')) <> ''`;

const MODE_LINE = String.raw`(^|\n)(•|\+ \{|(\{P\})+ —)`;

export const cardShapeWords: WordGroup = {
  isWords: {
    frenchvanilla: () =>
      sql`(${typeLineHas(CREATURE)} AND NOT (${typeLineHas(LAND)})
        AND ${cardPrinting.foldedKeywords} <> '||' AND ${frontHasRules}
        AND ${everyLineAKeyword})`,
    modal: () => sql`${fullRulesText} ~ ${MODE_LINE}`,
    // Says "enters" somewhere in its rules text, reminder text included, as fo:enters
    // finds it: Fabricate's reminder text makes Accomplished Automaton one.
    etb: () => sql`${fullRulesText} ILIKE '%enters%'`,
    companion: () => hasKeyword(["companion"]),
  },
};
