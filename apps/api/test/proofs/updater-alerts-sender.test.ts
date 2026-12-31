// Claims about how stock alerts leave the server: src/tools/send-stock-alerts.ts,
// src/lib/stock-alert-file.ts and the parts of src/tools/check-stock.ts that name a shop's files
// and import service. Each runs the real code on every value of the finite domain that its
// comment names. The verify-invariants skill's StockAlerts and ReplaceFile models cover the check
// and the sender side by side, and its updater-alerts.py the times between units.
// LCB_PROOFS=full takes the larger domain.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shopSlug } from "@/lib/shop-file";
import { replaceFile } from "@/lib/stock-alert-file";
import { systemdImportService } from "@/tools/check-stock";
import { sendStockAlerts } from "@/tools/send-stock-alerts";
import { textsOf } from "./search-text-cases";

const full = process.env.LCB_PROOFS === "full";
const MINUTE = 60_000;
const start = Date.parse("2026-11-01T12:00:00Z");
const slug = "test-downtown";

let directory: string;
beforeEach(() => {
  directory = fs.mkdtempSync(join(tmpdir(), "stock-proofs-"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  fs.rmSync(directory, { recursive: true, force: true });
});

/** The named exports of a Node module follow its default export only when asked. */
function replaceCall<T extends object, K extends keyof T>(module: T, name: K, call: T[K]) {
  const before = module[name];
  module[name] = call;
  syncBuiltinESMExports();
  return () => {
    module[name] = before;
    syncBuiltinESMExports();
  };
}

/** Alerts and recoveries by turns, one a minute, as an earlier version of the check recorded them. */
const records = (count: number, shop = slug) =>
  Array.from({ length: count }, (_, at) => ({
    id: `id-${at}`,
    event: at % 2 ? "recovery" : "alert",
    source: `stock:${shop}`,
    checkedAt: new Date(start + at * MINUTE).toISOString(),
    due: "2026-11-01",
    issue: at % 2 ? null : "missed",
  }));
/** Three missed days, then a delivery that closes all three at once, as the check records them. */
const threeDays = () => {
  const row = { source: `stock:${slug}`, due: "2026-11-01" };
  const alerts = ["a", "b", "c"].map((id, at) => ({
    ...{ ...row, id, event: "alert", issue: "missed", due: `2026-11-0${at + 1}` },
    checkedAt: new Date(start + at * 24 * 60 * MINUTE).toISOString(),
  }));
  const checkedAt = new Date(start + 48 * 60 * MINUTE + 5 * MINUTE).toISOString();
  const recoveries = alerts.map(({ id: closes }) => ({
    ...{ ...row, id: `r-${closes}`, event: "recovery", issue: null, checkedAt, closes },
  }));
  return [...alerts, ...recoveries];
};
/** What the receiver gets for them, each recovery with its own alert's ID. */
const THREE_DAYS = ["alerting", "ok"].flatMap((state) =>
  ["a", "b", "c"].map((id) => `${state} stock:${slug}:${id}`),
);
/** What it gets for the first `count` of `records`, each recovery with the ID of the one before. */
const byTurns = (count: number, shop = slug, older = false) =>
  records(count, shop).map(({ event }, at, all) => {
    const { id, checkedAt } = event === "alert" ? all[at]! : all[at - 1]!;
    return `${event === "alert" ? "alerting" : "ok"} stock:${shop}:${older ? checkedAt : id}`;
  });
const historyFile = (shop = slug) => join(directory, `${shop}.jsonl`);
const progressFile = (shop = slug) => join(directory, `${shop}.sent.json`);
const record = (count: number, shop = slug, older = false) =>
  fs.writeFileSync(
    historyFile(shop),
    records(count, shop)
      .map((one) => JSON.stringify(older ? { ...one, id: undefined } : one) + "\n")
      .join(""),
  );

interface Notice {
  alert_uid: string;
  state: "alerting" | "ok";
  message: string;
}
/** One run of the sender at `now`. The receiver gets each notice, then `answer` says how it went. */
async function send(now: number, answer = () => new Response("Ok.")) {
  const received: Notice[] = [];
  const good = await sendStockAlerts({
    directory,
    url: "https://receiver.example/x/",
    now: new Date(now),
    send: async (_url, init) => {
      received.push(JSON.parse(init!.body as string) as Notice);
      return answer();
    },
  });
  return { good, received };
}
const nameOf = ({ state, alert_uid }: Notice) => `${state} ${alert_uid}`;
/** The times in a notice, in minutes. An alert's message has its own, a recovery's also its end. */
const timesOf = ({ message }: Notice) =>
  message.match(/\d{4}-[\d-]+T[\d:.]+Z/g)!.map((time) => (Date.parse(time) - start) / MINUTE);
/** The place in `records` of the one a notice is about, by its times alone. */
const placeOf = (notice: Notice) => timesOf(notice)[notice.state === "ok" ? 1 : 0]!;
/** The times in the notices of `threeDays`: each alert's, then with the delivery's five minutes on. */
const THREE_DAYS_TIMES = [[0], [1440], [2880], [0, 2885], [1440, 2885], [2880, 2885]];

describe("a shop's notices", () => {
  const lost = () => {
    throw new Error("connection lost");
  };
  const died = () => {
    throw new Error("died here");
  };
  // How a run can end. The process can also die just before or after its progress is in place.
  const ENDS = {
    accepted: { answer: undefined, renames: true, dies: false },
    refused: { answer: () => new Response("", { status: 500 }), renames: true, dies: false },
    "answer lost": { answer: lost, renames: true, dies: false },
    "died before saving": { answer: undefined, renames: false, dies: true },
    "died after saving": { answer: undefined, renames: true, dies: true },
  };
  const ends = Object.values(ENDS);

  // Every way that the first runs can end, in every order, then a receiver that works. The runs
  // are 5 minutes apart, so none has to wait. 5^2 = 25 orders, or 5^6 = 15,625 in full.
  it("each arrive, first in the order recorded, however the runs before them ended", async () => {
    const disturbed = full ? 6 : 2;
    const COUNT = 3;
    const rename = fs.renameSync;
    for (let order = 0; order < ends.length ** disturbed; order++) {
      record(COUNT);
      fs.rmSync(progressFile(), { force: true });
      const heard: string[] = [];
      const places: number[] = [];
      for (let run = 0; run < disturbed + COUNT + 1; run++) {
        const end = ends[run < disturbed ? Math.floor(order / ends.length ** run) % 5 : 0]!;
        const restore = replaceCall(fs, "renameSync", (from, to) => {
          if (end.renames) rename(from, to);
          if (end.dies) died();
        });
        const { good, received } = await send(start + (run + 1) * 5 * MINUTE, end.answer);
        restore();
        expect(good).toBe(!(end.dies && received.length > 0));
        // A refused notice was not accepted. After a lost answer it was.
        if (end === ENDS.refused) continue;
        heard.push(...received.map(nameOf));
        places.push(...received.map(placeOf));
      }
      // Each repeat is of the notice that wasn't confirmed, never of an older one.
      const once = heard.filter((name, at) => name !== heard[at - 1]);
      expect(once, `order ${order}`).toEqual(byTurns(COUNT));
      expect(places, `order ${order}`).toEqual(places.toSorted((a, b) => a - b));
      expect([...new Set(places)]).toEqual([0, 1, 2]);
    }
  }, 1_800_000);

  // Every progress a run can start from, and every way that run can end: 6 x 5 = 30 cases. Each
  // goes on with a sender started from the files alone.
  it("reach the group of their own day, wherever a run stopped and however it ended", async () => {
    const rename = fs.renameSync;
    const rows = threeDays();
    fs.writeFileSync(historyFile(), rows.map((row) => JSON.stringify(row) + "\n").join(""));
    for (let before = 0; before < rows.length; before++) {
      for (const [name, end] of Object.entries(ENDS)) {
        const sent = rows.slice(0, before).map(({ id }) => id);
        const progress = { sent, sentThrough: null, triedAt: null, failures: 0 };
        fs.writeFileSync(progressFile(), JSON.stringify(progress));
        const restore = replaceCall(fs, "renameSync", (from, to) => {
          if (end.renames) rename(from, to);
          if (end.dies) died();
        });
        const first = await send(start, end.answer);
        restore();
        const heard = first.received.map(nameOf);
        const times = first.received.map(timesOf);
        expect(heard, name).toEqual([THREE_DAYS[before]]);
        for (let run = 1; run <= rows.length; run++) {
          const { received } = await send(start + run * 5 * MINUTE);
          heard.push(...received.map(nameOf));
          times.push(...received.map(timesOf));
        }
        // It comes again unless the progress says that it was accepted.
        const again = end !== ENDS.accepted && end !== ENDS["died after saving"];
        expect(heard, `${before} sent, ${name}`).toEqual([
          ...(again ? [THREE_DAYS[before]] : []),
          ...THREE_DAYS.slice(before),
        ]);
        expect(times, `${before} sent, ${name}`).toEqual([
          ...(again ? [THREE_DAYS_TIMES[before]] : []),
          ...THREE_DAYS_TIMES.slice(before),
        ]);
      }
    }
  });

  // An empty queue is what makes a missed delivery reach a phone minutes after it is found.
  // Every queue up to 20 notices, sent a minute apart to a receiver that works again after four
  // failed tries.
  it("leave one a run, so a new alert waits a minute for each older one", async () => {
    for (let older = 0; older <= 20; older += 2) {
      record(older + 1);
      const triedAt = new Date(start - 5 * MINUTE);
      const progress = { sent: [], sentThrough: null, triedAt, failures: 4 };
      fs.writeFileSync(progressFile(), JSON.stringify(progress));
      for (let run = 0; run <= older; run++) {
        const { received } = await send(start + run * MINUTE);
        expect(received.map(nameOf)).toEqual([byTurns(older + 1)[run]]);
        expect(received.map(placeOf)).toEqual([run]);
      }
      expect((await send(start + (older + 1) * MINUTE)).received).toEqual([]);
    }
  });

  // Every whole second up to 5.5 minutes after a try, for 0 to 6 failed tries.
  it("wait 30 s after a try, then 1, 2, 4 and 5 minutes less 30 s as tries fail", async () => {
    const waits = [30, 30, 90, 210, 270, 270, 270];
    record(1);
    for (const [failures, wait] of waits.entries()) {
      const triedAt = new Date(start);
      const progress = JSON.stringify({ sent: [], sentThrough: null, triedAt, failures });
      const step = full ? 1 : 10;
      for (let second = 0; second <= 330; second += step) {
        fs.writeFileSync(progressFile(), progress);
        const { received } = await send(start + second * 1000);
        expect(received.length, `${second} s after ${failures} failures`).toBe(
          second >= wait ? 1 : 0,
        );
      }
      // The exact edge, to the millisecond.
      fs.writeFileSync(progressFile(), progress);
      expect((await send(start + wait * 1000 - 1)).received).toEqual([]);
    }
  }, 120_000);

  // Every file of up to 8 records by turns, read from every point of progress. An older version
  // gave its records no ID and kept the time of the last one sent.
  it.each([
    ["the ID", false],
    ["an older version's time", true],
  ])(
    "carry one alert_uid from %s for an alert and its recovery, and another for each other one",
    async (_, older) => {
      const shops = [slug, "test", "test-downtown-2"];
      const uids = new Set<string>();
      for (const shop of shops) {
        for (let count = 1; count <= 8; count++) {
          for (let sent = 0; sent < count; sent++) {
            for (const file of fs.readdirSync(directory)) fs.rmSync(join(directory, file));
            record(count, shop, older);
            const before = records(sent);
            const sentThrough = before.at(-1)?.checkedAt ?? null;
            const passed = older ? {} : { sent: before.map(({ id }) => id) };
            const progress = JSON.stringify({ ...passed, sentThrough, triedAt: null, failures: 0 });
            fs.writeFileSync(progressFile(shop), progress);
            const { received } = await send(start + 60 * MINUTE);
            expect(received.map(nameOf)).toEqual([byTurns(count, shop, older)[sent]]);
            expect(received.map(placeOf)).toEqual([sent]);
            uids.add(received[0]!.alert_uid);
          }
        }
      }
      expect(uids.size).toBe(shops.length * 4);
    },
  );
});

describe("the files of a shop's alerts", () => {
  // Every slug of up to 4 characters from a, 0 and the hyphen, each with every file that the two
  // tools make for it.
  it("are read as a history only when they are that shop's", async () => {
    const slugs = textsOf(["a", "0", "-"], 4).filter((text) => shopSlug.test(text));
    expect(slugs).toHaveLength(50);
    for (const shop of slugs) {
      record(1, shop);
      const progress = { sent: [], sentThrough: null, triedAt: null, failures: 0 };
      fs.writeFileSync(progressFile(shop), JSON.stringify(progress));
      // What a crash can leave of either file.
      fs.writeFileSync(historyFile(shop) + ".next", "cut sho");
      fs.writeFileSync(progressFile(shop) + ".next", "cut sho");
    }
    fs.writeFileSync(join(directory, "no-receiver"), "");
    const { good, received } = await send(start + 60 * MINUTE);
    expect(good).toBe(true);
    const from = received.map(({ alert_uid }) => alert_uid.split(":")[1]);
    expect(from.toSorted()).toEqual(slugs.toSorted());
  });

  it("have no dot in their names", () => {
    // A dot would let one shop's progress pass for another shop's history.
    const between = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code)).filter(
      (one) => shopSlug.test(`a${one}a`),
    );
    expect(between.join("")).toBe("-0123456789abcdefghijklmnopqrstuvwxyz");
  });
});

// The ReplaceFile model shows that these steps in this order survive a power cut at any point.
describe("replacing an alert file", () => {
  const STEPS = ["writeFileSync", "renameSync", "openSync", "fsyncSync", "closeSync"] as const;

  /** Replaces a file, with `around` run in place of each step that replaceFile itself takes. */
  function replaceWith(
    path: string,
    around: (step: string, args: unknown[], real: () => unknown) => unknown,
  ) {
    // Node can take some of these steps itself inside another.
    let inside = false;
    const restores = STEPS.map((step) => {
      const call = fs[step] as (...args: unknown[]) => unknown;
      return replaceCall(fs, step, ((...args: unknown[]) => {
        if (inside) return call(...args);
        inside = true;
        try {
          return around(step, args, () => call(...args));
        } finally {
          inside = false;
        }
      }) as never);
    });
    try {
      replaceFile(path, "new\n");
    } finally {
      for (const restore of restores) restore();
    }
  }

  it("syncs the new file, puts it in place, then syncs its folder", () => {
    const calls: unknown[][] = [];
    const path = join(directory, "a.jsonl");
    replaceWith(path, (step, args, real) => {
      // A handle's number says nothing, and only the folder is opened here.
      calls.push([step, ...args.map((arg) => (typeof arg === "number" ? "folder" : arg))]);
      return real();
    });
    expect(calls).toEqual([
      ["writeFileSync", `${path}.next`, "new\n", { mode: 0o600, flush: true }],
      ["renameSync", `${path}.next`, path],
      ["openSync", directory, "r"],
      ["fsyncSync", "folder"],
      ["closeSync", "folder"],
    ]);
  });

  // Dying before or after each of the five steps.
  it("leaves the whole old file or the whole new one wherever it stops", () => {
    const path = join(directory, "a.jsonl");
    const left = STEPS.flatMap((last) =>
      [false, true].map((after) => {
        fs.writeFileSync(path, "old\n");
        const stop = () =>
          replaceWith(path, (step, _args, real) => {
            if (step === last && !after) throw new Error("died here");
            const given = real();
            if (step === last) throw new Error("died here");
            return given;
          });
        expect(stop).toThrow("died here");
        return fs.readFileSync(path, "utf8");
      }),
    );
    expect(left).toEqual([...Array(3).fill("old\n"), ...Array(7).fill("new\n")]);
  });
});

describe("a shop's import service", () => {
  // Every state systemd's own `systemctl --state=help` lists for a unit, and no answer.
  const STATES = {
    active: "unavailable",
    reloading: "unavailable",
    inactive: "unavailable",
    failed: "failed",
    activating: "running",
    deactivating: "unavailable",
    maintenance: "unavailable",
    refreshing: "unavailable",
  };

  // An import that ran as any other type than oneshot would be active, so nobody would wait for it.
  it("counts as running only while it is activating, as a oneshot unit is", () => {
    const seen = Object.keys(STATES).map((state) => {
      const answer = { status: 0, stdout: `${state}\n` } as never;
      const restore = replaceCall(childProcess, "spawnSync", (() => answer) as never);
      const found = systemdImportService("lcb-import-test.service");
      restore();
      return [state, found];
    });
    expect(Object.fromEntries(seen)).toEqual(STATES);
    for (const status of [1, null]) {
      const answer = { status, stdout: "activating\n" } as never;
      const restore = replaceCall(childProcess, "spawnSync", (() => answer) as never);
      expect(systemdImportService("lcb-import-test.service")).toBe("unavailable");
      restore();
    }
  });
});
