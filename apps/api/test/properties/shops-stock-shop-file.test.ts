import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rows } from "@/db/query";
import { countedShopDetailsJson, loadShops, readShopDetails } from "@/db/shops";
import { errorMessage } from "@/lib/error-message";
import { eventsThisWeek, openAt } from "@/lib/schedule";
import { type Hours, parseShopFile, type ShopEntry } from "@/lib/shop-file";
import { describeShopLosses } from "@/lib/shop-import";
import { openTestDatabase, resetShops, type TestDatabase } from "../db";
import { testShop } from "../fixtures";
import { runs } from "./runs";
import { rolledBack, storable } from "./shops-stock-helpers";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const closed = Object.fromEntries(DAYS.map((day) => [day, []])) as unknown as Hours;
const event = { day: "fri", startsAt: "18:00", format: "commander" } as const;

// What the check says of a file, or undefined when it takes it.
const refusalOf = (file: unknown) => {
  try {
    parseShopFile(file);
    return undefined;
  } catch (error) {
    return errorMessage(error);
  }
};

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const daysIn = (year: number, month: number) =>
  [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
});

afterAll(() => database.close());

describe("a shop file", () => {
  // Where a shop's text goes in the file, and the name its refusal gives the place.
  const PLACES: Record<string, (shop: ShopEntry, text: string) => ShopEntry> = {
    name: (shop, name) => ({ ...shop, name }),
    street: (shop, street) => ({ ...shop, street }),
    city: (shop, city) => ({ ...shop, city }),
    website: (shop, text) => ({ ...shop, website: `https://example.com/${text}` }),
    "weeklyEvents.1.name": (shop, name) => ({ ...shop, weeklyEvents: [event, { ...event, name }] }),
    "weeklyEvents.1.note": (shop, note) => ({ ...shop, weeklyEvents: [event, { ...event, note }] }),
  };
  const character = fc.constantFrom(
    ...["a", "Z", "é", "e\u0301", "\ufffd", "\u{1F3B2}", "\u{1F3B2}", "'", '"', "\\", " ", "\t"],
    ...["\0", "\ud83c", "\udfb2", "\udfb2\ud83c", "\ud83c\ud83c\udfb2"],
  );
  const text = fc.oneof(
    fc.string({ unit: character, minLength: 1, maxLength: 6 }),
    fc.string({ unit: "binary", minLength: 1, maxLength: 6 }),
  );
  const fee = fc.oneof(
    fc.constantFrom(0, -0, 2 ** 31 - 1, 2 ** 31, 2 ** 53, -1, 0.5, Number.NaN),
    fc.integer({ min: 0, max: 2 ** 31 - 1 }),
    fc.maxSafeNat(),
  );
  const part = (number: number, length: number) => String(number).padStart(length, "0");
  const date = fc
    .tuple(
      fc.oneof(fc.constantFrom(0, 0, 1, 4, 100, 400, 1900, 2000, 9999), fc.nat(9999)),
      fc.oneof(fc.constantFrom(2, 12), fc.integer({ min: 0, max: 13 })),
      fc.oneof(fc.constantFrom(1, 28, 29, 30, 31), fc.integer({ min: 0, max: 32 })),
    )
    .map(([year, month, day]) => ({
      text: `${part(year, 4)}-${part(month, 2)}-${part(day, 2)}`,
      real: year > 0 && day >= 1 && day <= daysIn(year, month),
    }));

  // (#792) Each of these passed the check. Then Postgres refused it without naming a field,
  // or changed half of a surrogate pair into U+FFFD.
  it("is refused, naming the shop and field, for what Postgres can't keep, and else is read back as it was", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...Object.keys(PLACES)),
        text,
        fee,
        date,
        fc.boolean(),
        async (place, text, feeCents, date, second) => {
          // A web address loses its tabs and line breaks first, which can join the halves of a
          // surrogate pair.
          const kept = place === "website" ? text.replace(/[\t\n\r]/g, "") : text;
          const plain = testShop("test-plain", { scheduleCheckedOn: "2026-11-01" });
          const priced = { ...plain, weeklyEvents: [{ ...event, feeCents }, event] };
          // One thing to refuse at a time, each in a shop of its own.
          const shops = [
            { ...PLACES[place]!(plain, text), slug: "test-text" },
            { ...priced, slug: "test-fee" },
            { ...plain, slug: "test-date", scheduleCheckedOn: date.text },
          ];
          if (second) shops.reverse();
          const bad = shops.flatMap(({ slug }, n) => {
            const at = `shop ${n + 1} (${slug}): `;
            if (slug === "test-text" && !storable(kept)) return [`${at}${place} has `];
            if (
              slug === "test-fee" &&
              !(Number.isInteger(feeCents) && feeCents >= 0 && feeCents < 2 ** 31)
            )
              return [`${at}weeklyEvents.0.feeCents `];
            if (slug === "test-date" && !date.real) return [`${at}scheduleCheckedOn `];
            return [];
          });
          const refusal = refusalOf(shops);
          const lines = refusal?.split("\n").slice(1) ?? [];
          for (const start of bad)
            expect(lines.filter((line) => line.startsWith(start))).not.toEqual([]);
          for (const line of lines)
            expect(bad.filter((start) => line.startsWith(start))).not.toEqual([]);
          expect(refusal === undefined).toBe(bad.length === 0);

          // Then the shops it takes, on their own.
          const taken = shops.filter(
            ({ slug }) => !bad.some((start) => start.includes(`(${slug})`)),
          );
          await rolledBack(database.db, async (tx) => {
            const parsed = parseShopFile(taken);
            await loadShops(tx, parsed);
            expect(await loadShops(tx, parsed)).toMatchObject({ updated: [], eventsWritten: 0 });
            const [found] = await rows<{ shops: string }>(
              tx,
              sql`SELECT ${countedShopDetailsJson()} AS shops`,
            );
            const stored = new Map(readShopDetails(found!.shops).map((shop) => [shop.slug, shop]));
            expect(stored.size).toBe(taken.length);
            for (const shop of taken) {
              const { name, street, city, scheduleCheckedOn } = shop;
              // Postgres has no -0.
              const weeklyEvents = (shop.weeklyEvents ?? []).map((event) =>
                "feeCents" in event ? { ...event, feeCents: event.feeCents! + 0 } : event,
              );
              // The check cleans a web address as a browser does: no spaces at its ends, and
              // no tabs or line breaks.
              const website = shop.website.trim().replace(/[\t\n\r]/g, "");
              expect(stored.get(shop.slug)).toMatchObject({
                ...{ name, street, city, website, scheduleCheckedOn, weeklyEvents },
              });
            }
          });
        },
      ),
      {
        ...runs(80),
        examples: [
          ["website", "\ud83c\t\udfb2", 0, { text: "2026-11-01", real: true }, false],
          ["name", "\ud83c\t\udfb2", 0, { text: "2026-11-01", real: true }, false],
          ["weeklyEvents.1.name", "\u{1F409}", -0, { text: "2028-02-29", real: true }, false],
          ["name", "\u{1F409}", 2 ** 31 - 1, { text: "0001-01-01", real: true }, false],
        ],
      },
    );
  });

  // (LOC-62) A zone such as EST is an offset with no place, and an hour off for half the year.
  it("takes a time zone exactly when it is a place's", () => {
    const AREAS = [
      ...["Africa", "America", "Antarctica", "Arctic", "Asia", "Atlantic", "Australia"],
      ...["Europe", "Indian", "Pacific"],
    ];
    // Every zone Node lists itself, and names it also knows that aren't Area/Location.
    const places = Intl.supportedValuesOf("timeZone").filter((name) =>
      AREAS.some((area) => name.startsWith(`${area}/`)),
    );
    expect(places.length).toBeGreaterThan(300);
    const NOT_PLACES = [
      ...["EST", "MST", "HST", "EST5EDT", "CST6CDT", "MST7MDT", "PST8PDT", "GMT", "UTC", "CET"],
      ...["Etc/GMT+6", "Etc/UTC", "US/Central", "US/Arizona", "Canada/Eastern", "Mexico/General"],
      ...["+05:00", "-06:00", "+0530", "+05", "Singapore", "Japan", "Zulu", "GB", "Local", ""],
      ...AREAS,
      ...AREAS.map((area) => `${area}/`),
    ];
    const takes = (timeZone: string) => {
      const refusal = refusalOf([testShop("test-shop", { timeZone })]);
      if (refusal !== undefined)
        expect(refusal).toContain(
          "shop 1 (test-shop): timeZone must be a time zone name like America/Chicago",
        );
      return refusal === undefined;
    };
    for (const name of places) expect(takes(name), name).toBe(true);
    for (const name of NOT_PLACES) expect(takes(name), name).toBe(false);

    const spoiled = fc
      .tuple(
        fc.constantFrom(...places),
        fc.constantFrom<(name: string) => string>(
          (name) => name.toLowerCase(),
          (name) => ` ${name}`,
          (name) => `${name} `,
          (name) => `${name}/`,
          (name) => `/${name}`,
          (name) => name.replace("/", ""),
          (name) => `Etc/${name}`,
          (name) => name.replace(/[^/]*$/, "Atlantis"),
          (name) => `${name}\0`,
        ),
      )
      .map(([name, spoil]) => spoil(name));
    fc.assert(
      fc.property(spoiled, (name) => {
        expect(takes(name), name).toBe(false);
      }),
      runs(60),
    );
  });
});

describe("loading a shop file", () => {
  const SLUGS = ["test-a", "test-b", "test-c", "test-d"];
  const details = fc.record({
    hours: fc.boolean(),
    // No list and an empty one both mean no events.
    events: fc.constantFrom(undefined, 0, 1, 2),
    listed: fc.boolean(),
  });
  const file = fc
    .shuffledSubarray(SLUGS, { minLength: 1 })
    .chain((slugs) => fc.tuple(...slugs.map((slug) => details.map((has) => ({ slug, ...has })))));
  type Row = { slug: string; hours: boolean; events: number | undefined; listed: boolean };
  const entry = ({ slug, hours, events, listed }: Row) =>
    testShop(slug, {
      listed,
      scheduleCheckedOn: "2026-11-01",
      ...(hours && { hours: { ...closed, fri: [["10:00", "18:00"]] } }),
      ...(events !== undefined && { weeklyEvents: Array.from({ length: events }, () => event) }),
    });

  // (LOC-17)
  it("names every shop that lost its hours, its events or its listing, and no other", async () => {
    await fc.assert(
      fc.asyncProperty(file, file, async (stored, next) => {
        await rolledBack(database.db, async (tx) => {
          await loadShops(tx, stored.map(entry));
          const { lost } = await loadShops(tx, next.map(entry));
          const losers = (has: (shop: Row) => unknown) =>
            next
              .filter((shop) => {
                const before = stored.find(({ slug }) => slug === shop.slug);
                return before && has(before) && !has(shop);
              })
              .map(({ slug }) => slug);
          const expected = {
            hours: losers(({ hours }) => hours),
            weeklyEvents: losers(({ events }) => events),
            listing: losers(({ listed }) => listed),
          };
          expect(lost).toEqual(expected);
          const said = describeShopLosses(lost).map((line) => {
            const [, count, what, slugs] =
              /^(\d+) shops? lost (hours|weekly events|(?:its|their) listing): (.+)$/.exec(line)!;
            expect(slugs!.split(", ")).toHaveLength(Number(count));
            return [what!.replace(/^(its|their) /, ""), slugs!.split(", ")];
          });
          expect(said).toEqual(
            [
              ["hours", expected.hours],
              ["weekly events", expected.weeklyEvents],
              ["listing", expected.listing],
            ].filter(([, slugs]) => slugs!.length > 0),
          );
        });
      }),
      runs(60),
    );
  });
});

describe("whether shops are open", () => {
  const ZONES = ["America/Chicago", "America/Phoenix", "Pacific/Auckland", "Asia/Kolkata"];
  const minute = fc.integer({ min: 0, max: 24 * 60 - 1 });
  const clock = (at: number) =>
    `${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`;
  const span = fc.tuple(minute, minute).filter(([opens, closes]) => opens !== closes);
  const week = fc.tuple(...DAYS.map(() => fc.array(span, { maxLength: 2 })));
  // Around the changes to and from daylight saving time, and any time in those years.
  const moment = fc
    .oneof(
      fc
        .constantFrom("2026-03-08T08:00Z", "2026-11-01T07:00Z", "2026-04-04T14:00Z")
        .chain((at) =>
          fc.integer({ min: -180, max: 180 }).map((minutes) => Date.parse(at) + minutes * 60_000),
        ),
      fc.integer({ min: Date.parse("2026-01-01"), max: Date.parse("2027-12-31") }),
    )
    .map((at) => new Date(at));

  // The zone's wall clock, as the runtime's own text writes it.
  const wallClock = (at: Date, timeZone: string) => {
    const text = at.toLocaleString("sv-SE", { timeZone });
    const [date, time] = text.split(" ") as [string, string];
    const [hours, minutes, seconds] = time.split(":").map(Number) as [number, number, number];
    const day = (new Date(`${date}T00:00Z`).getUTCDay() + 6) % 7;
    return { date, day, second: ((day * 24 + hours) * 60 + minutes) * 60 + seconds };
  };

  // (#980) Each request made one for every shop.
  it("is read from the shop's own clock, with one date format made for each time zone", () => {
    const made = vi.spyOn(Intl, "DateTimeFormat");
    const zones = new Set<string>();
    try {
      fc.assert(
        fc.property(
          fc.array(fc.record({ timeZone: fc.constantFrom(...ZONES), week, moment }), {
            minLength: 1,
            maxLength: 20,
          }),
          (shops) => {
            for (const { timeZone, week, moment } of shops) {
              zones.add(timeZone);
              const hours = Object.fromEntries(
                DAYS.map((day, n) => [day, week[n]!.map((span) => span.map(clock))]),
              ) as unknown as Hours;
              const now = wallClock(moment, timeZone);
              const hourBefore = wallClock(new Date(moment.getTime() - 3_600_000), timeZone);
              // When the clocks go back an hour comes twice. All of its second pass is the hour's end.
              const second =
                hourBefore.second === now.second
                  ? now.second - (now.second % 3600) + 3599
                  : now.second;
              const WEEK = 7 * 24 * 3600;
              const open = week.some((spans, day) =>
                spans.some(([opens, closes]) => {
                  const start = (day * 24 * 60 + opens) * 60;
                  const length = (closes > opens ? closes - opens : closes - opens + 24 * 60) * 60;
                  return (second - start + WEEK) % WEEK < length;
                }),
              );
              expect(openAt({ timeZone, hours }, moment)).toBe(open ? "open" : "closed");
              const weeklyEvents = DAYS.map((day) => ({ ...event, day }));
              const [first] = eventsThisWeek({ timeZone, weeklyEvents }, moment);
              expect([first!.date, first!.day]).toEqual([now.date, DAYS[now.day]]);
            }
          },
        ),
        runs(60),
      );
      expect(made.mock.calls.length).toBeLessThanOrEqual(zones.size);
    } finally {
      made.mockRestore();
    }
  });
});
