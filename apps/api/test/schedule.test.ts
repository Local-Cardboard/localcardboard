import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  eventsThisWeek,
  fromStoredSchedule,
  openAt,
  toStoredSchedule,
  type Schedule,
} from "@/lib/schedule";

// The schedule module's rules (spec #187, "The schedule module"), with no database.
// Moments are written in UTC; the comments give Central time.

const centralSchedule: Schedule = {
  timeZone: "America/Chicago",
  hours: {
    mon: [["13:30", "22:00"]],
    tue: [["13:30", "22:00"]],
    wed: [["13:30", "22:00"]],
    thu: [["13:30", "22:00"]],
    fri: [["12:00", "01:00"]],
    sat: [["11:00", "23:00"]],
    sun: [],
  },
};

describe("open at a moment", () => {
  it("is open between a day's opening and closing times, and closed outside them", () => {
    // Wednesday Nov 4, 2026.
    expect(openAt(centralSchedule, new Date("2026-11-04T21:00:00Z"))).toBe("open"); // 15:00
    expect(openAt(centralSchedule, new Date("2026-11-04T19:30:00Z"))).toBe("open"); // 13:30, opening
    expect(openAt(centralSchedule, new Date("2026-11-04T18:00:00Z"))).toBe("closed"); // 12:00
    expect(openAt(centralSchedule, new Date("2026-11-05T04:00:00Z"))).toBe("closed"); // 22:00, closing
  });

  it("runs a closing time earlier than the opening time past midnight into the next day", () => {
    // Friday Nov 6, 12:00–01:00, then Saturday from 11:00.
    expect(openAt(centralSchedule, new Date("2026-11-07T05:00:00Z"))).toBe("open"); // Fri 23:00
    expect(openAt(centralSchedule, new Date("2026-11-07T06:30:00Z"))).toBe("open"); // Sat 00:30
    expect(openAt(centralSchedule, new Date("2026-11-07T07:00:00Z"))).toBe("closed"); // Sat 01:00
    expect(openAt(centralSchedule, new Date("2026-11-07T15:00:00Z"))).toBe("closed"); // Sat 09:00
  });

  it("is closed all of a day with an empty list", () => {
    // Sunday Nov 8.
    expect(openAt(centralSchedule, new Date("2026-11-08T06:30:00Z"))).toBe("closed"); // 00:30
    expect(openAt(centralSchedule, new Date("2026-11-08T21:00:00Z"))).toBe("closed"); // 15:00
  });

  it("reads the shop's local time through a daylight-saving night", () => {
    const weekdays = { mon: [], tue: [], wed: [], thu: [], fri: [] };
    const weekend: Schedule = {
      timeZone: "America/Chicago",
      hours: { ...weekdays, sat: [["12:00", "01:00"]], sun: [["11:00", "18:00"]] },
    };
    // Clocks fall back from 02:00 CDT to 01:00 CST on Sunday Nov 1, 2026.
    expect(openAt(weekend, new Date("2026-11-01T05:30:00Z"))).toBe("open"); // 00:30 CDT
    expect(openAt(weekend, new Date("2026-11-01T06:30:00Z"))).toBe("closed"); // 01:30 CDT
    expect(openAt(weekend, new Date("2026-11-01T16:30:00Z"))).toBe("closed"); // 10:30 CST
    expect(openAt(weekend, new Date("2026-11-01T17:30:00Z"))).toBe("open"); // 11:30 CST
    // Clocks spring forward from 02:00 CST to 03:00 CDT on Sunday Mar 8, 2026.
    expect(openAt(weekend, new Date("2026-03-08T16:30:00Z"))).toBe("open"); // 11:30 CDT
  });

  it("opens and closes once in the hour that comes twice when the clocks go back", () => {
    const weekdays = { mon: [], tue: [], wed: [], thu: [], fri: [] };
    const night = (hours: Pick<NonNullable<Schedule["hours"]>, "sat" | "sun">) =>
      // 1:15 and 1:45 CDT, then both again in CST, on Sunday Nov 1, 2026.
      ["06:15", "06:45", "07:15", "07:45"].map((time) =>
        openAt(
          { timeZone: "America/Chicago", hours: { ...weekdays, ...hours } },
          new Date(`2026-11-01T${time}:00Z`),
        ),
      );
    expect(night({ sat: [["12:00", "01:30"]], sun: [] })).toEqual([
      "open",
      "closed",
      "closed",
      "closed",
    ]);
    expect(night({ sat: [["12:00", "02:00"]], sun: [] })).toEqual(["open", "open", "open", "open"]);
    expect(night({ sat: [], sun: [["01:30", "05:00"]] })).toEqual([
      "closed",
      "open",
      "open",
      "open",
    ]);
  });

  it("doesn't know for a shop with no hours", () => {
    const unlisted: Schedule = { timeZone: "America/Chicago" };
    expect(openAt(unlisted, new Date("2026-11-04T21:00:00Z"))).toBe("unknown");
  });

  it("memoizes local time formatting per timezone and second across many shops", () => {
    const moment = new Date("2026-12-01T21:00:00Z");
    const formatSpy = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      for (let i = 0; i < 16; i++) {
        expect(openAt(centralSchedule, moment)).toBe("open");
        expect(
          eventsThisWeek(
            {
              ...centralSchedule,
              weeklyEvents: [{ day: "wed", startsAt: "18:00", format: "commander" }],
            },
            moment,
          ),
        ).toHaveLength(1);
      }
      // Only 2 distinct timestamps formatted (now and now - 1h), not 48.
      expect(formatSpy).toHaveBeenCalledTimes(2);
    } finally {
      formatSpy.mockRestore();
    }
  });
});

describe("remembered local times", () => {
  const dateIn = (timeZone: string, moment: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, dateStyle: "short" }).format(moment);

  // No moment here is one that the count of formats above uses, in any order of the tests.
  it("answers from the schedule it is given, not one seen at the same moment", () => {
    const moment = new Date("2026-12-08T21:00:00Z"); // Tuesday 15:00 Central
    expect(openAt(centralSchedule, moment)).toBe("open");
    // The shop now closes on Tuesdays.
    const closedTuesdays = { ...centralSchedule, hours: { ...centralSchedule.hours!, tue: [] } };
    expect(openAt(closedTuesdays, moment)).toBe("closed");
    // The shop now opens at 15:30.
    const later: Schedule["hours"] = { ...centralSchedule.hours!, tue: [["15:30", "22:00"]] };
    expect(openAt({ ...centralSchedule, hours: later }, moment)).toBe("closed");
    // The shop moved to Auckland, where it is Wednesday 10:00.
    expect(openAt({ ...centralSchedule, timeZone: "Pacific/Auckland" }, moment)).toBe("closed");
    expect(openAt(centralSchedule, moment)).toBe("open");
    // A shop that opens at 12:15 is closed a millisecond before, in the same pass.
    const atQuarterPast: Schedule = {
      ...centralSchedule,
      hours: { ...later, tue: [["12:15", "22:00"]] },
    };
    const before = new Date("2026-12-01T18:14:59.999Z");
    const opening = new Date("2026-12-01T18:15:00.000Z");
    expect([before, opening, before].map((each) => openAt(atQuarterPast, each))).toEqual([
      "closed",
      "open",
      "closed",
    ]);
    // Its Tuesday event moves to Thursday.
    const event = { startsAt: "18:00", format: "commander" } as const;
    const on = (day: "tue" | "thu") =>
      eventsThisWeek({ ...centralSchedule, weeklyEvents: [{ day, ...event }] }, moment);
    expect(on("tue")).toEqual([{ date: "2026-12-08", day: "tue", ...event }]);
    expect(on("thu")).toEqual([{ date: "2026-12-10", day: "thu", ...event }]);
  });

  it("gives each moment its own local time, however the moments and time zones alternate", () => {
    const zones = ["America/Chicago", "Pacific/Auckland", "Asia/Kathmandu", "America/St_Johns"];
    // Seconds either side of midnight, of the hour that comes twice and of the year's end.
    const moments = [
      "2026-11-01T04:59:59.999Z",
      "2026-11-01T05:00:00.000Z",
      "2026-11-01T06:59:59.500Z",
      "2026-11-01T07:00:00.500Z",
      "2026-12-31T23:59:59.001Z",
      "2027-01-01T00:00:00.000Z",
      "2026-12-01T18:14:59.999Z",
      "2026-12-01T18:15:00.000Z",
    ].map((text) => new Date(text));
    // An event on the shop's own weekday is dated today.
    const todayIn = (timeZone: string, moment: Date) => {
      const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" });
      const day = weekday.format(moment).toLowerCase() as "mon";
      const event = { day, startsAt: "18:00", format: "commander" } as const;
      return eventsThisWeek({ timeZone, weeklyEvents: [event] }, moment)[0]!.date;
    };
    // Three passes in different orders fill, reuse and replace both remembered seconds.
    const passes = [moments, moments.toReversed(), moments.flatMap((each) => [each, moments[0]!])];
    for (const pass of passes) {
      for (const moment of pass) {
        for (const timeZone of zones) {
          expect([timeZone, moment, todayIn(timeZone, moment)]).toEqual([
            timeZone,
            moment,
            dateIn(timeZone, moment),
          ]);
        }
      }
    }
  });

  it("refuses a moment that is no date each time, and keeps answering after it", () => {
    const moment = new Date("2026-12-08T21:00:00Z");
    expect(openAt(centralSchedule, moment)).toBe("open");
    expect(() => openAt(centralSchedule, new Date(Number.NaN))).toThrow(RangeError);
    expect(() => openAt(centralSchedule, new Date(Number.NaN))).toThrow(RangeError);
    expect(openAt(centralSchedule, moment)).toBe("open");
  });
});

describe("this week's events", () => {
  const evenings: Schedule = {
    timeZone: "America/Chicago",
    weeklyEvents: [
      { day: "tue", startsAt: "18:30", format: "pauper", name: "Pauper Night", feeCents: 0 },
      { day: "fri", startsAt: "18:00", format: "other", name: "Friday Night Magic" },
      { day: "wed", startsAt: "18:00", format: "commander" },
      { day: "wed", startsAt: "12:00", format: "draft", note: "Lunchtime draft" },
    ],
  };

  it("dates each weekly event once, from the shop's today through six days on, in order", () => {
    // Thursday Oct 29, 2026, 16:00 Central time: the week runs to Wednesday Nov 4.
    expect(eventsThisWeek(evenings, new Date("2026-10-29T21:00:00Z"))).toEqual([
      {
        date: "2026-10-30",
        day: "fri",
        startsAt: "18:00",
        format: "other",
        name: "Friday Night Magic",
      },
      {
        date: "2026-11-03",
        day: "tue",
        startsAt: "18:30",
        format: "pauper",
        name: "Pauper Night",
        feeCents: 0,
      },
      {
        date: "2026-11-04",
        day: "wed",
        startsAt: "12:00",
        format: "draft",
        note: "Lunchtime draft",
      },
      { date: "2026-11-04", day: "wed", startsAt: "18:00", format: "commander" },
    ]);
  });

  it("takes today from the shop's time zone", () => {
    // Thursday Nov 5 in UTC, but still Wednesday Nov 4, 21:00, Central time.
    const dates = eventsThisWeek(evenings, new Date("2026-11-05T03:00:00Z")).map(
      (event) => `${event.date} ${event.startsAt}`,
    );
    expect(dates).toEqual([
      "2026-11-04 12:00",
      "2026-11-04 18:00",
      "2026-11-06 18:00",
      "2026-11-10 18:30",
    ]);
  });

  it("is empty for a shop with no weekly events", () => {
    expect(
      eventsThisWeek({ timeZone: "America/Chicago" }, new Date("2026-11-04T21:00:00Z")),
    ).toEqual([]);
  });
});

describe("the stored form", () => {
  it("numbers days from Monday as 1, gives times seconds, and leaves out nothing as null", () => {
    const stored = toStoredSchedule({
      timeZone: "America/Chicago",
      hours: centralSchedule.hours,
      weeklyEvents: [
        { day: "sun", startsAt: "13:00", format: "sealed" },
        { day: "mon", startsAt: "18:30", format: "pauper", name: "Pauper Night", feeCents: 500 },
      ],
    });
    expect(stored).toEqual({
      timeZone: "America/Chicago",
      hours: centralSchedule.hours,
      weeklyEvents: [
        {
          dayOfWeek: 7,
          startsAt: "13:00:00",
          format: "sealed",
          name: null,
          feeCents: null,
          note: null,
        },
        {
          dayOfWeek: 1,
          startsAt: "18:30:00",
          format: "pauper",
          name: "Pauper Night",
          feeCents: 500,
          note: null,
        },
      ],
    });
  });

  it("reads back as it went in", () => {
    const full: Schedule = {
      timeZone: "America/Chicago",
      hours: centralSchedule.hours,
      weeklyEvents: [
        {
          day: "tue",
          startsAt: "18:30",
          format: "pauper",
          name: "Pauper Night",
          feeCents: 0,
          note: "Promo packs for players",
        },
        { day: "fri", startsAt: "18:00", format: "other", name: "Friday Night Magic" },
        { day: "sun", startsAt: "13:00", format: "commander" },
      ],
    };
    const nothingKnown: Schedule = { timeZone: "America/Denver" };
    for (const schedule of [full, nothingKnown]) {
      expect(fromStoredSchedule(toStoredSchedule(schedule))).toStrictEqual(schedule);
    }
  });
});

describe("where it runs", () => {
  // Every file the module loads, following its imports inside src, and every package
  // they name. It runs in the browser, so no database, no Node built-in, and only
  // packages that run there.
  function imports(file: string, seen = new Map<string, string[]>()): Map<string, string[]> {
    if (seen.has(file)) return seen;
    const named = [...readFileSync(file, "utf8").matchAll(/^import [^;]*?from "([^"]+)";/gms)].map(
      (match) => match[1]!,
    );
    seen.set(file, named);
    for (const name of named) {
      if (name.startsWith("@/")) imports(`src/${name.slice(2)}.ts`, seen);
    }
    return seen;
  }

  it("loads no database code, no Node built-in and no package but zod", () => {
    const loaded = imports("src/lib/schedule.ts");
    expect([...loaded.keys()].filter((file) => !file.startsWith("src/lib/"))).toEqual([]);
    const packages = new Set([...loaded.values()].flat().filter((name) => !name.startsWith("@/")));
    expect([...packages]).toEqual(["zod"]);
  });
});
