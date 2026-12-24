import { weekdays, type ShopEntry, type WeeklyEventEntry, type Weekday } from "@/lib/shop-file";

export type Schedule = Pick<ShopEntry, "timeZone" | "hours" | "weeklyEvents">;

export type DatedEvent = WeeklyEventEntry & { date: string };

interface LocalMoment {
  readonly date: number;
  readonly day: Weekday;
  readonly time: string;
}

const HOUR_MS = 60 * 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

function localMoment(timeZone: string, moment: Date): LocalMoment {
  const parts = Object.fromEntries(
    formatterFor(timeZone)
      .formatToParts(moment)
      .map((part) => [part.type, part.value]),
  );
  return {
    date: Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)),
    day: parts.weekday!.toLowerCase() as Weekday,
    time: `${parts.hour}:${parts.minute}:${parts.second}`,
  };
}

export function openAt(schedule: Schedule, moment: Date): "open" | "closed" | "unknown" {
  const { hours } = schedule;
  if (!hours) return "unknown";
  const local = localMoment(schedule.timeZone, moment);
  const { day } = local;
  // When the clocks go back, one hour comes twice. Its second pass counts as the end of that hour,
  // so a time listed in it is reached once, in the first pass.
  const hourBefore = localMoment(schedule.timeZone, new Date(moment.getTime() - HOUR_MS));
  const time = hourBefore.time === local.time ? `${local.time.slice(0, 2)}:59:59` : local.time;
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

export function eventsThisWeek(schedule: Schedule, moment: Date): DatedEvent[] {
  const events = schedule.weeklyEvents;
  if (!events?.length) return [];
  const today = localMoment(schedule.timeZone, moment);
  const todayIndex = weekdays.indexOf(today.day);
  return events
    .map((event) => {
      const daysOn = (weekdays.indexOf(event.day) - todayIndex + 7) % 7;
      const date = new Date(today.date);
      date.setUTCDate(date.getUTCDate() + daysOn);
      return { date: date.toISOString().slice(0, 10), ...event };
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.startsAt.localeCompare(b.startsAt));
}
