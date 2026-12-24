// The three HTTP-date forms of RFC 9110 section 5.6.7, all in UTC. Names are checked
// against the lists below, so they match only with the RFC's exact case.
const TIME = String.raw`(?<hour>\d\d):(?<minute>\d\d):(?<second>\d\d)`;
const HTTP_DATES = [
  new RegExp(
    String.raw`^(?<weekday>\w{3}), (?<day>\d\d) (?<month>\w{3}) (?<year>\d{4}) ${TIME} GMT$`,
  ),
  new RegExp(String.raw`^(?<weekday>\w+), (?<day>\d\d)-(?<month>\w{3})-(?<yy>\d\d) ${TIME} GMT$`),
  new RegExp(
    String.raw`^(?<weekday>\w{3}) (?<month>\w{3}) (?<day>\d\d| \d) ${TIME} (?<year>\d{4})$`,
  ),
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

// The fields mean what RFC 5322 section 3.3 says: a year from 1900, a day the month has,
// the weekday of that date, and a time up to 23:59:60, a leap second.
export function httpDateMs(header: string, now: number): number | undefined {
  const date = HTTP_DATES.map((form) => form.exec(header)?.groups).find(Boolean);
  if (!date) return undefined;
  const month = MONTHS.indexOf(date.month!);
  const day = Number(date.day);
  const hour = Number(date.hour);
  const minute = Number(date.minute);
  const second = Number(date.second);
  const at = (year: number) => Date.UTC(year, month, day, hour, minute, second);
  let year = Number(date.year);
  if (date.yy) {
    // RFC 9110: a two-digit year that puts the date more than 50 years ahead means the
    // latest past year with those digits.
    const thisYear = new Date(now).getUTCFullYear();
    year = thisYear + ((Number(date.yy) - (thisYear % 100) + 100) % 100);
    if (at(year) > new Date(now).setUTCFullYear(thisYear + 50)) year -= 100;
  }
  const midnight = new Date(Date.UTC(year, month, day));
  const weekday = WEEKDAYS[midnight.getUTCDay()]!;
  const valid =
    month >= 0 &&
    year >= 1900 &&
    midnight.getUTCDate() === day &&
    date.weekday === (date.yy ? weekday : weekday.slice(0, 3)) &&
    hour <= 23 &&
    minute <= 59 &&
    (second <= 59 || (second === 60 && hour === 23 && minute === 59));
  return valid ? at(year) : undefined;
}
