import { sql, type SQL } from "drizzle-orm";
import { cardPrinting, cardSet } from "@/db/schema";
import { readDate } from "@/lib/search/dates";
import type { Term } from "@/lib/search/reader";
import { readNumberValue } from "@/lib/search/stats";
import { compared, operator } from "./compare";
import { isCurrent } from "./set-lookup";
import type { ValueCheck, WordGroup } from "./word-group";

// Dates (#74), as Scryfall matches them (research note §1.5 and §2). A set's release
// date comes from the set table (decision 52), from the set its code names now
// (decision 145).
export const dateWords: WordGroup = {
  conditions: {
    year: yearCondition,
    date: dateCondition,
  },
  checks: {
    date: dateCheck,
  },
};

// `year<=1994` compares the printing's release year, and `year>tou` the year with each
// face's toughness. With : or =, a value that isn't a number or a stat finds nothing,
// with no warning; with another comparison it is a name word (asNameWord in the words
// module), so `t:pest or year>=abc` finds the 8 Pests, as on Scryfall (Oct 30, 2026). A
// lone star, X, Y or Z is 0, as there (`t:creature date<2026-11-01 year>x` finds every
// card, Nov 24, 2026, and `year>y` too, Nov 27, 2026; LOC-142). A decimal or a negative
// number is compared exactly, as there: year<2020.5 finds what year<=2020 does,
// year=2020.5 nothing and year>-1 every card (Nov 26, 2026).
function yearCondition(term: Term): SQL {
  const year = readNumberValue(term.value);
  if (!year.ok) return sql`false`;
  return compared(sql`extract(year from ${cardPrinting.releasedAt})`, term.comparison, year.value);
}

// `date>=2021-04-23` compares the printing's release date. A year or a year and month
// is that whole stretch of time, as on Scryfall: `date=2021` is any day in 2021,
// `date<2021` before it began and `date>2021` after it ended (Oct 30, 2026).
//
// `now` and `today` are today's date, by the database's clock.
//
// A set code is that set's release date, from the set table (decision 52), not its
// printings': `date=proe` finds Pestilence Demon's roe printing, released the day proe
// was, and not its proe printing, released later.
function dateCondition(term: Term): SQL {
  const period = readDate(term.value);
  if (period === "invalid") return sql`false`;
  if (period === undefined) {
    const released = TODAY.has(term.value.toLowerCase()) ? sql`current_date` : setReleaseDate(term);
    return periodCondition(released, released, term);
  }
  return periodCondition(postgresDate(period.first), postgresDate(period.last), term);
}

// Postgres has no year 0000: the year before 0001 is 1 BC. Scryfall reads 0000 as a
// date before every card: `date>=0000` finds every card, and `date<0000` and
// `date=0000-01-01` none, with no warning (Nov 23, 2026).
function postgresDate(day: string): SQL {
  const date = day.startsWith("0000-") ? `0001${day.slice(4)} BC` : day;
  return sql`${date}::date`;
}

// A value that is neither a date, nor now or today, must be a set code the set table
// lists. Scryfall: `t:pest date>=zzz` finds the 8 Pests, and says "Invalid date or
// unknown set code “zzz”" (Oct 30, 2026).
function dateCheck(term: Term): ValueCheck | undefined {
  if (readDate(term.value) !== undefined || TODAY.has(term.value.toLowerCase())) return undefined;
  return {
    known: sql`EXISTS (SELECT FROM ${cardSet} WHERE ${setCoded(term)})`,
    reason: `date: "${term.value}" isn't a date or a set code`,
  };
}

const TODAY = new Set(["now", "today"]);

function setReleaseDate(term: Term): SQL {
  return sql`(SELECT ${cardSet.releasedAt} FROM ${cardSet} WHERE ${setCoded(term)})`;
}

// The one set, of those Scryfall still lists, whose code the term's value is.
function setCoded(term: Term): SQL {
  return sql`${cardSet.code} = lower(${term.value}) AND ${isCurrent(cardSet)}`;
}

function periodCondition(first: SQL, last: SQL, term: Term): SQL {
  const released = cardPrinting.releasedAt;
  const { comparison } = term;
  if (comparison === ":" || comparison === "=") {
    return sql`${released} BETWEEN ${first} AND ${last}`;
  }
  if (comparison === "!=") return sql`${released} NOT BETWEEN ${first} AND ${last}`;
  const bound = comparison === "<" || comparison === ">=" ? first : last;
  return sql`${released} ${operator(comparison)} ${bound}`;
}
