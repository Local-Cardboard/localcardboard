import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendStockAlerts } from "@/tools/send-stock-alerts";

const secret = "0123secret";
const url = `https://receiver.example/integrations/${secret}/`;
const start = Date.parse("2026-11-01T12:01:30Z");

let directory: string;
let printed: string[];
let received: { alert_uid: string; state: string; title: string; message: string }[];
let answer: () => Response;
let requests: RequestInit[];
let recorded: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stock-alerts-"));
  printed = [];
  received = [];
  requests = [];
  recorded = 0;
  answer = () => new Response("Ok.");
  // Whole, as an address could be in any argument or part of an error.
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

// Each run starts from the files alone, as after a restart.
const run = (seconds: number, address: string | undefined = url) =>
  sendStockAlerts({
    directory,
    url: address,
    now: new Date(start + seconds * 1000),
    send: async (_address, init) => {
      requests.push(init!);
      const response = answer();
      if (response.ok) received.push(JSON.parse(init!.body as string));
      return response;
    },
  });
const line = (slug: string, event: "alert" | "recovery", checkedAt: string) => ({
  event,
  source: "stock:" + slug,
  checkedAt,
  due: "2026-11-01",
  issue: event === "alert" ? "missed" : null,
});
const append = (slug: string, row: object) =>
  appendFileSync(join(directory, slug + ".jsonl"), JSON.stringify(row) + "\n");
// The first record's ID is id-1, the second's id-2 and so on.
const record = (...[slug, event, checkedAt]: Parameters<typeof line>) =>
  append(slug, { id: `id-${++recorded}`, ...line(slug, event, checkedAt) });
const uid = "stock:test-downtown:id-1";
const notices = () => received.map(({ alert_uid, state }) => [alert_uid, state]);

it("sends an alert, then its recovery on a later run, each once", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  record("test-downtown", "recovery", "2026-11-01T12:06:00Z");
  expect(await run(300)).toBe(true);
  expect(received).toHaveLength(1);
  // Started by hand straight after, it still leaves the receiver time to process the alert.
  await run(310);
  expect(received).toHaveLength(1);
  for (const seconds of [360, 420, 480]) await run(seconds);
  expect(received).toEqual([
    {
      alert_uid: uid,
      title: "Missed stock delivery: test-downtown, due 2026-11-01",
      state: "alerting",
      message: "Open since 2026-11-01T12:01:00.000Z.",
    },
    {
      alert_uid: uid,
      title: "Cleared: Missed stock delivery: test-downtown, due 2026-11-01",
      state: "ok",
      message: "Open from 2026-11-01T12:01:00.000Z to 2026-11-01T12:06:00.000Z.",
    },
  ]);
});

it.each<[string, () => Response]>([
  ["HTTP 500", () => new Response(null, { status: 500 })],
  ["HTTP 302", () => new Response(null, { status: 302, headers: { location: "/login" } })],
  [
    "no answer in 10 seconds",
    () => {
      throw new DOMException(`timeout at ${url}`, "TimeoutError");
    },
  ],
  [
    "ECONNREFUSED",
    () => {
      const cause = Object.assign(new Error(`connect ${url}`), { code: "ECONNREFUSED" });
      throw new TypeError("fetch failed", { cause });
    },
  ],
])("retries less and less often on %s, and keeps the order", async (reason, failing) => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  answer = failing;
  const tries: number[] = [];
  for (let minute = 0; minute <= 18; minute++) {
    if (minute === 3) record("test-downtown", "recovery", "2026-11-01T12:04:00Z");
    const before = requests.length;
    expect(await run(minute * 60)).toBe(true);
    if (requests.length > before) tries.push(minute);
  }
  expect(tries).toEqual([0, 1, 3, 7, 12, 17]);
  expect(requests.every(({ signal, redirect }) => signal && redirect === "manual")).toBe(true);
  expect(printed.at(-1)).toContain(`not delivered, ${reason}. Failed tries: 6.`);
  expect(printed.join()).not.toContain(secret);

  answer = () => new Response("Ok.");
  for (const minute of [22, 23, 24]) await run(minute * 60);
  expect(notices()).toEqual([
    [uid, "alerting"],
    [uid, "ok"],
  ]);
});

// Someone can delete the file, or a part of it, and the clock can be set back onto a time that a
// record already has. Neither may skip a record or repeat one.
describe("a shop's file", () => {
  const slug = "test-downtown";
  const file = () => join(directory, slug + ".jsonl");
  const progress = () => join(directory, slug + ".sent.json");
  const keep = (from: number, to: number) => {
    const lines = readFileSync(file(), "utf8").split(/(?<=\n)/);
    writeFileSync(file(), lines.slice(from, to).join(""));
  };
  const runs = async (from: number, to: number) => {
    for (let minute = from; minute <= to; minute++) expect(await run(minute * 60)).toBe(true);
  };

  it.each<[string, () => void]>([
    ["deleted", () => rmSync(file())],
    ["emptied", () => writeFileSync(file(), "")],
  ])("is sent in full after it was %s, whatever times it has", async (_, startOver) => {
    record(slug, "alert", "2026-11-02T12:01:00Z");
    await runs(0, 0);
    startOver();
    await runs(1, 1);
    record(slug, "alert", "2026-11-02T12:01:00Z");
    record(slug, "recovery", "2026-11-01T12:06:00Z");
    await runs(2, 5);
    expect(notices()).toEqual([
      [uid, "alerting"],
      ["stock:test-downtown:id-2", "alerting"],
      ["stock:test-downtown:id-2", "ok"],
    ]);
  });

  it("repeats nothing after its last records were deleted", async () => {
    record(slug, "alert", "2026-11-01T12:01:00Z");
    record(slug, "recovery", "2026-11-01T12:06:00Z");
    record(slug, "alert", "2026-11-01T12:11:00Z");
    await runs(0, 3);
    keep(0, 2);
    record(slug, "alert", "2026-11-01T12:16:00Z");
    await runs(4, 7);
    expect(notices()).toEqual([
      [uid, "alerting"],
      [uid, "ok"],
      ["stock:test-downtown:id-3", "alerting"],
      ["stock:test-downtown:id-4", "alerting"],
    ]);
  });

  // The recoveries of the first and the second incident lose their alert.
  it("is sent without a recovery whose alert was deleted, and goes on after it", async () => {
    record(slug, "alert", "2026-11-01T12:01:00Z");
    record(slug, "recovery", "2026-11-01T12:06:00Z");
    record(slug, "alert", "2026-11-01T12:11:00Z");
    record(slug, "recovery", "2026-11-01T12:16:00Z");
    await runs(0, 0);
    keep(1, 4);
    await runs(1, 1);
    const [first, , last] = readFileSync(file(), "utf8").split(/(?<=\n)/);
    writeFileSync(file(), first! + last!);
    record(slug, "alert", "2026-11-01T12:21:00Z");
    record(slug, "recovery", "2026-11-01T12:26:00Z");
    await runs(2, 5);
    expect(notices()).toEqual([
      [uid, "alerting"],
      ["stock:test-downtown:id-3", "alerting"],
      ["stock:test-downtown:id-5", "alerting"],
      ["stock:test-downtown:id-5", "ok"],
    ]);
  });

  it("is sent up to a line that can't be read, then fails the run", async () => {
    record(slug, "alert", "2026-11-01T12:01:00Z");
    appendFileSync(file(), "{\n");
    await runs(0, 0);
    expect(await run(60)).toBe(false);
    expect(notices()).toEqual([[uid, "alerting"]]);
  });

  // No ID in a record, and the last one's time as progress. The recovery has its alert's time.
  it("goes on where an older version stopped", async () => {
    const at = ["12:01", "12:06", "12:11", "12:11"].map((time) => `2026-11-01T${time}:00.000Z`);
    for (const [n, time] of at.entries())
      append(slug, line(slug, n % 2 ? "recovery" : "alert", time));
    writeFileSync(progress(), JSON.stringify({ sentThrough: at[2], triedAt: at[2], failures: 0 }));
    record(slug, "alert", "2026-11-01T12:21:00Z");
    answer = () => new Response(null, { status: 500 });
    await runs(0, 0);
    answer = () => new Response("Ok.");
    await runs(2, 6);
    expect(notices()).toEqual([
      [`stock:test-downtown:${at[2]}`, "ok"],
      [uid, "alerting"],
    ]);
  });

  // The server went back to it for a while, or the clock was set back while it ran. It counted a
  // record with an earlier one's time as a millisecond later.
  it.each<[string, string[], string, boolean]>([
    ["records with an ID", ["12:01:00.000", "12:06:00.000"], "12:06:00.000", true],
    ["records that share a time", ["12:01:00.000", "12:01:00.000"], "12:01:00.001", false],
    ["a record dated before the last", ["18:01:00.000", "12:06:00.000"], "12:06:00.000", false],
  ])("goes on after an older version sent %s", async (_, times, through, ids) => {
    for (const [n, time] of [...times, times[0]!].entries()) {
      const row = line(slug, n % 2 ? "recovery" : "alert", `2026-11-01T${time}Z`);
      append(slug, ids ? { id: `id-${n + 1}`, ...row } : row);
    }
    const sentThrough = `2026-11-01T${through}Z`;
    writeFileSync(progress(), JSON.stringify({ sentThrough, triedAt: null, failures: 0 }));
    await runs(0, 2);
    expect(received.map(({ state }) => state)).toEqual(["alerting"]);
  });

  // Four records, all sent. The new one has the time of the last of them while that one is left,
  // or else a time just before it.
  it.each([4, 3, 2, 0])(
    "repeats nothing of an older version's when its first %i records are left",
    async (left) => {
      const at = ["12:01", "12:06", "12:11", "12:16"].map((time) => `2026-11-01T${time}:00.000Z`);
      for (const [n, time] of at.entries())
        append(slug, line(slug, n % 2 ? "recovery" : "alert", time));
      const sentThrough = at[3]!;
      writeFileSync(progress(), JSON.stringify({ sentThrough, triedAt: sentThrough, failures: 0 }));
      keep(0, left);
      const time = left === 4 ? sentThrough : "2026-11-01T12:15:59.999Z";
      record(slug, left % 2 ? "recovery" : "alert", time);
      await runs(20, 24);
      expect(notices()).toEqual([
        left % 2 ? [`stock:test-downtown:${at[2]}`, "ok"] : [uid, "alerting"],
      ]);
    },
  );

  it("keeps the time of the last record sent, so an older version can go on from it", async () => {
    const sentThrough = () => JSON.parse(readFileSync(progress(), "utf8")).sentThrough;
    record(slug, "alert", "2026-11-01T12:01:00.000Z");
    record(slug, "recovery", "2026-11-01T12:06:00.000Z");
    const [accepted, refused] = [200, 500].map((status) => () => new Response(null, { status }));
    answer = refused!;
    await runs(0, 0);
    expect(sentThrough()).toBeNull();
    answer = accepted!;
    await runs(1, 1);
    answer = refused!;
    await runs(2, 2);
    expect(sentThrough()).toBe("2026-11-01T12:01:00.000Z");
  });

  it("sends only what is new on a long history, also after a record in its middle was deleted", async () => {
    const base = Date.parse("2026-10-01T00:00:00Z");
    const rows: string[] = [];
    const sent: string[] = [];
    for (let i = 0; i < 200; i++) {
      const id = `hist-${i}`;
      const event = i % 2 === 0 ? "alert" : "recovery";
      rows.push(
        JSON.stringify({
          id,
          ...line(slug, event, new Date(base + i * 60_000).toISOString()),
        }),
      );
      sent.push(id);
    }
    writeFileSync(file(), rows.join("\n") + "\n");
    const lastAt = new Date(base + 199 * 60_000).toISOString();
    writeFileSync(
      progress(),
      JSON.stringify({ sent, sentThrough: lastAt, triedAt: lastAt, failures: 0 }) + "\n",
    );
    await runs(0, 1);
    expect(notices()).toEqual([]);

    // Append an alert and its recovery; each is sent once.
    append(slug, { id: "new-1", ...line(slug, "alert", "2026-11-01T12:01:00Z") });
    await runs(2, 2);
    append(slug, { id: "new-2", ...line(slug, "recovery", "2026-11-01T12:06:00Z") });
    await runs(3, 3);
    expect(notices()).toEqual([
      [`stock:${slug}:new-1`, "alerting"],
      [`stock:${slug}:new-1`, "ok"],
    ]);

    // Delete a record in the middle and append a new alert.
    const current = readFileSync(file(), "utf8").split("\n").filter(Boolean);
    current.splice(50, 1);
    current.push(JSON.stringify({ id: "new-3", ...line(slug, "alert", "2026-11-01T12:11:00Z") }));
    writeFileSync(file(), current.join("\n") + "\n");
    await runs(4, 4);
    expect(notices()).toEqual([
      [`stock:${slug}:new-1`, "alerting"],
      [`stock:${slug}:new-1`, "ok"],
      [`stock:${slug}:new-3`, "alerting"],
    ]);
  });
});

describe("a shop with several alerts open", () => {
  const slug = "test-downtown";
  const file = () => join(directory, slug + ".jsonl");
  const progress = () => join(directory, slug + ".sent.json");
  const uidOf = (id: string) => `stock:${slug}:${id}`;
  const day = (n: number) => `2026-11-0${n}T12:01:00.000Z`;
  const alert = (id: string, n: number) =>
    append(slug, { id, ...line(slug, "alert", day(n)), due: `2026-11-0${n}` });
  const close = (id: string, closes: string, checkedAt = "2026-11-03T12:06:00.000Z") =>
    append(slug, { id, ...line(slug, "recovery", checkedAt), closes });
  const drop = (id: string) =>
    writeFileSync(
      file(),
      readFileSync(file(), "utf8")
        .split(/(?<=\n)/)
        .filter((row) => !row.includes(`"id":"${id}"`))
        .join(""),
    );
  const threeDays = () => {
    for (const [n, id] of ["a", "b", "c"].entries()) alert(id, n + 1);
    for (const id of ["a", "b", "c"]) close(`r-${id}`, id);
  };
  const runs = async (from: number, to: number) => {
    for (let minute = from; minute <= to; minute++) expect(await run(minute * 60)).toBe(true);
  };
  const all = [
    ...["a", "b", "c"].map((id) => [uidOf(id), "alerting"]),
    ...["a", "b", "c"].map((id) => [uidOf(id), "ok"]),
  ];

  // Whatever was accepted before a restart, also when an earlier version accepted it.
  it.each([0, 1, 2, 3, 4, 5, 6])(
    "gets each recovery with its own alert, going on after %i notices",
    async (sent) => {
      threeDays();
      const ids = ["a", "b", "c", "r-a", "r-b", "r-c"].slice(0, sent);
      const saved = { sent: ids, sentThrough: null, triedAt: null, failures: 0 };
      writeFileSync(progress(), JSON.stringify(saved));
      await runs(0, 7);
      expect(notices()).toEqual(all.slice(sent));
      expect(received.filter(({ state }) => state === "ok").map(({ title }) => title)).toEqual(
        [1, 2, 3]
          .slice(Math.max(0, sent - 3))
          .map((n) => `Cleared: Missed stock delivery: ${slug}, due 2026-11-0${n}`),
      );
      expect(JSON.stringify(received)).not.toMatch(/closes|r-a/);
    },
  );

  it("retries a refused recovery in the middle before the next one", async () => {
    threeDays();
    await runs(0, 3);
    answer = () => new Response(null, { status: 500 });
    await runs(4, 6);
    expect(notices()).toEqual(all.slice(0, 4));
    const tried = requests.slice(4).map(({ body }) => JSON.parse(body as string).alert_uid);
    expect(new Set(tried)).toEqual(new Set([uidOf("b")]));
    answer = () => new Response("Ok.");
    await runs(9, 12);
    expect(notices()).toEqual(all);
  });

  it("closes no neighbour for a recovery whose alert was deleted, and goes on after it", async () => {
    threeDays();
    drop("b");
    await runs(0, 7);
    expect(notices()).toEqual(all.filter(([uid]) => uid !== uidOf("b")));
  });

  it("sends no second recovery for an alert, nor one recorded before its alert", async () => {
    close("early", "a");
    threeDays();
    close("again", "a");
    await runs(0, 8);
    expect(notices()).toEqual(all);
  });

  // An earlier version wrote the first incident, and its progress can stop at any of its records.
  it.each([0, 1, 2, 3])(
    "goes on from an earlier version's history, of which it sent %i records",
    async (sent) => {
      const times = [1, 1, 1].map(day);
      for (const [n, time] of times.entries())
        append(slug, { ...line(slug, n % 2 ? "recovery" : "alert", time) });
      const ids = [0, 1, 2].map((ms) => `2026-11-01T12:01:00.00${ms}Z`);
      const sentThrough = sent ? ids[sent - 1] : null;
      writeFileSync(progress(), JSON.stringify({ sentThrough, triedAt: null, failures: 0 }));
      alert("b", 2);
      close("r-1", ids[2]!);
      close("r-2", "b");
      await runs(0, 7);
      expect(notices()).toEqual(
        [
          [uidOf(ids[0]!), "alerting"],
          [uidOf(ids[0]!), "ok"],
          [uidOf(ids[2]!), "alerting"],
          [uidOf("b"), "alerting"],
          [uidOf(ids[2]!), "ok"],
          [uidOf("b"), "ok"],
        ].slice(sent),
      );
    },
  );

  it.each([
    ["a line cut short", '{"id":"x","event":"rec'],
    ["a recovery that names no alert", JSON.stringify({ closes: null })],
    ["a recovery that names an empty ID", JSON.stringify({ closes: "" })],
    ["an alert that closes one", JSON.stringify({ event: "alert", issue: "missed", closes: "a" })],
  ])("gets everything before %s, then fails the run", async (_, broken) => {
    threeDays();
    let text = broken;
    if (broken.endsWith("}"))
      text = JSON.stringify({
        id: "x",
        ...line(slug, "recovery", "2026-11-03T12:11:00Z"),
        ...JSON.parse(broken),
      });
    appendFileSync(file(), text + "\n");
    await runs(0, 5);
    expect(notices()).toEqual(all);
    expect(await run(6 * 60)).toBe(false);
    expect(notices()).toEqual(all);
  });
});

describe("a history of an older version", () => {
  const slug = "test-downtown";
  const time = "2026-11-01T12:01:00.000Z";
  const older = (event: "alert" | "recovery", source = slug) => line(source, event, time);
  const runs = async (from: number, to: number) => {
    for (let minute = from; minute <= to; minute++) expect(await run(minute * 60)).toBe(true);
  };

  it("closes only the shop's own alert with a recovery that names none", async () => {
    append(slug, { id: "a", ...older("alert") });
    append(slug, { id: "b", ...older("alert", "test-midtown") });
    append(slug, older("recovery"));
    await runs(0, 4);
    expect(notices()).toEqual([
      ["stock:test-downtown:a", "alerting"],
      ["stock:test-midtown:b", "alerting"],
      ["stock:test-downtown:a", "ok"],
    ]);
  });

  // Records of one time without an ID are numbered from the first, so each one deleted renumbers
  // those after it. The recovery still names the alert as the receiver knows it.
  it.each([1, 2, 5])(
    "still closes an alert after %i closed ones of its own time were deleted",
    async (pairs) => {
      for (let n = 0; n < pairs; n++)
        for (const event of ["alert", "recovery"] as const) append(slug, older(event));
      append(slug, older("alert"));
      const id = `2026-11-01T12:01:00.${String(2 * pairs).padStart(3, "0")}Z`;
      await runs(0, 2 * pairs + 1);
      expect(notices().at(-1)).toEqual([`stock:${slug}:${id}`, "alerting"]);
      append(slug, { id: "b", ...line(slug, "alert", "2026-11-01T12:02:00.000Z") });
      const recovery = line(slug, "recovery", "2026-11-01T12:06:00.000Z");
      append(slug, { id: "r", ...recovery, closes: id });
      append(slug, { id: "rb", ...recovery, closes: "b" });
      const file = join(directory, slug + ".jsonl");
      const lines = readFileSync(file, "utf8").split(/(?<=\n)/);
      writeFileSync(file, lines.slice(2 * pairs).join(""));
      received = [];
      await runs(2 * pairs + 2, 2 * pairs + 7);
      expect(received).toHaveLength(3);
      expect(received).toMatchObject([
        { alert_uid: `stock:${slug}:b`, state: "alerting" },
        {
          alert_uid: `stock:${slug}:${id}`,
          title: `Cleared: Missed stock delivery: ${slug}, due 2026-11-01`,
          state: "ok",
          message: "Open from 2026-11-01T12:01:00.000Z to 2026-11-01T12:06:00.000Z.",
        },
        { alert_uid: `stock:${slug}:b`, state: "ok" },
      ]);
    },
  );

  it("closes nothing for a recovery that names an alert of another time or one with an ID", async () => {
    const close = (id: string, closes: string) =>
      append(slug, { id, ...older("recovery"), closes });
    append(slug, older("alert"));
    close("r-1", "2026-11-01T12:06:00.000Z");
    close("r-2", "2026-11-01T12:00:59.999Z");
    close("r-3", "gone");
    close("r-4", time);
    append(slug, { id: "b", ...older("alert") });
    close("r-5", "2026-11-01T12:01:00.003Z");
    await runs(0, 6);
    expect(notices()).toEqual([
      [`stock:${slug}:${time}`, "alerting"],
      [`stock:${slug}:${time}`, "ok"],
      [`stock:${slug}:b`, "alerting"],
    ]);
  });
});

it("AC8 redacts connection failures and invalid addresses", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  // Says only whether it was found, so a failure can't print the address.
  const leaks = () =>
    [
      ...printed,
      ...readdirSync(directory).map((name) => name + readFileSync(join(directory, name), "utf8")),
    ].some((text) => text.includes(secret) || text.includes("receiver.example"));
  const failsWith = (code: unknown) => () => {
    throw new TypeError(`fetch ${url} failed`, {
      cause: Object.assign(new Error(`connect ${url}`), { code }),
    });
  };
  let minute = 0;
  for (const [failing, reason] of [
    [failsWith("ECONNREFUSED"), "ECONNREFUSED"],
    [failsWith("ENOTFOUND"), "ENOTFOUND"],
    // A code is only text, and nothing says that it can't quote the address.
    [failsWith(url), "request failed"],
    [failsWith(`E_${secret}`), "request failed"],
    [failsWith(7), "request failed"],
    [
      () => {
        throw new Error(`can't reach ${url}`);
      },
      "request failed",
    ],
    [
      () => {
        throw url;
      },
      "request failed",
    ],
    [() => new Response(null, { status: 302, headers: { location: url } }), "HTTP 302"],
  ] as [() => Response, string][]) {
    answer = failing;
    const before = requests.length;
    expect(await run((minute += 6) * 60)).toBe(true);
    expect(requests).toHaveLength(before + 1);
    expect(leaks()).toBe(false);
    expect(printed.at(-1)?.includes(`not delivered, ${reason}. Failed tries: `)).toBe(true);
  }
  const asked = requests.length;
  for (const address of [
    url.replace("https", "http"),
    url.replace("//", `//${secret}@`),
    url.replace("https://", ""),
    `ftp://receiver.example/${secret}`,
    `https://[receiver.example/${secret}`,
    secret,
  ]) {
    expect(await run((minute += 6) * 60, address)).toBe(false);
    expect(requests).toHaveLength(asked);
    expect(leaks()).toBe(false);
  }
  answer = () => new Response("Ok.");
  await run((minute += 6) * 60);
  expect(received).toHaveLength(1);
  expect(leaks()).toBe(false);
});

it("bounds concurrent webhook deliveries across many shops without dropping any", async () => {
  const total = 24;
  for (let i = 0; i < total; i++) {
    record(`shop-${String(i).padStart(2, "0")}`, "alert", "2026-11-01T12:01:00Z");
  }
  writeFileSync(join(directory, "broken.jsonl"), "{");
  let inFlight = 0;
  let maxInFlight = 0;
  const delivered: string[] = [];
  const ok = await sendStockAlerts({
    directory,
    url,
    now: new Date(start),
    send: async (_address, init) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      const body = JSON.parse(init!.body as string) as { alert_uid: string };
      delivered.push(body.alert_uid);
      return new Response("Ok.");
    },
  });
  expect(ok).toBe(false);
  expect(maxInFlight).toBeGreaterThan(1);
  expect(maxInFlight).toBeLessThanOrEqual(8);
  expect(delivered).toHaveLength(total);
});

it("says once that alerts stay here without a receiver, and sends them once it has one", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  expect(await run(0, "")).toBe(true);
  expect(await run(60, "")).toBe(true);
  expect(printed).toEqual(["LCB_ALERT_URL is not set. Stock alerts are staying on this server."]);
  expect(requests).toEqual([]);
  await run(120);
  expect(received).toHaveLength(1);
});

it.each([
  [url.replace("https", "http"), "is not an https address"],
  [secret, "is not an https address"],
  // fetch refuses these two before it connects, so trying again would never help.
  [url.replace("//", `//${secret}@`), "has a username or password"],
  [url.replace("//", `//:${secret}@`), "has a username or password"],
])("refuses an address that can't work, and never prints it", async (address, problem) => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
  expect(await run(0, address)).toBe(false);
  expect(requests).toEqual([]);
  expect(printed).toEqual([`LCB_ALERT_URL ${problem}. Stock alerts are waiting on this server.`]);
  expect(printed.join()).not.toContain(secret);
  for (const name of readdirSync(directory))
    expect(readFileSync(join(directory, name), "utf8")).not.toContain(secret);
});
