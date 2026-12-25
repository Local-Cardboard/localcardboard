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

const full = process.env.LCB_PROOFS === "full";
const MINUTE = 60_000;
const start = Date.parse("2026-11-01T12:00:00Z");
const slug = "test-downtown";

/**
 * Keep throwaway alert files in RAM on Linux when /dev/shm is writable (matching proofs.yml's
 * TMPDIR=/dev/shm), since replaceFile writes and fsyncs thousands of tiny files.
 */
function makeTempDirectory(): string {
  if (process.platform === "linux") {
    try {
      if (fs.statSync("/dev/shm").isDirectory()) {
        fs.accessSync("/dev/shm", fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
        return fs.mkdtempSync(join("/dev/shm", "stock-proofs-"));
      }
    } catch {
      // Fall back to os.tmpdir() when /dev/shm is absent or not writable.
    }
  }
  return fs.mkdtempSync(join(tmpdir(), "stock-proofs-"));
}

let directory = "";
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  directory = makeTempDirectory();
});
afterEach(() => {
  try {
    vi.restoreAllMocks();
    syncBuiltinESMExports();
  } finally {
    if (directory) {
      fs.rmSync(directory, { recursive: true, force: true });
      directory = "";
    }
  }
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

/** Alerts and recoveries by turns, one a minute, as the check records them. */
const records = (count: number, shop = slug) =>
  Array.from({ length: count }, (_, at) => ({
    id: `id-${at}`,
    event: at % 2 ? "recovery" : "alert",
    source: `stock:${shop}`,
    checkedAt: new Date(start + at * MINUTE).toISOString(),
    due: "2026-11-01",
    issue: at % 2 ? null : "missed",
  }));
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
/** The record a notice is about. An alert's message has its own time, a recovery's also its end. */
const placeOf = ({ state, message }: Notice) => {
  const times = message.match(/\d{4}-[\d-]+T[\d:.]+Z/g)!;
  return (Date.parse(times[state === "ok" ? 1 : 0]!) - start) / MINUTE;
};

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
      const heard: number[] = [];
      for (let run = 0; run < disturbed + COUNT + 1; run++) {
        const end = ends[run < disturbed ? Math.floor(order / ends.length ** run) % 5 : 0]!;
        const restore = replaceCall(fs, "renameSync", (from, to) => {
          if (end.renames) rename(from, to);
          if (end.dies) died();
        });
        let good: boolean;
        let received: Notice[];
        try {
          ({ good, received } = await send(start + (run + 1) * 5 * MINUTE, end.answer));
        } finally {
          restore();
        }
        expect(good).toBe(!(end.dies && received.length > 0));
        // A refused notice was not accepted. After a lost answer it was.
        if (end !== ENDS.refused) heard.push(...received.map(placeOf));
      }
      // Each repeat is of the notice that wasn't confirmed, never of an older one.
      expect(heard, `order ${order}`).toEqual(heard.toSorted((a, b) => a - b));
      expect([...new Set(heard)]).toEqual([0, 1, 2]);
    }
  }, 1_800_000);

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
      const uids = new Map<string, string>();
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
            expect(received.map(placeOf)).toEqual([sent]);
            const incident = `${shop} ${Math.floor(sent / 2)}`;
            expect(uids.get(incident) ?? received[0]!.alert_uid).toBe(received[0]!.alert_uid);
            uids.set(incident, received[0]!.alert_uid);
          }
        }
      }
      expect(uids.size).toBe(shops.length * 4);
      expect(new Set(uids.values()).size).toBe(uids.size);
    },
  );
});

describe("the files of a shop's alerts", () => {
  // Every slug of up to 4 characters from a, 0 and the hyphen, each with every file that the two
  // tools make for it.
  it("are read as a history only when they are that shop's", async () => {
    const letters = ["a", "0", "-"];
    let words = [""];
    const slugs: string[] = [];
    for (let length = 1; length <= 4; length++) {
      words = words.flatMap((word) => letters.map((letter) => word + letter));
      slugs.push(...words.filter((word) => shopSlug.test(word)));
    }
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

  it("take the same names in the check as in the shop list", () => {
    const source = fs.readFileSync("src/tools/check-stock.ts", "utf8");
    expect(source).toContain(`.regex(/${shopSlug.source}/)`);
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
