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
