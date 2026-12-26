import { sql, type SQL } from "drizzle-orm";
import {
  foldName,
  marksAsRead,
  nameAsMatched,
  nameLettersAsRead,
  nameWordAsMatched,
} from "@/db/fold";
import { rows, type Db } from "@/db/query";
import { cardPrinting, exactNamesOf, flavorNameOf } from "@/db/schema";
import { isShown } from "@/db/shown-printings";
import { readSearch, unpairedBracket } from "@/lib/search/reader";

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
  const folded = foldName(sql`${letters}::text`);
  const inFlavorName = sql`(${flavorName.present} AND ${flavorName.folded} = ${folded} AND ${isFlavorName})`;
  const empty = typeof matched === "string" ? sql`` : sql`${matched} = '' OR `;
  return sql`(${empty}${isName} OR ${inFlavorName})`;
}

interface NamedPrinting {
  id: string;
  names: (string | null)[];
}

interface PrintingName {
  id: string;
  name: string;
}

function readExactName(name: string) {
  const expected = exactNameInput(name).matched;
  const quote = /["“”]/u.test(name) ? "'" : '"';
  for (const text of [`!${quote}${name}${quote}`, `!${name}`]) {
    const reading = readSearch(text);
    if (!reading.ok || reading.skipped.length > 0 || unpairedBracket(reading)) continue;
    const term = reading.root;
    if (term?.type === "term" && term.word === "name" && term.exact && !term.negated) {
      const input = exactNameInput(term.value);
      if (input.matched === expected) return input;
    }
  }
  return null;
}

export async function checkExactNames(db: Db) {
  const printings = await rows<NamedPrinting>(
    db,
    sql`SELECT ${cardPrinting.scryfallId} AS id,
      ARRAY[${cardPrinting.name},
        CASE WHEN ${flavorName.present}
          THEN COALESCE(NULLIF(${cardPrinting.data}->>'flavor_name', ''), faces.flavor)
        END] || faces.names AS names
      FROM ${cardPrinting}
      CROSS JOIN LATERAL (
        SELECT array_agg(face->>'name') AS names,
          string_agg(NULLIF(face->>'flavor_name', ''), ' // ' ORDER BY position) AS flavor
        FROM jsonb_array_elements(
          CASE WHEN ${cardPrinting.name} LIKE '% // %'
            OR cardinality(${cardPrinting.faceOracleText}) > 1
            OR ${flavorName.present}
          THEN NULLIF(${cardPrinting.data}->'card_faces', 'null'::jsonb)
          END
        ) WITH ORDINALITY AS faces(face, position)
      ) AS faces
      WHERE ${isShown}`,
  );

  const spellings = new Map<string, ReturnType<typeof readExactName>>();
  const unread: PrintingName[] = [];
  const checks: (PrintingName & ReturnType<typeof exactNameInput>)[] = [];
  for (const { id, names } of printings) {
    for (const name of new Set(names)) {
      if (!name) continue;
      if (!spellings.has(name)) spellings.set(name, readExactName(name));
      const input = spellings.get(name);
      if (input) checks.push({ id, name, ...input });
      else unread.push({ id, name });
    }
  }

  const matches = exactNameCondition({
    matched: sql`checks.matched`,
    letters: sql`checks.letters`,
  });
  const missed = await rows<PrintingName>(
    db,
    sql`SELECT checks.id, checks.name
      FROM jsonb_to_recordset(${JSON.stringify(checks)}::text::jsonb)
        AS checks(id uuid, name text, matched text, letters text)
      LEFT JOIN ${cardPrinting} ON ${cardPrinting.scryfallId} = checks.id
      WHERE (${isShown} AND ${matches}) IS NOT TRUE
      ORDER BY checks.name, checks.id`,
  );
  return {
    names: spellings.size,
    checked: checks.length + unread.length,
    missed: [...unread, ...missed],
  };
}
