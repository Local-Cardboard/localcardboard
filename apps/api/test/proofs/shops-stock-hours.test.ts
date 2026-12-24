import { describe, expect, it } from "vitest";
import { eventsThisWeek, openAt, type Schedule } from "@/lib/schedule";
import { parseShopFile, weekdays, type Hours } from "@/lib/shop-file";
import { readShopFile, testShop } from "../fixtures";

// Claim: a shop reads as open exactly in the hours it lists, and each weekly event is
// dated on its own weekday within the week (src/lib/schedule.ts openAt and
// eventsThisWeek, with the hours src/lib/shop-file.ts accepts).
// Bounds: each test names its own. LCB_PROOFS=full widens them (about five minutes).
// openAt compares only the moment's weekday and time with one opening and one closing
// time, so marks on both sides of every such comparison stand for the times between.

const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 1_800_000 };

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEK = 7 * DAY;

const closed: Hours = { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] };
const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const upTo = (end: number, step = 1) =>
  Array.from({ length: Math.ceil(end / step) }, (_, i) => i * step);

// Midnight on a Monday in Tulsa, in a week with no clock change.
const MONDAY = Date.parse("2026-06-01T05:00:00Z");

describe("a shop's open hours", () => {
  it(
    "run from the opening minute to the closing minute, past midnight when that comes first",
    TIMEOUT,
    () => {
      // One span on one day of the week. In full, 17 opening and closing times at every
      // minute of the week. In a normal run, 4 of them, at every second beside one.
      const marks = full
        ? [0, 1, 59, ...upTo(1440, 120).slice(1), 1381, 1438, 1439]
        : [0, 1, 570, 1439];
      const moments = full
        ? upTo(7 * 1440).map((minute) => minute * MINUTE)
        : weekdays.flatMap((_, day) =>
            marks.flatMap((mark) =>
              [-1000, 0, 1000].map((off) => (day * DAY + mark * MINUTE + off + WEEK) % WEEK),
            ),
          );
      let cases = 0;
      const wrong: string[] = [];
      for (const [day, name] of weekdays.entries()) {
        for (const opens of marks) {
          for (const closes of marks) {
            if (opens === closes) continue;
            const span: [string, string] = [clock(opens), clock(closes)];
            const schedule: Schedule = {
              timeZone: "America/Chicago",
              hours: { ...closed, [name]: [span] },
            };
            const from = day * DAY + opens * MINUTE;
            const lasts = ((closes - opens + 1440) % 1440) * MINUTE;
            for (const moment of moments) {
              const wanted = (moment - from + WEEK) % WEEK < lasts ? "open" : "closed";
              cases++;
              if (openAt(schedule, new Date(MONDAY + moment)) !== wanted) {
                wrong.push(
                  `${name} ${span.join("-")} at ${new Date(MONDAY + moment).toISOString()}`,
                );
              }
            }
          }
        }
      }
      expect(wrong).toEqual([]);
      expect(cases).toBe(full ? 19_192_320 : 7_056);
    },
  );

  it(
    "are one stretch on a night the clocks change, unless they start or end between 1 and 2 am",
    TIMEOUT,
    () => {
      // Every minute (15 in a normal run) from noon on Saturday to noon on Sunday. The hour
      // from 1 am comes twice when the clocks go back, and the listed time doesn't say which
      // one it means: test/counterexamples/shops-stock.test.ts has that case.
      const zones = [
        { timeZone: "America/Chicago", noon: 18 },
        ...(full
          ? [
              { timeZone: "America/New_York", noon: 17 },
              { timeZone: "America/Denver", noon: 19 },
              { timeZone: "America/Los_Angeles", noon: 20 },
              { timeZone: "America/Anchorage", noon: 21 },
            ]
          : []),
      ];
      const nights = [
        { saturday: "2026-10-31", goBack: true },
        { saturday: "2026-03-07", goBack: false },
      ];
      const spans = upTo(300, full ? 1 : 30).flatMap((minute) => [
        ["12:00", clock(minute)] as const,
        ["23:30", clock(minute)] as const,
        [clock(minute), "05:00"] as const,
      ]);
      const inRepeatedHour = (time: string) => time > "01:00" && time < "02:00";
      const broken: string[] = [];
      for (const { timeZone, noon } of zones) {
        for (const { saturday, goBack } of nights) {
          const start = Date.parse(`${saturday}T${noon - Number(goBack)}:00:00Z`);
          for (const [opens, closes] of spans) {
            const repeats = inRepeatedHour(opens) || inRepeatedHour(closes);
            if (goBack && repeats) continue;
            const day = closes === "05:00" ? "sun" : "sat";
            const schedule: Schedule = { timeZone, hours: { ...closed, [day]: [[opens, closes]] } };
            let found = 0;
            let before = "closed";
            for (const minute of upTo(24 * 60, full ? 1 : 15)) {
              const now = openAt(schedule, new Date(start + minute * MINUTE));
              if (now === "open" && before === "closed") found++;
              before = now;
            }
            if (found !== 1) broken.push(`${timeZone} ${saturday} ${opens}-${closes}: ${found}`);
          }
        }
      }
      expect(broken).toEqual([]);
    },
  );

  it("name every day of the week, so no day's hours can be missing", () => {
    // All 128 choices of days, each with hours or closed.
    for (const listed of [[], [["12:00", "18:00"]]]) {
      for (let days = 0; days < 128; days++) {
        const hours = Object.fromEntries(
          weekdays.filter((_, i) => days & (1 << i)).map((day) => [day, listed]),
        );
        const load = () =>
          parseShopFile([
            testShop("a", { hours: hours as Hours, scheduleCheckedOn: "2026-11-01" }),
          ]);
        if (days === 127) expect(load()[0]!.hours).toEqual(hours);
        else expect(load).toThrow("is missing; use [] for closed");
      }
    }
  });

  it("are in Central time for every shop in the shop file, as check-stock's days are", () => {
    const zones = parseShopFile(readShopFile()).map(({ slug, timeZone }) => ({ slug, timeZone }));
    expect(zones.filter(({ timeZone }) => timeZone !== "America/Chicago")).toEqual([]);
    expect(zones.length).toBeGreaterThan(0);
  });
});

describe("a shop's weekly events", () => {
  it(
    "are each dated once, on their own weekday, from the shop's today to six days on",
    TIMEOUT,
    () => {
      // Every fifth hour of 2026 (in full, every hour of 2025 to 2036 in 7 zones), with an
      // event on every day of the week and two at different times on one of them.
      const zones = full
        ? [
            "America/New_York",
            "America/Chicago",
            "America/Denver",
            "America/Phoenix",
            "America/Los_Angeles",
            "America/Anchorage",
            "Pacific/Honolulu",
          ]
        : ["America/Chicago"];
      const [from, to] = full ? [2025, 2037] : [2026, 2027];
      const step = (full ? 60 : 300) * MINUTE;
      const weeklyEvents = [...weekdays]
        .reverse()
        .map((day) => ({ day, startsAt: "18:00", format: "draft" as const }));
      weeklyEvents.push({ day: "wed", startsAt: "09:30", format: "draft" });
      for (const timeZone of zones) {
        const localDate = new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" });
        for (let at = Date.UTC(from, 0, 1); at < Date.UTC(to, 0, 1); at += step) {
          const events = eventsThisWeek({ timeZone, weeklyEvents }, new Date(at));
          const today = Date.parse(localDate.format(at));
          const wanted = upTo(7).flatMap((days) => {
            const date = new Date(today + days * DAY);
            const day = weekdays[(date.getUTCDay() + 6) % 7]!;
            const times = day === "wed" ? ["09:30", "18:00"] : ["18:00"];
            return times.map((startsAt) => `${date.toISOString().slice(0, 10)} ${day} ${startsAt}`);
          });
          const found = events.map(({ date, day, startsAt }) => `${date} ${day} ${startsAt}`);
          if (found.join() !== wanted.join()) expect(found, `${timeZone} ${at}`).toEqual(wanted);
        }
      }
    },
  );
});
