import { execFile } from "node:child_process";
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replaceFile } from "@/lib/stock-alert-file";
import { apiBin } from "@/tools/api-paths";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { hasRealPostgres } from "../db";
import { runs } from "./runs";

const SECRET = "0123secret";
const MINUTE = 60_000;

describe("a stock alert recorded on the server", () => {
  let directory: string;
  let printed: string[];

  beforeEach(() => {
    printed = [];
    const print = (...parts: unknown[]) => {
      const texts = parts.map((part) =>
        typeof part === "string" ? part : inspect(part, { depth: null }),
      );
      printed.push(texts.join(" "));
      return true;
    };
    for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const)
      vi.spyOn(console, method).mockImplementation(print);
    for (const stream of [process.stdout, process.stderr])
      vi.spyOn(stream, "write").mockImplementation(print);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });

  type Outcome = 200 | 204 | 302 | 404 | 500 | "timeout" | "refused" | "quotes the address";
  const accepts = (outcome: Outcome) => outcome === 200 || outcome === 204;
  const outcome = fc.constantFrom<Outcome>(
    ...([200, 200, 204, 302, 404, 500, "timeout", "refused", "quotes the address"] as const),
  );
  const step = fc.record({
    // The clock can be set back.
    seconds: fc.oneof(
      { weight: 9, arbitrary: fc.integer({ min: 1, max: 600 }) },
      { weight: 1, arbitrary: fc.integer({ min: -600, max: 0 }) },
    ),
    // What checks recorded before this run, each for one of the shops: a missed day or another
    // problem, or a delivery, which closes every alert the shop has open.
    added: fc.array(
      fc.record({
        shop: fc.nat(2),
        found: fc.constantFrom("missed", "missed", "missed", "failed-save", "healthy", "healthy"),
        minutes: fc.oneof(
          { weight: 3, arbitrary: fc.integer({ min: 1, max: 3 }) },
          // The clock can be set back here too, onto another record's time or before it.
          { weight: 1, arbitrary: fc.integer({ min: -4, max: 0 }) },
        ),
      }),
      { maxLength: 3 },
    ),
    // Someone deletes a shop's file, its last records, its oldest ones or any of them.
    edited: fc.option(
      fc.record({
        shop: fc.nat(2),
        keeps: fc.oneof(
          fc.constantFrom<((at: number, count: number) => boolean)[]>(
            () => false,
            (at, count) => at < count - 1,
            (at, count) => at < count - 2,
            (at) => at >= 1,
            (at) => at >= 2,
          ),
          fc
            .uniqueArray(fc.nat(8), { minLength: 1, maxLength: 4 })
            .map((gone) => (at: number) => !gone.includes(at)),
        ),
      }),
      { freq: 4 },
    ),
    outcomes: fc.tuple(outcome, outcome, outcome),
  });

  type Step = typeof step extends fc.Arbitrary<infer T> ? T : never;
  // Two shops miss three days and get their delivery. The receiver is down for one of them.
  const threeDays = (edited: Step["edited"]): [Step[], string, boolean, [number, number][]] => {
    const days = ["missed", "failed-save", "missed", "healthy"] as const;
    const added = [0, 1].flatMap((shop) => days.map((found) => ({ shop, minutes: 1, found })));
    return [
      [
        { seconds: 1, added, edited: null, outcomes: [200, 500, 200] },
        { seconds: 60, added: [], edited, outcomes: [200, 500, 200] },
      ],
      `https://x.example/${SECRET}`,
      false,
      [[3, 2]],
    ];
  };

  const sixteenDays: ReturnType<typeof threeDays> = [
    [
      {
        seconds: 1,
        added: [...Array<"missed">(16).fill("missed"), "healthy" as const, "missed" as const].map(
          (found) => ({ shop: 0, minutes: 1, found }),
        ),
        edited: null,
        outcomes: [200, 200, 200],
      },
    ],
    `https://x.example/${SECRET}`,
    false,
    [],
  ];

  // (#1167) Alerts stayed in a file on the server.
  it("reaches the receiver, once and in order, each recovery with its alert's ID, and never shows the address", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(step, { minLength: 1, maxLength: 8 }),
        fc.constantFrom<string[]>(
          `https://receiver.example/integrations/${SECRET}/`,
          `http://127.0.0.1:9/${SECRET}`,
        ),
        fc.boolean(),
        // How many records of each shop an older version wrote, and how many of them it sent. It
        // gave them no ID, and kept only the time of the last one sent.
        fc.array(fc.tuple(fc.nat(4), fc.nat(4)), { maxLength: 3 }),
        async (steps, url, broken, before) => {
          directory = mkdtempSync(join(tmpdir(), "shops-stock-alerts-"));
          printed = [];
          if (broken) writeFileSync(join(directory, "test-broken.jsonl"), "{");
          interface Row {
            event: "alert" | "recovery";
            checkedAt: string;
            due: string;
            issue: string | null;
            text: string;
            id: string;
            // The one alert that a recovery was written for. An older version named none.
            closes?: Row;
          }
          // What each shop's file holds, every record it ever had and those the receiver accepted.
          const files = new Map<string, Row[]>();
          const written = new Map<string, Row[]>();
          const accepted = new Map<string, Row[]>();
          const clocks = new Map<string, number>();
          const add = (map: Map<string, Row[]>, slug: string, row: Row) =>
            void map.set(slug, [...(map.get(slug) ?? []), row]);
          const save = (slug: string) =>
            writeFileSync(
              join(directory, `${slug}.jsonl`),
              files
                .get(slug)!
                .map(({ text }) => `${text}\n`)
                .join(""),
            );
          const edited = new Set<string>();
          const write = (slug: string, row: Omit<Row, "text">, older = false) => {
            const { closes, id, ...fields } = row;
            const names = { id: older ? undefined : id, closes: closes?.id };
            const text = JSON.stringify({ ...names, source: `stock:${slug}`, ...fields });
            const saved: Row = { ...row, text };
            for (const map of [files, written]) add(map, slug, saved);
            save(slug);
          };
          const tick = (slug: string, minutes: number) => {
            const at = (clocks.get(slug) ?? Date.parse("2026-11-01T12:01:00Z")) + minutes * MINUTE;
            clocks.set(slug, at);
            return at;
          };
          // An older version had one alert open at a time.
          const recordOlder = (slug: string) => {
            const checkedAt = new Date(tick(slug, 1)).toISOString();
            const alert = files.get(slug)?.at(-1)?.event !== "alert";
            const event = alert ? "alert" : "recovery";
            const issue = alert ? "missed" : null;
            write(slug, { id: checkedAt, event, checkedAt, due: "2026-10-31", issue }, true);
          };
          // The alert that a row of the file is about, if the file still has it.
          const alertOf = (rows: Row[], at: number) => {
            const earlier = rows.slice(0, at).filter(({ event }) => event === "alert");
            const { event, closes } = rows[at]!;
            if (event === "alert") return rows[at];
            return closes ? earlier.find(({ id }) => id === closes.id) : earlier.at(-1);
          };
          const stillOpen = (rows: Row[]) => {
            const closed = rows.flatMap(({ event }, at) =>
              event === "recovery" ? [alertOf(rows, at)] : [],
            );
            return rows.filter((row) => row.event === "alert" && !closed.includes(row));
          };
          const record = (slug: string, minutes: number, found: string) => {
            // An older version's progress can't tell a newer record with the same time from its own
            // last one, so the two never share one here.
            const checkedAt = new Date(tick(slug, minutes) + 1).toISOString();
            const nth = written.get(slug)?.length ?? 0;
            const due = new Date(Date.parse("2026-11-01") + nth * 24 * 60 * MINUTE)
              .toISOString()
              .slice(0, 10);
            const open = stillOpen(files.get(slug) ?? []);
            if (found !== "healthy")
              write(slug, { id: `id-${nth}`, event: "alert", checkedAt, due, issue: found });
            else
              for (const [n, closes] of open.entries())
                write(slug, {
                  ...{ id: `id-${nth + n}`, event: "recovery", checkedAt, due, issue: null },
                  closes,
                });
          };
          // What the receiver should get, in the file's order. A recovery gets no notice without the
          // alert it closes, and never closes another.
          const notices = (slug: string) =>
            files.get(slug)!.flatMap((row, at, rows) => {
              const alert = alertOf(rows, at);
              if (!alert) return [];
              const what =
                alert.issue === "missed"
                  ? "Missed stock delivery"
                  : `Stock delivery problem (${alert.issue})`;
              const title = `${what}: ${slug}, due ${alert.due}`;
              const opens = row === alert;
              const notice = {
                alert_uid: `stock:${slug}:${alert.id}`,
                title: opens ? title : `Cleared: ${title}`,
                state: opens ? "alerting" : "ok",
                message: opens
                  ? `Open since ${alert.checkedAt}.`
                  : `Open from ${alert.checkedAt} to ${row.checkedAt}.`,
              };
              return [{ row, notice }];
            });
          for (const [shop, [count, sent]] of before.entries()) {
            const slug = `test-shop-${shop}`;
            for (let n = 0; n < count; n++) recordOlder(slug);
            const passed = (files.get(slug) ?? []).slice(0, sent);
            const last = passed.at(-1);
            if (!last) continue;
            accepted.set(slug, passed);
            const progress = { sentThrough: last.checkedAt, triedAt: last.checkedAt, failures: 0 };
            writeFileSync(join(directory, `${slug}.sent.json`), JSON.stringify(progress));
          }
          // The groups the receiver has open. An older version's notices opened some already.
          const opened = new Map<string, Set<string>>();
          for (const [slug, rows] of accepted) {
            const open = stillOpen(rows).map(({ id }) => `stock:${slug}:${id}`);
            opened.set(slug, new Set(open));
          }
          let now = Date.parse("2026-11-01T12:30:00Z");
          const run = async (outcomes: readonly Outcome[]) => {
            const asked: string[] = [];
            // What each request was and should be. The sender would catch a failed expect in it.
            const requests: unknown[][] = [];
            const due: unknown[][] = [];
            const ran = await sendStockAlerts({
              directory,
              url,
              now: new Date(now),
              send: async (address, init) => {
                const notice = JSON.parse(init!.body as string) as {
                  alert_uid: string;
                  state: string;
                };
                const slug = notice.alert_uid.split(":")[1]!;
                asked.push(slug);
                const had = accepted.get(slug) ?? [];
                const next = notices(slug).find(({ row }) => !had.includes(row));
                requests.push([address, init!.redirect, notice]);
                due.push([url, "manual", next?.notice]);
                const outcome = outcomes[Number(slug.at(-1))]!;
                if (outcome === "timeout")
                  throw new DOMException(`no answer from ${url}`, "TimeoutError");
                if (outcome === "refused")
                  throw new TypeError("fetch failed", {
                    cause: Object.assign(new Error(`connect ${url}`), { code: "ECONNREFUSED" }),
                  });
                if (outcome === "quotes the address") throw new Error(`can't reach ${url}`);
                if (next && accepts(outcome)) {
                  add(accepted, slug, next.row);
                  const groups = opened.get(slug) ?? new Set();
                  opened.set(slug, groups);
                  if (notice.state === "alerting") groups.add(notice.alert_uid);
                  else {
                    // Once an older version's alert is deleted, its recovery closes the one before
                    // again, which can be closed already.
                    const closes = groups.delete(notice.alert_uid);
                    requests.push([closes || edited.has(slug)]);
                  }
                  if (notice.state === "ok") due.push([true]);
                }
                return new Response(null, { status: outcome });
              },
            });
            expect(requests).toEqual(due);
            // One notice a shop, so an alert is processed well before its recovery.
            expect(asked).toHaveLength(new Set(asked).size);
            expect(ran).toBe(!broken);
          };

          for (const { seconds, added, edited: edit, outcomes } of steps) {
            for (const { shop, minutes, found } of added)
              record(`test-shop-${shop}`, minutes, found);
            const slug = `test-shop-${edit?.shop}`;
            if (edit && files.has(slug)) {
              const rows = files.get(slug)!;
              edited.add(slug);
              files.set(
                slug,
                rows.filter((_, at) => edit.keeps(at, rows.length)),
              );
              save(slug);
            }
            now += seconds * 1000;
            await run(outcomes);
          }
          // The receiver stays up from here on.
          const most = Math.max(0, ...[...files.values()].map((list) => list.length));
          for (let n = 0; n <= most + 1; n++) {
            now += 11 * MINUTE;
            await run([200, 200, 200]);
          }
          // Everything still in a file arrived, and everything that arrived came in order.
          for (const [slug, rows] of written) {
            const got = accepted.get(slug) ?? [];
            for (const { row } of notices(slug)) expect(got).toContain(row);
            expect(got).toEqual(rows.filter((row) => got.includes(row)));
            // No group stays open but those of alerts that no recovery has closed yet.
            if (!edited.has(slug))
              expect([...(opened.get(slug) ?? [])]).toEqual(
                stillOpen(rows).map(({ id }) => `stock:${slug}:${id}`),
              );
          }
          const saved = readdirSync(directory).map((name) =>
            readFileSync(join(directory, name), "utf8"),
          );
          expect([...printed, ...saved].join("\n")).not.toContain(SECRET);
          rmSync(directory, { recursive: true, force: true });
        },
      ),
      {
        ...runs(20),
        examples: [
          [
            [
              {
                seconds: 1,
                added: [{ shop: 0, minutes: 1, found: "missed" }],
                edited: null,
                outcomes: [200, 200, 200],
              },
            ],
            `https://x.example/${SECRET}`,
            false,
            [],
          ],
          threeDays(null),
          // More records than a month has days.
          sixteenDays,
          // Someone deletes the middle alert, whose recovery may not close a neighbour.
          threeDays({ shop: 0, keeps: (at: number) => at !== 1 }),
        ],
      },
    );
  }, 60_000);
});

describe("replacing a stock alert file", () => {
  // A disk that a power cut can stop after any call. Only what was flushed is sure to stay:
  // a file's text by its own flush, and its name by its folder's.
  class Disk {
    readonly path = "/model/test-shop.jsonl";
    readonly opened = new Set<number>();
    // Text that wasn't flushed can come back empty or torn.
    private readonly texts: { text: string; flushed: boolean }[] = [];
    private readonly names = new Map<string, number>();
    // Every file the path may name after a cut: the last sure one, and any named since.
    private maybe: number[] = [];
    private calls = 0;

    constructor(
      first: string,
      private readonly failing: number,
      private readonly after: () => void,
    ) {
      this.texts.push({ text: first, flushed: true });
      this.names.set(this.path, 0);
      this.maybe = [0];
    }

    leftByACut = () =>
      new Set(this.maybe.map((n) => (this.texts[n]!.flushed ? this.texts[n]!.text : "torn")));

    private call<T>(work: () => T): T {
      if (++this.calls === this.failing) throw new Error("the disk is full");
      const result = work();
      this.after();
      return result;
    }

    // Replaces the calls `work` makes with this disk's own.
    use(work: () => void) {
      const spies = [
        vi.spyOn(fs, "writeFileSync").mockImplementation((path, text, options) =>
          this.call(() => {
            const file =
              this.names.get(path as string) ?? this.texts.push({ text: "", flushed: false }) - 1;
            this.names.set(path as string, file);
            const flushed = typeof options === "object" && options?.flush === true;
            this.texts[file] = { text: text as string, flushed };
          }),
        ),
        vi.spyOn(fs, "renameSync").mockImplementation((from, to) =>
          this.call(() => {
            const file = this.names.get(from as string)!;
            this.names.delete(from as string);
            this.names.set(to as string, file);
            if (to === this.path) this.maybe.push(file);
          }),
        ),
        vi.spyOn(fs, "openSync").mockImplementation((path) =>
          this.call(() => {
            expect(path).toBe("/model");
            const descriptor = 1_000 + this.calls;
            this.opened.add(descriptor);
            return descriptor;
          }),
        ),
        vi.spyOn(fs, "fsyncSync").mockImplementation((descriptor) =>
          this.call(() => {
            expect(this.opened.has(descriptor)).toBe(true);
            this.maybe = [this.names.get(this.path)!];
          }),
        ),
        vi
          .spyOn(fs, "closeSync")
          .mockImplementation((descriptor) => void this.opened.delete(descriptor)),
      ];
      syncBuiltinESMExports();
      try {
        work();
      } finally {
        for (const spy of spies) spy.mockRestore();
        syncBuiltinESMExports();
      }
    }
  }

  // (#1167) The folder wasn't flushed, so a power cut could bring back the file without the
  // alert.
  it("leaves the old text or the new after a power cut at any call, and only the new once it returns", () => {
    const text = fc.oneof(fc.constant(""), fc.string(), fc.constant("a\nb\n"));
    fc.assert(
      fc.property(
        fc.uniqueArray(text, { minLength: 2, maxLength: 5 }),
        fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 20 })),
        ([first, ...texts], failing) => {
          let allowed = new Set([first]);
          const check = () => {
            for (const left of disk.leftByACut()) expect([...allowed]).toContain(left);
          };
          const disk: Disk = new Disk(first!, failing, check);
          let failures = 0;
          disk.use(() => {
            for (const next of texts) {
              // One that failed may still have renamed its file.
              allowed = new Set([...disk.leftByACut(), next]);
              try {
                replaceFile(disk.path, next);
                allowed = new Set([next]);
                check();
              } catch (error) {
                if (!(error instanceof Error) || error.message !== "the disk is full") throw error;
                failures += 1;
                check();
              }
              expect(disk.opened.size).toBe(0);
            }
          });
          expect(failures).toBeLessThanOrEqual(failing ? 1 : 0);
        },
      ),
      runs(300),
    );
  });
});

describe("the timer of the stock checks", () => {
  const unit = readFileSync("../../deploy/live/lcb-stock-check@.timer", "utf8");
  const setting = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(unit)?.[1];
  const seconds = (text = "0s") => {
    const [, count, of] = /^(\d+)(s|min)$/.exec(text)!;
    return Number(count) * (of === "min" ? 60 : 1);
  };
  const PERIOD = 300;

  // (#1167) All 16 shops' checks started in the same second. systemd gives each its own fixed
  // offset below RandomizedOffsetSec, and may start one up to AccuracySec late.
  it("starts each shop's check once every five minutes, spread over minutes, and none within a minute of 6 am", () => {
    const [, from, every, zone] = /^\*-\*-\* \*:(\d\d)\/(\d+):00 (\S+)$/.exec(
      setting("OnCalendar")!,
    )!;
    const spread = seconds(setting("RandomizedOffsetSec"));
    const late = seconds(setting("AccuracySec"));
    expect(Number(every) * 60).toBe(PERIOD);
    expect(spread).toBeGreaterThanOrEqual(120);
    // A start still belongs to its own period however late it is.
    expect(spread + late).toBeLessThan(PERIOD);

    // The two days that change to and from daylight saving time.
    for (const day of ["2026-03-08", "2026-11-01"]) {
      const starts: { at: number; local: number }[] = [];
      for (let minute = 0; minute < 26 * 60; minute++) {
        const at = Date.parse(`${day}T04:00Z`) / 1000 + minute * 60;
        const [hours, minutes] = new Date(at * 1000)
          .toLocaleTimeString("sv-SE", { timeZone: zone })
          .split(":")
          .map(Number) as [number, number];
        if (minutes >= Number(from) && (minutes - Number(from)) % Number(every) === 0)
          starts.push({ at, local: (hours * 60 + minutes) * 60 });
      }
      for (const [n, { at }] of starts.slice(1).entries()) expect(at - starts[n]!.at).toBe(PERIOD);
      const DEADLINE = 6 * 3600;
      const near = starts.flatMap(({ local }) =>
        Array.from({ length: spread }, (_, offset) => [local + offset, local + offset + late])
          .flat()
          .filter((start) => start > DEADLINE - 60 && start < DEADLINE + 60),
      );
      expect(near).toEqual([]);
    }
  });
});

describe.runIf(hasRealPostgres)("the stock check command", () => {
  const run = (args: string[], databaseUrl = process.env.DATABASE_URL) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      const env = { ...process.env, DATABASE_URL: databaseUrl };
      const command = ["src/tools/check-stock.ts", ...args];
      execFile(apiBin("tsx"), command, { env }, (error, stdout, stderr) =>
        resolve({
          code: Number(error?.code ?? 0),
          stdout: stdout.replace(/"(checkedAt|due)":"[^"]*",/g, ""),
          stderr,
        }),
      );
    });

  // (#1167) It once refused to run anywhere but in the rehearsal container.
  it("answers, and fails only for a bad shop or day", async () => {
    const bad = fc.constantFrom<string[][]>(
      ...[
        ["Test-Shop", "2100-01-01"],
        ["-shop", "2100-01-01"],
        ["..", "2100-01-01"],
      ],
      ...[["", "2100-01-01"], ["test-shop", "2026-02-30"], ["test-shop"], ["test-shop", ""]],
    );
    await fc.assert(
      fc.asyncProperty(bad, async (args) => {
        const live = await run(args);
        if (args[0] === "test-no-such-shop") {
          expect(live).toMatchObject({ code: 0, stderr: "" });
          expect(JSON.parse(live.stdout)).toMatchObject({
            source: "stock:test-no-such-shop",
            issue: null,
          });
        } else {
          expect(live).toMatchObject({ code: 1, stdout: "" });
          expect(live.stderr).toMatch(/^Stock check failed: .*Invalid/s);
        }
      }),
      // The example is the good one, and counts as a run.
      { ...runs(2), examples: [[["test-no-such-shop", "2100-01-01"]]] },
    );
  }, 60_000);

  it("says why it can't reach the database, without the password", async () => {
    // Nothing listens on port 1.
    const unreachable = `postgresql://checker:${SECRET}@127.0.0.1:1/stock`;
    const { code, stdout, stderr } = await run(["test-shop", "2100-01-01"], unreachable);
    expect({ code, stdout }).toEqual({ code: 1, stdout: "" });
    expect(stderr).toContain("connect ECONNREFUSED 127.0.0.1:1");
    expect(stderr).not.toContain(SECRET);
  }, 60_000);
});
