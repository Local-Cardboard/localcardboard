import { weekdays, type ShopEntry, type WeeklyEventEntry, type Weekday } from "@/lib/shop-file";

export type Schedule = Pick<ShopEntry, "timeZone" | "hours" | "weeklyEvents">;

export type DatedEvent = WeeklyEventEntry & { date: string };

interface LocalMoment {
  date: Date;
  day: Weekday;
  time: string;
}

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

// @internal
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

// @internal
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
