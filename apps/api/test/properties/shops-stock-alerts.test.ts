import { execFile } from "node:child_process";
import fs, {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const print = (line: string) => void printed.push(line);
    vi.spyOn(console, "log").mockImplementation(print);
    vi.spyOn(console, "error").mockImplementation(print);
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
    // Records added before this run, each for one of the shops.
    added: fc.array(
      fc.record({
        shop: fc.nat(2),
        minutes: fc.oneof(
          { weight: 3, arbitrary: fc.integer({ min: 1, max: 3 }) },
          // The clock can be set back here too, onto another record's time or before it.
          { weight: 1, arbitrary: fc.integer({ min: -4, max: 0 }) },
        ),
      }),
      { maxLength: 3 },
    ),
    outcomes: fc.tuple(outcome, outcome, outcome),
  });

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
        async (steps, url, broken) => {
          directory = mkdtempSync(join(tmpdir(), "shops-stock-alerts-"));
          printed = [];
          if (broken) writeFileSync(join(directory, "test-broken.jsonl"), "{");
          const expected = new Map<string, string[]>();
          const accepted = new Map<string, string[]>();
          const recorded = new Map<string, { at: number; alert: string | undefined }>();
          const ids = new Set<string>();
          const record = (slug: string, minutes: number) => {
            const last = recorded.get(slug);
            const at = (last?.at ?? Date.parse("2026-11-01T12:01:00Z")) + minutes * MINUTE;
            const checkedAt = new Date(at).toISOString();
            // An ID is a record's time, or the next free millisecond when it shares one.
            let id = at;
            while (ids.has(`${slug} ${id}`)) id++;
            ids.add(`${slug} ${id}`);
            const event = last?.alert === undefined ? "alert" : "recovery";
            const alert = last?.alert ?? new Date(id).toISOString();
            const issue = event === "alert" ? "missed" : null;
            const row = { event, source: `stock:${slug}`, checkedAt, due: "2026-11-01", issue };
            appendFileSync(join(directory, `${slug}.jsonl`), `${JSON.stringify(row)}\n`);
            expected.set(slug, [
              ...(expected.get(slug) ?? []),
              `${event === "alert" ? "alerting" : "ok"} stock:${slug}:${alert}`,
            ]);
            recorded.set(slug, { at, alert: event === "alert" ? alert : undefined });
          };
          let now = Date.parse("2026-11-01T12:30:00Z");
          const run = async (outcomes: readonly Outcome[]) => {
            const asked: string[] = [];
            const ran = await sendStockAlerts({
              directory,
              url,
              now: new Date(now),
              send: async (address, init) => {
                expect([address, init!.redirect]).toEqual([url, "manual"]);
                const { alert_uid: uid, state } = JSON.parse(init!.body as string) as {
                  alert_uid: string;
                  state: string;
                };
                const slug = uid.split(":")[1]!;
                asked.push(slug);
                const outcome = outcomes[Number(slug.at(-1))]!;
                if (outcome === "timeout")
                  throw new DOMException(`no answer from ${url}`, "TimeoutError");
                if (outcome === "refused")
                  throw new TypeError("fetch failed", {
                    cause: Object.assign(new Error(`connect ${url}`), { code: "ECONNREFUSED" }),
                  });
                if (outcome === "quotes the address") throw new Error(`can't reach ${url}`);
                if (accepts(outcome))
                  accepted.set(slug, [...(accepted.get(slug) ?? []), `${state} ${uid}`]);
                return new Response(null, { status: outcome });
              },
            });
            // One notice a shop, so an alert is processed well before its recovery.
            expect(asked).toHaveLength(new Set(asked).size);
            expect(ran).toBe(!broken);
          };

          for (const { seconds, added, outcomes } of steps) {
            for (const { shop, minutes } of added) record(`test-shop-${shop}`, minutes);
            now += seconds * 1000;
            await run(outcomes);
            for (const [slug, notices] of accepted)
              expect(notices).toEqual(expected.get(slug)!.slice(0, notices.length));
          }
          // The receiver stays up from here on.
          const most = Math.max(0, ...[...expected.values()].map((list) => list.length));
          for (let n = 0; n <= most + 1; n++) {
            now += 11 * MINUTE;
            await run([200, 200, 200]);
          }
          expect(accepted).toEqual(expected);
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
            [{ seconds: 1, added: [{ shop: 0, minutes: 1 }], outcomes: [200, 200, 200] }],
            `https://x.example/${SECRET}`,
            false,
          ],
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

    // An ordinary day and the two that change to and from daylight saving time.
    for (const day of ["2026-03-08", "2026-11-01", "2026-12-23"]) {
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
  // Makes the file that marks a container exist, or not, for the command alone.
  const host = (inContainer: boolean) =>
    `data:text/javascript,${encodeURIComponent(`
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const real = fs.existsSync;
      fs.existsSync = (path) => path === "/run/.containerenv" ? ${inContainer} : real(path);
      syncBuiltinESMExports();`)}`;
  const run = (args: string[], inContainer: boolean) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(
        apiBin("tsx"),
        ["src/tools/check-stock.ts", ...args],
        {
          env: {
            ...process.env,
            NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${host(inContainer)}`,
          },
        },
        (error, stdout, stderr) =>
          resolve({
            code: Number(error?.code ?? 0),
            stdout: stdout.replace(/"checkedAt":"[^"]*",/, ""),
            stderr,
          }),
      );
    });

  // (#1167) It once refused to run anywhere but in the rehearsal container.
  it("gives the same answer on every host, and fails only for a bad shop or day", async () => {
    const good = fc.constant<string[]>(["test-no-such-shop", "2100-01-01"]);
    const bad = fc.constantFrom<string[][]>(
      ...[
        ["Test-Shop", "2100-01-01"],
        ["-shop", "2100-01-01"],
        ["..", "2100-01-01"],
      ],
      ...[["", "2100-01-01"], ["test-shop", "2026-02-30"], ["test-shop"], ["test-shop", ""]],
    );
    await fc.assert(
      fc.asyncProperty(fc.oneof(good, bad), async (args) => {
        const [live, contained] = await Promise.all([run(args, false), run(args, true)]);
        expect(live).toEqual(contained);
        if (args[0] === "test-no-such-shop") {
          expect(live).toMatchObject({ code: 0, stderr: "" });
          expect(JSON.parse(live.stdout)).toMatchObject({
            source: "stock:test-no-such-shop",
            issue: null,
          });
        } else {
          expect(live).toMatchObject({ code: 1, stdout: "" });
        }
      }),
      { ...runs(2), examples: [[["test-no-such-shop", "2100-01-01"]]] },
    );
  }, 60_000);
});
