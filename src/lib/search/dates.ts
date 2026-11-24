// The dates `date` takes (#74), as Scryfall reads them (research note §1.11 and §2,
// measured Oct 30, 2026): `yyyy-mm-dd`, or a year (`2021`) or a year and month
// (`2021-04`) for that whole stretch of time. A day past the end of its month runs on
// into the next (`date=2011-02-30` is Mar 2, 2011), but a month past 12 isn't a date
// ("Invalid date “2021-13”").

// The first and last days of the stretch, as `yyyy-mm-dd`.
export interface Period {
  first: string;
  last: string;
}

const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

// The period a date names; "invalid" for a value written like a date that isn't one;
// undefined for a value not written like a date at all (a set code, perhaps).
export function readDate(value: string): Period | "invalid" | undefined {
  const match = DATE.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = match[2] === undefined ? undefined : Number(match[2]);
  const day = match[3] === undefined ? undefined : Number(match[3]);
  if (month !== undefined && (month < 1 || month > 12)) return "invalid";
  if (day !== undefined && (day < 1 || day > 31)) return "invalid";
  if (month === undefined) return { first: isoDay(year, 1, 1), last: isoDay(year, 12, 31) };
  if (day === undefined) {
    return { first: isoDay(year, month, 1), last: isoDay(year, month + 1, 0) };
  }
  const date = isoDay(year, month, day);
  return { first: date, last: date };
}

// The day, with a day past the end of the month (or day 0) running into the next
// (or the one before), as JavaScript's dates do.
function isoDay(year: number, month: number, day: number): string {
  // setUTCFullYear, unlike Date.UTC, doesn't read years 0 to 99 as 1900 to 1999.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.toISOString().slice(0, 10);
}
