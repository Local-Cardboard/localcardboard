import { weekdays, type ShopEntry, type WeeklyEventEntry, type Weekday } from "@/lib/shop-file";

// The schedule module (spec #187): a shop's schedule (glossary) in, "open at this
// moment?" and "this week's events" out. No database and nothing Node-only, so it runs
// in the browser as well as on the server.

// A shop's opening hours and weekly events, in its own time zone, as the shop file gives
// them: a shop entry is one. No hours means the hours aren't known.
export type Schedule = Pick<ShopEntry, "timeZone" | "hours" | "weeklyEvents">;

// A weekly event on its date this week, in the shop's calendar: "2026-11-05".
export type DatedEvent = WeeklyEventEntry & { date: string };

interface LocalMoment {
  // The shop's calendar date as UTC midnight, for counting days.
  date: Date;
  day: Weekday;
  // "HH:MM:SS"
  time: string;
}

// The shop's date, weekday and time of day at a moment, through daylight-saving changes.
function localMoment(timeZone: string, moment: Date): LocalMoment {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(moment)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day))),
    day: parts.weekday!.toLowerCase() as Weekday,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
  };
}

// Whether the shop is open at a moment, in its own time zone. A closing time earlier
// than the opening time runs past midnight into the next day, so the day before's
// hours can decide the small hours. A day with an empty list is closed; a shop with no
// hours has unknown hours.
// @internal Only tests call it until the shop page does (LOC-216).
export function openAt(schedule: Schedule, moment: Date): "open" | "closed" | "unknown" {
  const { hours } = schedule;
  if (!hours) return "unknown";
  const { day, time } = localMoment(schedule.timeZone, moment);
  const dayBefore = weekdays[(weekdays.indexOf(day) + 6) % 7]!;
  const openToday = hours[day].some(([opens, closes]) => {
    const pastMidnight = closes < opens;
    return `${opens}:00` <= time && (pastMidnight || time < `${closes}:00`);
  });
  const openFromDayBefore = hours[dayBefore].some(
    ([opens, closes]) => closes < opens && time < `${closes}:00`,
  );
  return openToday || openFromDayBefore ? "open" : "closed";
}

// A schedule as the database keeps it (shop.hours, shop.time_zone and the
// shop_weekly_event rows, in order): hours as JSON by weekday, null when unknown; weekly
// events by ISO day (Monday is 1) with times like "18:00:00" and null for what isn't given.
export interface StoredSchedule {
  timeZone: string;
  hours: NonNullable<Schedule["hours"]> | null;
  weeklyEvents: StoredWeeklyEvent[];
}

export interface StoredWeeklyEvent {
  dayOfWeek: number;
  startsAt: string;
  format: WeeklyEventEntry["format"];
  name: string | null;
  feeCents: number | null;
  note: string | null;
}

export function toStoredSchedule({ timeZone, hours, weeklyEvents }: Schedule): StoredSchedule {
  return {
    timeZone,
    hours: hours ?? null,
    weeklyEvents: (weeklyEvents ?? []).map((event) => ({
      dayOfWeek: weekdays.indexOf(event.day) + 1,
      startsAt: `${event.startsAt}:00`,
      format: event.format,
      name: event.name ?? null,
      feeCents: event.feeCents ?? null,
      note: event.note ?? null,
    })),
  };
}

// The stored form back to the shop file's form, exactly as it went in; no weekly events
// read back as none listed.
export function fromStoredSchedule({ timeZone, hours, weeklyEvents }: StoredSchedule): Schedule {
  const schedule: Schedule = { timeZone };
  if (hours) schedule.hours = hours;
  if (weeklyEvents.length > 0) {
    schedule.weeklyEvents = weeklyEvents.map((stored) => {
      const event: WeeklyEventEntry = {
        day: weekdays[stored.dayOfWeek - 1]!,
        startsAt: stored.startsAt.slice(0, 5),
        format: stored.format,
      };
      if (stored.name !== null) event.name = stored.name;
      if (stored.feeCents !== null) event.feeCents = stored.feeCents;
      if (stored.note !== null) event.note = stored.note;
      return event;
    });
  }
  return schedule;
}

// This week's events: each weekly event once, on its date from the shop's today through
// six days on, in the shop's time zone; by date, then starting time.
// @internal Only tests call it until the shop page does (LOC-217).
export function eventsThisWeek(schedule: Schedule, moment: Date): DatedEvent[] {
  const today = localMoment(schedule.timeZone, moment);
  const todayIndex = weekdays.indexOf(today.day);
  return (schedule.weeklyEvents ?? [])
    .map((event) => {
      const daysOn = (weekdays.indexOf(event.day) - todayIndex + 7) % 7;
      const date = new Date(today.date);
      date.setUTCDate(date.getUTCDate() + daysOn);
      return { date: date.toISOString().slice(0, 10), ...event };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.startsAt.localeCompare(b.startsAt));
}
