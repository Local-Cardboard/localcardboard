// How long the client waits when a server names a delay, against RFC 9110's reading of the
// header: whole seconds, or a date in one of three forms (#789).
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { runs } from "./runs";

const URL = "https://mtgjson.com/api/v5/Meta.json";
const LIMIT = 60;

let now = Date.parse("2026-11-28T12:00:00Z");
beforeEach(() => {
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// What a client does with a server that answers `status` for ever: its waits, in
// milliseconds, and the wait its error names, in seconds.
async function clientFacing(status: number, retryAfter: string | undefined) {
  const waits: number[] = [];
  let sends = 0;
  const client = createHttpClient({
    fetch: async () => {
      sends++;
      return new Response("busy", {
        status,
        headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter },
      });
    },
    sleep: async (ms) => void waits.push(ms),
  });
  const error = await client.getJson(URL).then(
    () => "answered",
    (failed: Error) => failed.message,
  );
  return { sends, waits, asked: /asked to wait (.+) seconds/.exec(error)?.[1] };
}

// The same, for a server that names a delay the client can read.
const facingDelay = (status: number, seconds: number) =>
  seconds > LIMIT
    ? { sends: 1, waits: [] }
    : status === 429
      ? { sends: 2, waits: [Math.max(seconds, 30) * 1000] }
      : { sends: 4, waits: [1, 2, 3].map(() => seconds * 1000) };
const facingNothing = (status: number) =>
  status === 429 ? { sends: 2, waits: [30_000] } : { sends: 4, waits: [1000, 2000, 4000] };

const status = fc.constantFrom(429, 500, 503);

const digits = fc.oneof(
  fc.nat(130).map(String),
  fc.constantFrom("0", "60", "61", "060", "1" + "0".repeat(305), "1" + "0".repeat(306)),
  // Around the length where a number of milliseconds, then of seconds, overflows.
  fc
    .tuple(fc.constantFrom(300, 305, 306, 307, 308, 309, 400), fc.constantFrom("1", "9", "0"))
    .map(([length, digit]) => digit.repeat(length)),
  fc.string({ unit: fc.constantFrom(..."0123456789"), minLength: 1, maxLength: 400 }),
);

describe("a Retry-After in seconds", () => {
  it("is waited out exactly up to a minute, and ends the request beyond it, at any length", async () => {
    await fc.assert(
      fc.asyncProperty(status, digits, async (answered, text) => {
        const { sends, waits } = await clientFacing(answered, text);
        const seconds = BigInt(text) > BigInt(LIMIT) ? Infinity : Number(BigInt(text));
        expect({ sends, waits }).toEqual(facingDelay(answered, seconds));
      }),
      { ...runs(300), examples: [[503, "1" + "0".repeat(306)]] },
    );
  });
});

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Fields {
  weekday: string;
  day: number;
  month: string;
  year: number;
  time: string;
  zone: string;
}

const two = (value: number) => String(value).padStart(2, "0");

// 23:59:60 is the second before midnight's, so it is written for midnight.
function fieldsOf(instant: number, leapSecond: boolean): Fields {
  const leap = leapSecond && instant % 86_400_000 === 0;
  const date = new Date(leap ? instant - 1000 : instant);
  const [hour, minute, second] = [date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()];
  return {
    weekday: WEEKDAYS[date.getUTCDay()]!,
    day: date.getUTCDate(),
    month: MONTHS[date.getUTCMonth()]!,
    year: date.getUTCFullYear(),
    time: `${two(hour)}:${two(minute)}:${two(leap ? 60 : second)}`,
    zone: "GMT",
  };
}

const FORMS = {
  imf: ({ weekday, day, month, year, time, zone }: Fields) =>
    `${weekday.slice(0, 3)}, ${two(day)} ${month} ${year} ${time} ${zone}`,
  rfc850: ({ weekday, day, month, year, time, zone }: Fields) =>
    `${weekday}, ${two(day)}-${month}-${two(year % 100)} ${time} ${zone}`,
  asctime: ({ weekday, day, month, year, time }: Fields) =>
    `${weekday.slice(0, 3)} ${month} ${String(day).padStart(2)} ${time} ${year}`,
  asctimeZeroPadded: ({ weekday, day, month, year, time }: Fields) =>
    `${weekday.slice(0, 3)} ${month} ${two(day)} ${time} ${year}`,
};
const form = fc.constantFrom(...(Object.keys(FORMS) as (keyof typeof FORMS)[]));

const second = (iso: string) => Date.parse(iso) / 1000;
const DAY = 86_400;
const YEAR = 365 * DAY;
// Clocks a job could run at, and the instants a header can name, in seconds.
const clock = fc.oneof(
  fc.integer({ min: second("2026-01-01T00:00:00Z"), max: second("2075-12-31T00:00:00Z") }),
  fc
    .constantFrom("2028-02-29T00:00:30Z", "2049-12-31T23:59:59Z", "2050-01-01T00:00:00Z")
    .map(second),
);
const instantNear = (at: number) =>
  fc.oneof(
    // Soon, so the client waits.
    fc.integer({ min: at - 5, max: at + LIMIT + 5 }),
    // Midnight, where a leap second is.
    fc.integer({ min: -400, max: 400 }).map((days) => (Math.floor(at / DAY) + days) * DAY),
    // Within the years two digits can name: 49 back and, with leap days, just under 50 on.
    fc.integer({ min: at - 49 * YEAR, max: at + 50 * YEAR }),
  );
// From the header's first year. A leap second at its very start is written in 1899.
const anyInstant = fc.integer({
  min: second("1900-01-01T00:00:01Z"),
  max: second("9999-12-31T23:59:59Z"),
});
const ZONES = ["UTC", "America/Chicago", "Asia/Kolkata", "Pacific/Kiritimati"];

describe("a Retry-After date", () => {
  it("names the same second in each of HTTP's three forms, whatever the machine's time zone", async () => {
    const seen = { soon: 0, leapSeconds: 0, runs: 0 };
    const written = clock.chain((at) =>
      form.chain((as) =>
        fc.record({
          at: fc.constant(at),
          as: fc.constant(as),
          instant: as === "rfc850" ? instantNear(at) : fc.oneof(instantNear(at), anyInstant),
        }),
      ),
    );
    await fc.assert(
      fc.asyncProperty(
        written,
        fc.boolean(),
        fc.constantFrom(...ZONES),
        async ({ at, as, instant }, leapSecond, zone) => {
          now = at * 1000;
          vi.stubEnv("TZ", zone);
          const fields = fieldsOf(instant * 1000, leapSecond);
          const { sends, waits, asked } = await clientFacing(503, FORMS[as](fields));
          const seconds = Math.max(0, instant - at);
          expect({ sends, waits, asked: asked && Number(asked) }).toEqual({
            ...facingDelay(503, seconds),
            asked: seconds > LIMIT ? seconds : undefined,
          });
          seen.runs++;
          if (seconds > 0 && seconds <= LIMIT) seen.soon++;
          if (fields.time.endsWith(":60")) seen.leapSeconds++;
        },
      ),
      runs(400),
    );
    expect(seen.soon).toBeGreaterThan(seen.runs / 20);
    expect(seen.leapSeconds).toBeGreaterThan(seen.runs / 50);
  });
});

// Days a month doesn't have, whose dates JavaScript would carry into the next month.
const overflow = fc
  .tuple(fc.integer({ min: 2026, max: 2050 }), fc.constantFrom(2, 4, 6, 9, 11))
  .map(([year, month]) => {
    const day = month === 2 ? 30 : 31;
    const carried = new Date(Date.UTC(year, month - 1, day));
    return { day, month: MONTHS[month - 1]!, year, weekday: WEEKDAYS[carried.getUTCDay()]! };
  });

// Fields of a date no HTTP date can have. Each breaks every form that writes it.
const broken = fc.oneof(
  fc.integer({ min: 1, max: 6 }).map((days) => ({ wrongWeekday: days })),
  overflow,
  fc.constantFrom({ day: 0 }, { day: 32 }),
  fc
    .constantFrom("24:00:00", "12:60:00", "12:30:60", "23:59:61", "9:30:00", "12:30")
    .map((time) => ({
      time,
    })),
  fc.constantFrom("nov", "NOV", "Foo", "11").map((month) => ({ month })),
);
const zoneBroken = fc.constantFrom("UTC", "gmt", "+0000", "EST", "").map((zone) => ({ zone }));

const brokenDate = fc
  .tuple(form, fc.integer({ min: 0, max: 50 }), broken, zoneBroken, fc.boolean())
  .map(([as, seconds, breaks, zone, breaksZone]) => {
    const fields = fieldsOf(now + seconds * 1000, false);
    // The asctime forms write no zone.
    if (breaksZone && !as.startsWith("asctime")) return FORMS[as]({ ...fields, ...zone });
    if (!("wrongWeekday" in breaks)) return FORMS[as]({ ...fields, ...breaks });
    const weekday = WEEKDAYS[(WEEKDAYS.indexOf(fields.weekday) + breaks.wrongWeekday) % 7]!;
    return FORMS[as]({ ...fields, weekday });
  });

// Numbers JavaScript reads and the header may not hold, and text of any kind.
const notDigits = fc.oneof(
  brokenDate,
  fc.constantFrom("-0", "+5", "-5", "1e1", "0x10", "0b11", "0o7", "5.0", "1.5", ".5", "5.", ""),
  fc.constantFrom("Infinity", "NaN", "1 0", "1,5", "5s", "1_0", "soon", "2026-11-28T12:00:30Z"),
  fc.tuple(fc.constantFrom("+", "-", "0x", " 5", "5.", "1e"), fc.nat(99)).map(([a, b]) => a + b),
  fc.string({ maxLength: 40 }),
);

describe("a Retry-After that is neither seconds nor a date", () => {
  it("is waited on as if it weren't there", async () => {
    now = Date.parse("2026-11-28T12:00:00Z");
    await fc.assert(
      fc.asyncProperty(
        status,
        // A header's value is trimmed, so digits between spaces are digits.
        notDigits.filter((text) => !/^\s*[0-9]+\s*$/.test(text)),
        async (answered, text) => {
          const { sends, waits } = await clientFacing(answered, text);
          expect({ sends, waits }).toEqual(facingNothing(answered));
        },
      ),
      {
        ...runs(400),
        examples: [
          [503, "-5"],
          [503, "1.5"],
          [503, "0x10"],
          [503, "Sun, 31 Feb 2025 00:00:00 GMT"],
        ],
      },
    );
  });
});
