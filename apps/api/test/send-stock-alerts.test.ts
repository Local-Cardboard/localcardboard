import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { format, inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendStockAlerts } from "@/tools/send-stock-alerts";

const secret = "0123secret";
const url = `https://receiver.example/integrations/${secret}/`;
const start = Date.parse("2026-11-01T12:01:30Z");

// Everything this process prints: each argument of a console call whole, as an address could be in
// any of them or in a part of an error, and the bytes that reach each stream, however they are cut.
function watchOutput() {
  const printed: string[] = [];
  const outputs = { console: [] as Buffer[], stdout: [] as Buffer[], stderr: [] as Buffer[] };
  const bytes = (part: ArrayBuffer | ArrayBufferView) =>
    Buffer.from(
      ArrayBuffer.isView(part)
        ? new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
        : new Uint8Array(part),
    );
  const whole = { depth: Infinity, maxArrayLength: Infinity, maxStringLength: Infinity };
  for (const method of ["log", "info", "warn", "error", "debug", "trace"] as const)
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      printed.push(format(...parts));
      const texts = [format(...parts), ...parts.map((part) => inspect(part, whole))];
      outputs.console.push(Buffer.from(texts.join("\n") + "\n"));
      for (const part of parts)
        if (part instanceof ArrayBuffer || ArrayBuffer.isView(part))
          outputs.console.push(bytes(part));
    });
  for (const name of ["stdout", "stderr"] as const)
    vi.spyOn(process[name], "write").mockImplementation(((
      part: string | Uint8Array,
      ...rest: unknown[]
    ) => {
      printed.push(typeof part === "string" ? part : "bytes");
      const encoding = rest.find((one) => typeof one === "string") as BufferEncoding | undefined;
      outputs[name].push(typeof part === "string" ? Buffer.from(part, encoding) : bytes(part));
      const done = rest.find((one) => typeof one === "function");
      if (done) setImmediate(done as () => void);
      return true;
    }) as never);
  return { printed, outputs };
}

// Where an address turned up in what was printed or in the files. Names no address itself.
function leaks() {
  const places = Object.entries(outputs).map(
    ([name, parts]) => [name, Buffer.concat(parts)] as const,
  );
  const files = readdirSync(directory).map(
    (name) =>
      ["a file", Buffer.concat([Buffer.from(name), readFileSync(join(directory, name))])] as const,
  );
  return [...places, ...files]
    .filter(([, content]) => [secret, "receiver.example"].some((text) => content.includes(text)))
    .map(([place]) => place);
}

let directory: string;
let printed: string[];
let outputs: ReturnType<typeof watchOutput>["outputs"];
let received: { alert_uid: string; state: string; title: string; message: string }[];
let answer: () => Response;
let requests: RequestInit[];
let recorded: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stock-alerts-"));
  received = [];
  requests = [];
  recorded = 0;
  answer = () => new Response("Ok.");
  ({ printed, outputs } = watchOutput());
});
afterEach(() => {
  vi.restoreAllMocks();
  const found = leaks();
  rmSync(directory, { recursive: true, force: true });
  expect(found).toEqual([]);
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
  expect(leaks()).toEqual([]);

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

  it("does not resend an alert when its saved receipt contains invalid UTF-8", async () => {
    record(slug, "alert", "2026-11-01T12:01:00Z");
    await runs(0, 0);
    const saved = readFileSync(progress());
    const damaged = Buffer.from(saved);
    damaged[damaged.indexOf("id-1")] = 0xff;
    writeFileSync(progress(), damaged);

    expect(await run(60)).toBe(false);
    expect(readFileSync(progress())).toEqual(damaged);
    writeFileSync(progress(), saved);
    await runs(2, 2);
    expect(notices()).toEqual([[uid, "alerting"]]);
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
    // At minutes 4 and 5. Minute 6 is too soon after that.
    expect(tried).toEqual([uidOf("b"), uidOf("b")]);
    answer = () => new Response("Ok.");
    await runs(9, 12);
    expect(notices()).toEqual(all);
  });

  // A run each minute: the receiver refuses one notice for a while and takes it on a later try.
  it.each([0, 1, 2, 3, 4, 5])(
    "tries the refused notice after %i others at its times, and no other",
    async (sent) => {
      threeDays();
      await runs(0, sent - 1);
      answer = () => new Response(null, { status: 500 });
      const tries: number[] = [];
      for (let minute = 0; minute <= 20; minute++) {
        const before = requests.length;
        expect(await run((sent + minute) * 60)).toBe(true);
        for (const { body } of requests.slice(before)) {
          const { alert_uid, state } = JSON.parse(body as string);
          expect([alert_uid, state]).toEqual(all[sent]);
          tries.push(minute);
        }
      }
      // After 1, 2 and 4 minutes, then every 5.
      expect(tries).toEqual([0, 1, 3, 7, 12, 17]);
      expect(notices()).toEqual(all.slice(0, sent));
      answer = () => new Response("Ok.");
      await runs(sent + 22, sent + 30);
      expect(notices()).toEqual(all);
    },
  );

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

// The oldest version gave its records no ID. Each goes by its time, or by the first millisecond after
// it that no earlier record has. A `legacyBasis` keeps those, for when someone deletes a record.
describe("records without an ID", () => {
  const slug = "test-downtown";
  const file = () => join(directory, slug + ".jsonl");
  const progressFile = () => join(directory, slug + ".sent.json");
  const T = "2026-11-01T12:01:00.000Z";
  const plus = (ms: number, from = T) => new Date(Date.parse(from) + ms).toISOString();
  const alert = (checkedAt = T, more: object = {}) => ({
    ...line(slug, "alert", checkedAt),
    ...more,
  });
  const recovery = (checkedAt = T, more: object = {}) => ({
    ...line(slug, "recovery", checkedAt),
    ...more,
  });
  // An incident of the oldest version that began and ended at one time.
  const pairs = (count: number) =>
    Array.from({ length: count }, () => [alert(), recovery()]).flat();
  type Row = ReturnType<typeof line> & { id?: string; closes?: string };
  // Without the fields that aren't there.
  const asSaved = <T>(value: T) => JSON.parse(JSON.stringify(value)) as T;
  // Worked out apart from the sender: each row's slot is given as milliseconds after T.
  const basis = (rows: Row[], slots = rows.map((_, n) => n), opening?: number) =>
    asSaved({
      version: 1,
      rows: rows.map(({ event, source, checkedAt, due, issue, id, closes }, n) => ({
        ...{ event, source, checkedAt, due, issue, id, closes },
        slot: Date.parse(T) + slots[n]!,
        name: id ?? plus(slots[n]!),
      })),
      opening,
    });
  const write = (...rows: (object | string)[]) =>
    writeFileSync(
      file(),
      rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row)) + "\n").join(""),
    );
  const save = (progress: object) =>
    writeFileSync(
      progressFile(),
      JSON.stringify({ sentThrough: null, triedAt: null, failures: 0, ...progress }),
    );
  const saved = () => JSON.parse(readFileSync(progressFile(), "utf8"));
  const progressBytes = () =>
    existsSync(progressFile()) ? readFileSync(progressFile(), "utf8") : undefined;
  // As the shop owner would see it: + for an alert and - for its ok, by the ID in the alert_uid.
  const heard = () =>
    received.map(({ alert_uid, state }) => {
      const id = alert_uid.slice("stock:".length).replace(slug + ":", "");
      return (state === "ok" ? "-" : "+") + id;
    });
  let minute = 0;
  beforeEach(() => {
    minute = 0;
  });
  // Runs the sender from the files alone until two runs in a row had nothing to send, and returns
  // what each said. Six minutes apart, so none waits.
  const drain = async () => {
    const said: boolean[] = [];
    for (let idle = 0; idle < 2;) {
      if (said.length > 40) throw new Error("The sender never came to rest");
      const before = requests.length;
      const kept = progressBytes();
      said.push(await run((minute += 6) * 60));
      // A run that fails leaves all of it as it was, also the first one that does.
      if (!said.at(-1)) expect(progressBytes()).toBe(kept);
      idle = requests.length === before ? idle + 1 : 0;
      expect(requests.length - before).toBeLessThanOrEqual(1);
    }
    return said;
  };
  const drainsWell = async () => expect(new Set(await drain())).toEqual(new Set([true]));
  // It sent what it could, and then failed on each run without another request or save.
  const stops = async () => {
    const said = await drain();
    const good = said.findIndex((ok) => !ok);
    expect(good).toBeGreaterThanOrEqual(0);
    expect(said.slice(good)).not.toContain(true);
    expect(said.length - good).toBe(2);
    const before = existsSync(progressFile()) && readFileSync(progressFile(), "utf8");
    expect(await run((minute += 6) * 60)).toBe(false);
    expect(existsSync(progressFile()) && readFileSync(progressFile(), "utf8")).toBe(before);
  };

  it.each([
    ["nothing", "", []],
    ["blank lines", "  \n\n\t\n", []],
    ["blank lines between", `\n${JSON.stringify(alert())}\n\n \n`, ["+" + T]],
    ["no last line end", JSON.stringify(alert(T, { id: "a" })), ["+a"]],
  ])("reads empty and separator bytes: %s", async (_, text, expected) => {
    writeFileSync(file(), text);
    await drainsWell();
    expect(heard()).toEqual(expected);
    expect(readFileSync(file(), "utf8")).toBe(text);
    expect(existsSync(progressFile())).toBe(expected.length > 0);
  });

  // Records with an ID keep a time too: x has T + 1 here, so the alert of that time gets T + 2.
  it.each([0, 1, 2, 3, 4])(
    "counts mixed slot reservations, going on after %i records an older version sent",
    async (sent) => {
      write(alert(), recovery(T, { id: "x" }), alert(plus(1)), recovery());
      const ids = [T, "x", plus(2), plus(3)];
      save({ sentThrough: sent ? plus(sent - 1) : null });
      await drainsWell();
      expect(heard()).toEqual(["+" + T, "-" + T, "+" + plus(2), "-" + plus(2)].slice(sent));
      if (sent === 4) return;
      expect(saved()).toMatchObject({ sent: ids, sentThrough: plus(3) });
      expect(received.at(-1)!.message).toBe(`Open from ${plus(1)} to ${T}.`);
      expect(saved().legacyBasis.rows.map(({ name }: { name: string }) => name)).toEqual(ids);
    },
  );

  it.each([
    ...[1, -1, 2, 999, 1000, 86_400_000].map((ms) => plus(ms)),
    // The same moment, and still another ID.
    ...["2026-11-01T12:01:00Z", "2026-11-01T06:01:00.000-06:00"],
    ...["gone", "b", "done", "later"],
  ])("takes an exact target or orphan for a recovery of %s", async (closes) => {
    const other = { id: "b", source: "stock:test-midtown" };
    const rows = [
      ...[alert(T, { id: "done" }), recovery(T, { id: "r-1", closes: "done" })],
      ...[alert(plus(60_000)), alert(T, other), recovery(T, { id: "r-2", closes })],
      alert(T, { id: "later" }),
    ];
    // Its own time is a minute on, so that no target above is its name.
    const own = plus(60_000);
    write(...rows);
    await drainsWell();
    const before = ["+done", "-done", "+" + own, "+test-midtown:b", "+later"];
    expect(heard()).toEqual(before);
    expect(saved().sent).not.toContain("r-2");
    write(...rows, recovery(T, { id: "r-3", closes: own }));
    await drainsWell();
    expect(heard()).toEqual([...before, "-" + own]);
  });

  it.each([0, 1])(
    "takes an exact target or orphan next to an alert without an ID, with %i of it sent",
    async (sent) => {
      for (const ms of [1, -1, 2, 999, 1000]) {
        received = [];
        save({ sent: [T].slice(0, sent) });
        write(alert(), recovery(T, { id: "r-1", closes: plus(ms) }));
        await drainsWell();
        expect(heard()).toEqual(["+" + T].slice(sent));
        write(
          alert(),
          recovery(T, { id: "r-1", closes: plus(ms) }),
          recovery(T, { id: "r-2", closes: T }),
        );
        await drainsWell();
        expect(heard()).toEqual(["+" + T, "-" + T].slice(sent));
      }
    },
  );

  // The progress knows a record by its ID alone.
  it("sends one of conflicting progress identities, whatever else has the ID", async () => {
    const x = { id: "x" };
    write(
      ...[
        alert(T, x),
        recovery(T, { ...x, closes: "x" }),
        alert(T, { ...x, source: "stock:other" }),
      ],
      recovery(T, { id: "r-1", closes: "x" }),
      ...[alert(T, x), alert(T, { id: "y" }), recovery(T, { id: "r-2", closes: "x" })],
    );
    await drainsWell();
    expect(heard()).toEqual(["+x", "-x", "+y"]);
    expect(saved().sent).toEqual(["x", "r-1", "y"]);
  });

  // Five records at five times, all that an older version can have sent of them, and all that can
  // be left of them. Each keeps its own ID, whatever tells the sender so.
  it.each(["the sender's list", "an older version's time", "a later record", "the progress"])(
    "goes on through all legacy progress cuts, with %s",
    async (known) => {
      const at = [0, 5, 10, 15, 20].map((n) => plus(n * 60_000));
      const rows = at.map((time, n) => (n % 2 ? recovery(time) : alert(time)));
      const evidence = basis(
        rows,
        [0, 5, 10, 15, 20].map((n) => n * 60_000),
      );
      const later = { ...alert(plus(9e6)), id: "n", legacyBasis: undefined as object | undefined };
      if (known === "a later record") later.legacyBasis = evidence;
      let refused = 0;
      for (let sent = 0; sent <= 5; sent++) {
        for (let left = 0; left < 32; left++) {
          received = [];
          const sentThrough = sent ? at[sent - 1] : null;
          save({
            sentThrough,
            sent:
              known.endsWith("time") || known === "a later record" ? undefined : at.slice(0, sent),
            legacyBasis: known === "the progress" ? evidence : undefined,
          });
          write(...rows.filter((_, n) => left & (1 << n)), later);
          // The list alone can't tell a record that is left from a sent one that is gone.
          const ofSent = left & ((1 << sent) - 1);
          if (known === "the sender's list" && ofSent && ofSent !== (1 << sent) - 1) {
            const before = readFileSync(progressFile(), "utf8");
            await stops();
            expect(heard(), `${sent} sent, ${left.toString(2)} left`).toEqual([]);
            expect(readFileSync(progressFile(), "utf8")).toBe(before);
            refused++;
            continue;
          }
          await drainsWell();
          let opened: string | undefined;
          const expected = at.flatMap((id, n) => {
            if (!(left & (1 << n))) return [];
            if (n % 2 === 0) opened = id;
            return opened && n >= sent ? [(n % 2 ? "-" : "+") + opened] : [];
          });
          expect(heard(), `${sent} sent, ${left.toString(2)} left`).toEqual([...expected, "+n"]);
        }
      }
      // Of the 192 ways, those with some of the sent ones left and some gone.
      expect(refused).toBe(known === "the sender's list" ? 98 : 0);
    },
    60_000,
  );

  // Pairs of one time, then an alert that is still open. With the pairs gone, the alert keeps the ID
  // it had, whichever tool of this version saw the file before that.
  const bound = [1, 2, 5, 499, 500, 501].flatMap((count) =>
    [...new Set([0, 1, 2, 2 * count, 2 * count + 1])].flatMap((sent) =>
      (["progress", "history"] as const).map((keeper) => ({ count, sent, keeper })),
    ),
  );
  it.each(bound)(
    "keeps an ID through bound pair cuts: $count pairs, $sent sent, known from the $keeper",
    async ({ count, sent, keeper }) => {
      const rows = [...pairs(count), alert()];
      const open = plus(2 * count);
      const ids = rows.map((_, n) => plus(n));
      const inHistory = keeper === "history";
      save({
        sent: ids.slice(0, sent),
        legacyBasis: inHistory ? undefined : basis(rows),
      });
      write(
        alert(),
        alert(T, { id: "b" }),
        recovery(plus(300_000), {
          ...{ id: "r", closes: open },
          legacyBasis: inHistory ? basis(rows, undefined, 2 * count) : undefined,
        }),
        recovery(plus(300_000), { id: "rb", closes: "b" }),
      );
      await drainsWell();
      expect(heard()).toEqual(["+" + open, "+b", "-" + open, "-b"].slice(sent > 2 * count ? 1 : 0));
      // Nothing that was sent is forgotten.
      expect(saved().sent.slice(0, sent)).toEqual(ids.slice(0, sent));
      expect(saved().legacyBasis.rows).toHaveLength(rows.length);
    },
    30_000,
  );

  it("tells a bare versus bound target of the same bytes apart", async () => {
    const rows = [...pairs(1), alert()];
    const closing = { id: "r", closes: plus(2) };
    write(alert(), recovery(T, closing));
    await drainsWell();
    expect(heard()).toEqual(["+" + T]);
    rmSync(progressFile());
    received = [];
    write(alert(), recovery(T, { ...closing, legacyBasis: basis(rows, undefined, 2) }));
    await drainsWell();
    expect(heard()).toEqual(["+" + plus(2), "-" + plus(2)]);
    // The alert it is bound to is gone, and it takes no other.
    received = [];
    rmSync(progressFile());
    write(
      alert(T, { id: "b" }),
      recovery(T, { ...closing, legacyBasis: basis(rows, undefined, 2) }),
    );
    await drainsWell();
    expect(heard()).toEqual(["+b"]);
  });

  const max = 8_640_000_000_000_000;
  const last = new Date(max).toISOString();
  it.each<[string, object | string]>([
    ["cut JSON", '{"event":"alert","sou'],
    ["another shape", { hello: 1 }],
    ["no object", "null"],
    ["a bad date", alert("2026-13-01")],
    ["a bad due day", alert(T, { due: "2026-02-30" })],
    ...["", null, 7, false, [], {}].map((id) => [`the ID ${JSON.stringify(id)}`, alert(T, { id })]),
    ...["", null, 7, false, [], {}].map((closes) => [
      `the target ${JSON.stringify(closes)}`,
      recovery(T, { id: "x", closes }),
    ]),
    ["an alert that closes one", alert(T, { id: "x", closes: "a" })],
  ] as [string, object | string][])("stops at a damaged record boundary: %s", async (_, broken) => {
    const [a, b] = [alert(T, { id: "a" }), alert(T, { id: "b" })];
    for (const place of [0, 1, 2]) {
      received = [];
      rmSync(progressFile(), { force: true });
      const rows: (object | string)[] = [a, b];
      rows.splice(place, 0, broken);
      write(...rows);
      await stops();
      expect(heard()).toEqual(["+a", "+b"].slice(0, place));
      expect(printed.at(-1)).toContain(
        `line ${place + 1} of the stock alerts is not a valid record`,
      );
      expect(printed.at(-1)).not.toContain("sou");
      // Someone repairs it.
      write(a, b);
      await drainsWell();
      expect(heard()).toEqual(["+a", "+b"]);
    }
  });

  it("stops at a damaged record boundary: a time that leaves no ID", async () => {
    write(alert(last), recovery(last), alert(T, { id: "x" }));
    await stops();
    expect(heard()).toEqual(["+" + last]);
    expect(printed.at(-1)).toContain("line 2 of the stock alerts has a time that leaves no ID");
    // One of its own needs none, wherever it stands.
    rmSync(progressFile());
    received = [];
    const before = new Date(max - 1).toISOString();
    write(
      alert(before),
      recovery(before),
      recovery(before, { id: "x" }),
      alert(before, { id: "y" }),
    );
    await drainsWell();
    expect(heard()).toEqual(["+" + before, "-" + before, "-" + before, "+y"]);
    expect(saved()).toMatchObject({ sent: [before, last, "x", "y"], sentThrough: null });
    write(alert(before), recovery(before), alert(before), alert(before, { id: "y" }));
    await stops();
  });

  it("finds an older version's place before a damaged record boundary, or sends nothing", async () => {
    const at = [0, 1, 2, 3].map((n) => plus(n * 60_000));
    const rows = at.map((time, n) => (n % 2 ? recovery(time) : alert(time)));
    write(...rows.slice(0, 3), "{", rows[3]!);
    save({ sentThrough: at[1] });
    await stops();
    expect(heard()).toEqual(["+" + at[2]]);
    received = [];
    save({ sentThrough: at[3] });
    await stops();
    expect(heard()).toEqual([]);
    // That version may have sent the one with an ID too.
    write(...rows.slice(0, 2), alert(at[2], { id: "x" }), "{");
    await stops();
    expect(heard()).toEqual([]);
    write(...rows, alert(T, { id: "x" }));
    await drainsWell();
    expect(heard()).toEqual(["+x"]);
  });

  const rows = [...pairs(1), alert()];
  type Basis = Omit<ReturnType<typeof basis>, "rows"> & { rows: Record<string, unknown>[] };
  const spoil = (change: (given: Basis) => unknown) => {
    const given: Basis = structuredClone(basis(rows));
    return change(given) ?? given;
  };
  const inRow = (n: number, field: string, value: unknown) =>
    [
      `${field} ${JSON.stringify(value) ?? "missing"} in row ${n}`,
      spoil((given) => void (given.rows[n]![field] = value)),
    ] as const;
  const badBases = [
    ...[null, false, 1, "x", [], {}].map((value) => [JSON.stringify(value), value] as const),
    ...[0, 2, "1", undefined].map(
      (version) => [`version ${version}`, spoil((given) => ({ ...given, version }))] as const,
    ),
    ...[null, [], {}, "x", [null], [[]]].map(
      (value) =>
        [`rows ${JSON.stringify(value)}`, spoil((given) => ({ ...given, rows: value }))] as const,
    ),
    ["another field", spoil((given) => ({ ...given, url: "x" }))] as const,
    ["the last row gone", spoil((given) => void (given.rows[2]!.id = "x"))] as const,
    ["a record with an ID last", basis([...rows, recovery(T, { id: "x" })])] as const,
    ["a row twice", spoil((given) => void given.rows.push(given.rows[2]!))] as const,
    ["another order", spoil((given) => void given.rows.reverse())] as const,
    // Each slot is right by itself.
    [
      "the name of a record as another's ID",
      basis([alert(T, { id: plus(1) }), alert()], [0, 1]),
    ] as const,
    [
      "the name of a record as a later one's ID",
      basis([alert(), alert(T, { id: T }), alert()], [0, 1, 2]),
    ] as const,
    ...["event", "source", "checkedAt", "due", "issue", "slot", "name"].map((field) =>
      inRow(1, field, undefined),
    ),
    ...[null, "", 1, false, [], {}].map((value) => inRow(1, "id", value)),
    ...[null, "", 1, false, [], {}].map((value) => inRow(1, "closes", value)),
    ...[null, "1", 0, 0.5].map((value) => inRow(1, "slot", value)),
    ...[null, "", "x", T].map((value) => inRow(1, "name", value)),
    ...[null, "x", T.replace(".000", ""), Date.parse(T), plus(5)].map((value) =>
      inRow(1, "checkedAt", value),
    ),
    ...[inRow(1, "event", "other"), inRow(1, "due", "2026-02-30"), inRow(1, "issue", 1)],
    ...[inRow(1, "raw", "x"), inRow(0, "closes", "x"), inRow(1, "source", null)],
  ];
  it.each(badBases)("refuses a bad basis at capture and replay: %s", async (_, legacyBasis) => {
    // In the progress it holds back the whole shop.
    write(alert(), alert(T, { id: "b" }));
    save({ sent: [], legacyBasis });
    await stops();
    expect(heard()).toEqual([]);
    // In the history only what comes after it.
    rmSync(progressFile());
    write(alert(T, { id: "a" }), alert(T, { id: "b", legacyBasis }), alert(T, { id: "c" }));
    await stops();
    expect(heard()).toEqual(["+a"]);
    expect(saved()).not.toHaveProperty("legacyBasis");
  });

  it.each<[string, object]>([
    ["no place", { closes: plus(2) }],
    ["a place out of range", { closes: plus(2), opening: 3 }],
    ["a place below zero", { closes: plus(2), opening: -1 }],
    ["another alert's place", { closes: plus(2), opening: 0 }],
    ["another name", { closes: plus(4), opening: 2 }],
    ["a recovery's place", { closes: plus(1), opening: 1 }],
    ["no target", { opening: 2 }],
    ["another shop's alert", { closes: plus(2), opening: 2, source: "stock:other" }],
    ["an alert", { event: "alert", issue: "missed", opening: 2 }],
  ])("refuses a bad basis at capture and replay: bound with %s", async (_, given) => {
    const { opening, ...more } = given as { opening?: number };
    write(
      alert(T, { id: "a" }),
      recovery(T, { id: "r", ...more, legacyBasis: basis(rows, undefined, opening) }),
    );
    await stops();
    expect(heard()).toEqual(["+a"]);
  });

  // One of three records of one time is left, and this version never saw the others.
  it.each([
    [0, true, ["+" + T, "-" + T]],
    // Nothing tells this from an alert that always was the only one.
    [1, true, ["-" + T]],
    // Something else was sent as well, and may have been this one.
    [2, false, []],
    [3, false, []],
  ])("sends no guess after an ambiguous unbound cut with %i sent", async (sent, good, expected) => {
    write(alert(), recovery(plus(300_000), { id: "r", closes: T }), alert(T, { id: "n" }));
    const list = [T, plus(1), plus(2)].slice(0, sent);
    save({ sent: list });
    if (good) await drainsWell();
    else await stops();
    expect(heard()).toEqual(good ? [...expected, "+n"] : []);
    expect(saved().sent.slice(0, sent)).toEqual(list);
    if (good) return;
    expect(printed.at(-1)).toContain("line 1 of the stock alerts can't be told from other records");
    // The whole file, put back.
    write(...pairs(1), alert(), alert(T, { id: "n" }));
    await drainsWell();
    expect(heard()).toEqual(sent === 2 ? ["+" + plus(2), "+n"] : ["+n"]);
  });

  it("sends the certain part before an ambiguous unbound cut, and all of an unrelated one", async () => {
    write(alert(T, { id: "a" }), alert(plus(60_000)), alert(T, { id: "n" }));
    save({ sent: [plus(60_000), plus(60_001)] });
    await stops();
    expect(heard()).toEqual(["+a"]);
    // Records of other times are gone too, and only a basis says that they never took this one's.
    received = [];
    const sent = [plus(-600_000), plus(-300_000), T];
    const cut = [alert(), recovery(plus(300_000))];
    save({ sent });
    write(...cut);
    await stops();
    expect(heard()).toEqual([]);
    const all = [alert(sent[0]), recovery(sent[1]), ...cut];
    save({ sent, legacyBasis: basis(all, [-600_000, -300_000, 0, 300_000]) });
    await drainsWell();
    expect(heard()).toEqual(["-" + T]);
    received = [];
    save({ sent: [T, plus(1), plus(2)] });
    write(alert(T, { id: "n" }));
    await drainsWell();
    expect(heard()).toEqual(["+n"]);
  });

  // What an older version had in a shop's file, the milliseconds after T of what it sent, how many
  // records at the start someone deleted, and what goes out once those are back.
  const incident = [alert(plus(-600_000)), recovery(plus(-300_000)), alert()];
  const orphans = (count: number) => Array.from({ length: count }, (_, n) => recovery(plus(n + 1)));
  const again = [alert(), recovery(plus(300_000)), alert()];
  const cutBefore: [string, Row[], number[], number, string[]][] = [
    ["records 5 minutes apart", incident, [-600_000, -300_000, 0], 2, []],
    [
      "records 5 minutes apart, with a recovery waiting",
      [...incident, recovery(plus(300_000))],
      [-600_000, -300_000, 0],
      2,
      ["-" + T],
    ],
    [
      "the one that was sent and its recovery",
      [...incident, recovery(plus(300_000)), alert()],
      [-600_000, -300_000, 0],
      4,
      ["-" + T, "+" + plus(1)],
    ],
    ...[1, 2, 3, 300_000].map((ms): (typeof cutBefore)[number] => [
      `a pair that ended ${ms} ms after its start`,
      [alert(), recovery(plus(ms)), alert()],
      [0, ms],
      2,
      ["+" + plus(ms === 1 ? 2 : 1)],
    ]),
    [
      "a pair before a sent alert",
      [...again, recovery(plus(1))],
      [0, 300_000, 1],
      2,
      ["-" + plus(1)],
    ],
    [
      "a pair of another day",
      [...again.slice(0, 2), alert(T, { due: "2026-11-02" }), recovery(plus(1))],
      [0, 300_000, 1],
      2,
      ["-" + plus(1)],
    ],
    ["3 recoveries of nothing", [...orphans(3), ...again], [0, 300_000, 4], 5, []],
    ["499 recoveries of nothing", [...orphans(499), ...again], [0, 300_000, 500], 501, []],
    ["records 1 ms apart", [alert(), recovery(plus(1)), alert(plus(2))], [0, 1, 2], 2, []],
    ["records some ms apart", [alert(), recovery(plus(1)), alert(plus(5))], [0, 1, 5], 2, []],
  ];
  it.each(cutBefore)(
    "stops at an old record that was sent when another sent one is gone: %s",
    async (_, whole, at, gone, late) => {
      const sent = at.map((ms) => plus(ms));
      write(...whole.slice(gone));
      const left = readFileSync(file(), "utf8");
      save({ sent });
      const progress = readFileSync(progressFile(), "utf8");
      await stops();
      expect(heard()).toEqual([]);
      expect(printed.at(-1)).toContain(
        "line 1 of the stock alerts can't be told from other records",
      );
      expect(readFileSync(progressFile(), "utf8")).toBe(progress);
      expect(readFileSync(file(), "utf8")).toBe(left);
      received = [];
      write(...whole);
      await drainsWell();
      expect(heard()).toEqual(late);
    },
    30_000,
  );

  it("holds back no other shop for a sent record that is gone", async () => {
    save({ sent: [T, plus(300_000)] });
    write(alert());
    append("test-midtown", { ...line("test-midtown", "alert", T), id: "m" });
    expect(await run(360)).toBe(false);
    expect(await run(720)).toBe(false);
    expect(received).toMatchObject([{ alert_uid: "stock:test-midtown:m", state: "alerting" }]);
  });

  it.each<[string, number[]]>([
    ["just after it", [0, 3]],
    ["just before it", [0, -3]],
    ["long before it", [-86_400_000_000, 0]],
    ["listed first", [3, 0]],
    ["listed twice", [0, 3, 3]],
    ["the last there is", [0, 8_640_000_000_000_000 - Date.parse(T)]],
  ])("stops wherever the ID of a record that is gone lies: %s", async (_, at) => {
    write(
      alert(plus(-60_000), { id: "a" }),
      alert(),
      recovery(plus(300_000)),
      alert(T, { id: "n" }),
    );
    const sent = at.map((ms) => plus(ms));
    save({ sent });
    await stops();
    // Only what comes before it is certain, and nothing of the rest is saved.
    expect(heard()).toEqual(["+a"]);
    expect(saved().sent).toEqual([...sent, "a"]);
    expect(saved()).not.toHaveProperty("legacyBasis");
  });

  it("stops at the first old record when a later one was sent and another sent one is gone", async () => {
    write(
      alert(T, { id: "a" }),
      alert(plus(-60_000)),
      alert(plus(60_000)),
      recovery(plus(120_000)),
    );
    save({ sent: [plus(60_000), plus(60_003)] });
    await stops();
    expect(heard()).toEqual(["+a"]);
    expect(printed.at(-1)).toContain("line 2 of the stock alerts can't be told from other records");
  });

  it.each<[string, object, Row[], string[]]>([
    ["only the one that is left was sent", { sent: [T] }, [], ["-" + T]],
    ["only the one that is gone was sent", { sent: [plus(3)] }, [], ["+" + T, "-" + T]],
    ["the other is no ID of an older version", { sent: [T, "x"] }, [], ["-" + T]],
    ["the other is another spelling", { sent: [T, "2026-11-01T12:01:00Z"] }, [], ["-" + T]],
    ["the other is no date", { sent: [T, "2026-02-30T12:01:00.000Z"] }, [], ["-" + T]],
    ["only a time was saved", { sentThrough: plus(3) }, [], ["-" + T]],
    [
      "the other is there by its own ID",
      { sent: [T, plus(3)] },
      [alert(T, { id: plus(3) })],
      ["-" + T],
    ],
    [
      "one with an ID was sent",
      { sent: ["x", plus(3)] },
      [alert(T, { id: "x" })],
      ["+" + T, "-" + T],
    ],
    [
      "a recovery names one that is gone",
      { sent: [T] },
      [recovery(T, { id: "r", closes: plus(3) })],
      ["-" + T],
    ],
  ])("goes on with an old record when %s", async (_, progress, more, expected) => {
    save(progress);
    write(alert(), recovery(plus(300_000)), ...more);
    await drainsWell();
    expect(heard()).toEqual(expected);
  });

  it("goes on when a sent record is gone and all have an ID, or a basis tells them apart", async () => {
    const sent = [T, plus(3)];
    save({ sent });
    write(alert(T, { id: "x" }));
    await drainsWell();
    expect(heard()).toEqual(["+x"]);
    received = [];
    save({ sent, legacyBasis: basis([alert(), recovery(plus(3)), alert()], [0, 3, 1]) });
    write(alert(), recovery(plus(300_000), { id: "r", closes: plus(1) }));
    await drainsWell();
    expect(heard()).toEqual(["+" + plus(1), "-" + plus(1)]);
  });

  // What is left of a, a closed pair and an open alert isn't what the basis says, in one part of a
  // record at a time. What comes before that is certain.
  it.each<[string, Row[], string[]]>([
    ["another day", [alert(T, { due: "2026-11-02" })], []],
    ["another problem", [alert(T, { issue: "failed-save" })], []],
    ["another time", [alert(plus(1))], []],
    ["another shop", [alert(T, { source: "stock:other" })], []],
    ["a target", [recovery(T, { closes: "a" })], []],
    ["either alert", [alert()], []],
    ["another order", [recovery(), alert(), recovery()], ["-a", "+" + plus(3)]],
    ["one more", [...pairs(1), recovery()], ["+" + plus(1), "-" + plus(1)]],
    ["a new record between", [alert(T, { id: "n" }), ...pairs(1)], ["+n"]],
  ])("sends nothing that a basis contradicts: %s", async (_, left, certain) => {
    const a = alert(T, { id: "a" });
    save({ sent: [], legacyBasis: basis([a, ...pairs(1), alert()]) });
    write(a, ...left);
    await stops();
    expect(heard()).toEqual(["+a", ...certain]);
    // All of it, put back.
    write(a, ...pairs(1), alert());
    await drainsWell();
    expect(heard().filter((notice) => notice === "+" + plus(3))).toHaveLength(1);
    // The first of the pair is over if its recovery went out before, so nobody has to hear of it.
    const over = certain[0] === "-a";
    const all = ["a", ...(over ? [] : [plus(1)]), plus(2), plus(3)];
    expect(saved().sent).toEqual(expect.arrayContaining(all));
  });

  it("takes no end of a file for its open alert when it was closed", async () => {
    save({ sent: [], legacyBasis: basis(pairs(2)) });
    write(...pairs(1));
    await stops();
    expect(heard()).toEqual([]);
  });

  it("keeps the certain records before one that a basis contradicts", async () => {
    const at = [0, 5, 10].map((n) => plus(n * 60_000));
    const was = [alert(at[0]), recovery(at[1]), alert(at[2])];
    save({ sent: [at[0]], legacyBasis: basis(was, [0, 300_000, 600_000]) });
    write(was[0]!, was[1]!, { ...was[2]!, due: "2026-11-02" });
    await stops();
    expect(heard()).toEqual(["-" + at[0]]);
    // Two that disagree about a time leave nothing certain, but for records with an ID.
    received = [];
    const b = alert(T, { id: "b", legacyBasis: basis([alert(plus(1))], [1]) });
    write(alert(T, { id: "a" }), was[0]!, was[1]!, b);
    await stops();
    expect(heard()).toEqual(["+a"]);
    received = [];
    save({ sent: [], legacyBasis: basis(was, [0, 300_000, 600_000]) });
    write(was[0]!, was[1]!, b);
    await stops();
    expect(heard()).toEqual([]);
  });

  // Records with and without an ID, all of one time but each of another day. An older version sent
  // them up to its time, and a check of this version recorded z before any of them was deleted. The
  // basis ends before the last one, which has an ID.
  it.each([0, 1, 2, 3, 4, 5])(
    "goes on after %i records an older version sent, whichever of all kinds are left",
    async (sent) => {
      const days = [1, 2, 3, 4, 5].map((n) => `2026-11-0${n}`);
      const all = days.map((due, n) => alert(T, n % 2 ? { due } : { due, id: `x${n}` }));
      const ids = ["x0", plus(1), "x2", plus(3), "x4"];
      const z = alert(plus(60_000), { id: "z", legacyBasis: basis(all.slice(0, 4)) });
      for (let left = 0; left < 32; left++) {
        received = [];
        save({ sentThrough: sent ? plus(sent - 1) : null });
        write(...all.filter((_, n) => left & (1 << n)), z);
        await drainsWell();
        const rest = ids.filter((_, n) => n >= sent && left & (1 << n));
        expect(heard(), `${left.toString(2)} left`).toEqual([...rest.map((id) => "+" + id), "+z"]);
      }
    },
  );

  it.each([
    [1, true],
    [2, true],
    [3, false],
    [4, false],
  ])(
    "goes on after %i records an older version sent only where two bases agree",
    async (sent, good) => {
      const old = [alert(T, { id: "x" }), alert(), alert(T, { id: "y" }), alert(plus(60_000))];
      const at = [0, 1, 2, 60_000];
      const other = [...old.slice(0, 2), alert(T, { id: "w" }), old[3]!];
      save({ sentThrough: plus(at[sent - 1]!) });
      write(
        ...[old[0]!, old[2]!],
        alert(T, { id: "m", legacyBasis: basis(old, at) }),
        alert(T, { id: "n", legacyBasis: basis(other, at) }),
      );
      if (good) await drainsWell();
      else await stops();
      expect(heard()).toEqual(good ? ["+y", "+m", "+n"] : []);
      // What each record is called was never in doubt.
      if (good) return;
      save({ sent: ["x", "y"] });
      await drainsWell();
      expect(heard()).toEqual(["+m", "+n"]);
    },
  );

  // A recovery of a record that is gone, next to one that has its name for an ID.
  const taken: [string, Row][] = [
    ["for another problem", alert(plus(60_000), { id: T, issue: "failed-save" })],
    ["of another day", alert(T, { id: T, due: "2026-11-02" })],
    ["that says the same", alert(T, { id: T })],
  ];
  it.each(
    taken.flatMap(([name, other]) =>
      [[], [T]].flatMap((sent) => [false, true].map((more) => ({ name, other, sent, more }))),
    ),
  )(
    "closes no alert $name that took the ID of a deleted one, sent $sent, others left: $more",
    async ({ other, sent, more }) => {
      const old = [alert(), alert(plus(300_000), { due: "2026-11-03" })];
      const evidence = basis(old, [0, 300_000], 0);
      const bound = recovery(plus(600_000), { id: "r", closes: T, legacyBasis: evidence });
      const left = more ? [old[1]!] : [];
      const first = [...left.map(() => "+" + plus(300_000)), ...(sent.length ? [] : ["+" + T])];
      save({ sent });
      write(...left, other, bound);
      await drainsWell();
      expect(heard()).toEqual(first);
      expect(saved().sent).not.toContain("r");
      // One that names the ID alone closes it.
      write(...left, other, bound, recovery(plus(900_000), { id: "s", closes: T }));
      await drainsWell();
      expect(heard()).toEqual([...first, "-" + T]);
      expect(received.at(-1)!.message).toBe(`Open from ${other.checkedAt} to ${plus(900_000)}.`);
      if (other.issue === "failed-save") expect(received.at(-1)!.title).toContain("(failed-save)");
    },
  );

  it("closes an alert once beside another that has its name for an ID", async () => {
    const other = alert(plus(60_000), { id: T, issue: "failed-save" });
    const legacyBasis = basis([alert()], [0], 0);
    write(alert(), other, recovery(plus(120_000), { id: "r", closes: T, legacyBasis }));
    await drainsWell();
    expect(heard()).toEqual(["+" + T, "-" + T]);
    expect(received[1]!.message).toBe(`Open from ${T} to ${plus(120_000)}.`);
    expect(received[1]!.title).toContain("Missed");
  });

  // Two bases that say the same of the first records and not of a later one. One is in the history
  // and the other in either file.
  const differs: [string, (row: Row) => Row][] = [
    ["shop", (row) => ({ ...row, source: "stock:test-midtown" })],
    ["problem", (row) => ({ ...row, issue: "failed-save" })],
    ["day", (row) => ({ ...row, due: "2026-11-09" })],
    ["ID", (row) => ({ ...row, id: "w" })],
  ];
  const late = [
    ...[alert(), recovery(plus(60_000)), alert(plus(120_000), { due: "2026-11-02" })],
    ...[alert(plus(180_000), { due: "2026-11-03" }), alert(plus(240_000), { due: "2026-11-04" })],
  ];
  const lateAt = [0, 60_000, 120_000, 180_000, 240_000];
  it.each(
    differs.flatMap(([name, change]) =>
      (["progress", "history"] as const).map((keeper) => ({ name, change, keeper })),
    ),
  )(
    "sends the certain records before two bases differ in the $name, one in the $keeper",
    async ({ change, keeper }) => {
      const other = basis(
        late.map((row, n) => (n === 3 ? change(row) : row)),
        lateAt,
      );
      const x = alert(plus(300_000), { id: "x", legacyBasis: basis(late, lateAt) });
      const y = alert(plus(360_000), { id: "y" });
      const ys = keeper === "history" ? [{ ...y, legacyBasis: other }] : [y];
      const certain = ["+" + T, "-" + T, "+" + plus(120_000)];
      for (let left = 0; left < 8; left++)
        for (let sent = 0; sent <= 3; sent++) {
          received = [];
          const given = lateAt.slice(0, sent).map((ms) => plus(ms));
          save({ sent: given, legacyBasis: keeper === "progress" ? other : undefined });
          write(...late.filter((_, n) => n > 2 || left & (1 << n)), x, ...ys);
          await stops();
          const expected = certain.filter(
            (_, n) => n >= sent && left & (1 << n) && (n !== 1 || left & 1),
          );
          expect(heard(), `${sent} sent, ${left.toString(2)} left`).toEqual(expected);
          expect(printed.at(-1)).toContain(
            `line ${[0, 1, 2].filter((n) => left & (1 << n)).length + 1} of the stock alerts can't be`,
          );
        }
    },
    60_000,
  );

  it("stops where two bases differ, also when every record left is certain", async () => {
    const other = basis([...late.slice(0, 3), alert(plus(180_000))], lateAt);
    save({ sent: [], legacyBasis: other });
    write(late[0]!, alert(T, { id: "x", legacyBasis: basis(late, lateAt) }));
    await stops();
    expect(heard()).toEqual(["+" + T]);
    expect(printed.at(-1)).toContain("line 2 of the stock alerts can't be told from other records");
    expect(saved().legacyBasis).toEqual(other);
  });

  // The first copy is certain by one of them. By the other it is the last, which is still open.
  it.each(["progress", "history"])(
    "sends no copy that two bases call by different names, one in the %s",
    async (keeper) => {
      const [byTurns, other] = [
        [...pairs(1), alert()],
        [...pairs(1), alert(plus(60_000))],
      ].map((all, n) => basis(all, [0, 1, n ? 60_000 : 2]));
      for (const [one, two] of [
        [byTurns, other],
        [other, byTurns],
      ]) {
        received = [];
        save({ sent: [], legacyBasis: keeper === "progress" ? two : undefined });
        const y = alert(plus(120_000), { id: "y" });
        write(
          alert(),
          alert(plus(60_000), { id: "x", legacyBasis: one }),
          keeper === "progress" ? y : { ...y, legacyBasis: two },
        );
        await stops();
        expect(heard()).toEqual([]);
      }
    },
  );

  // P, x and B are certain, and an older version sent them up to its time.
  it.each([0, 1, 2, 3, 4])(
    "goes on after %i records an older version sent before two bases differ",
    async (sent) => {
      const all = [
        ...[alert(), alert(T, { id: "x" }), alert(T, { due: "2026-11-02" })],
        alert(plus(60_000), { due: "2026-11-03" }),
      ];
      const other = [...all.slice(0, 3), alert(plus(60_000), { due: "2026-11-04" })];
      const at = [0, 1, 2, 60_000];
      for (let left = 0; left < 8; left++) {
        received = [];
        save({ sentThrough: sent ? plus(at[sent - 1]!) : null });
        write(
          ...all.filter((_, n) => n > 2 || left & (1 << n)),
          alert(plus(120_000), { id: "y", legacyBasis: basis(all, at) }),
          alert(plus(180_000), { id: "z", legacyBasis: basis(other, at) }),
        );
        await stops();
        expect(heard(), `${left.toString(2)} left`).toEqual(
          ["+" + T, "+x", "+" + plus(2)].filter((_, n) => n >= sent && left & (1 << n)),
        );
      }
    },
  );

  it("gives no new record the time of a deleted one before two bases differ", async () => {
    const all = [alert(), alert(plus(60_000))];
    const other = [alert(), alert(plus(60_000), { due: "2026-11-02" })];
    save({ sent: [], legacyBasis: basis(other, [0, 60_000]) });
    write(
      ...[alert(T, { id: "n" }), all[1]!],
      alert(plus(120_000), { id: "y", legacyBasis: basis(all, [0, 60_000]) }),
    );
    await stops();
    expect(heard()).toEqual(["+n"]);
    expect(saved().sentThrough).toBe(plus(1));
  });

  it("closes the later of two alerts that share an ID", async () => {
    write(
      ...[alert(T, { id: "x" }), alert(plus(60_000), { id: "x", issue: "failed-save" })],
      recovery(plus(120_000), { id: "r", closes: "x" }),
    );
    await drainsWell();
    expect(heard()).toEqual(["+x", "-x"]);
    expect(received[1]!.message).toBe(`Open from ${plus(60_000)} to ${plus(120_000)}.`);
    expect(received[1]!.title).toContain("(failed-save)");
  });

  // The two are one to the receiver, and still take a time each.
  it.each([0, 1, 2, 3])("keeps an ID beside two alerts that share one, %i left", async (gone) => {
    const x = alert(T, { id: "x" });
    const all = [x, x, alert()];
    const r = recovery(plus(60_000), { id: "r", closes: plus(2) });
    save({ sent: [], legacyBasis: basis(all) });
    const left = [all, [x, all[2]!], [all[2]!], [x, x]][gone]!;
    write(...left, { ...r, legacyBasis: basis(all, undefined, 2) });
    await drainsWell();
    const old = ["+" + plus(2), "-" + plus(2)];
    expect(heard()).toEqual([[...["+x"], ...old], [...["+x"], ...old], old, ["+x"]][gone]);
    received = [];
    rmSync(progressFile());
    write(...all);
    await drainsWell();
    expect(saved().legacyBasis).toEqual(basis(all));
  });

  it("gives no new record the time that a deleted one had", async () => {
    save({ sent: [], legacyBasis: basis(rows) });
    write(alert(), alert(T, { id: "n" }));
    await drainsWell();
    expect(heard()).toEqual(["+" + plus(2), "+n"]);
    expect(saved().sentThrough).toBe(plus(3));
    write(alert(T, { id: "m", legacyBasis: basis(rows) }));
    await drainsWell();
    expect(heard().at(-1)).toBe("+m");
    expect(saved().sentThrough).toBe(plus(3));
    expect(saved()).not.toHaveProperty("legacyBasis");
  });

  it("keeps the basis with every try, and writes nothing without one", async () => {
    write(...pairs(1), alert());
    const bytes = () => (existsSync(progressFile()) ? readFileSync(progressFile(), "utf8") : "");
    await run(0, "");
    expect(bytes()).toBe("");
    answer = () => new Response(null, { status: 500 });
    await run(360);
    expect(saved()).toMatchObject({ sent: [], failures: 1, legacyBasis: basis(rows) });
    const failed = bytes();
    await run(361);
    expect(bytes()).toBe(failed);
    // More records of the oldest version, after some with an ID.
    write(...pairs(1), alert(), recovery(T, { id: "r", closes: plus(2) }), alert());
    answer = () => new Response("Ok.");
    minute = 6;
    await drainsWell();
    expect(saved().legacyBasis).toEqual(
      basis([...pairs(1), alert(), recovery(T, { id: "r", closes: plus(2) }), alert()]),
    );
    const rest = bytes();
    await drainsWell();
    expect(bytes()).toBe(rest);
    // The file starts over with records that all have an ID.
    write(alert(T, { id: "n" }));
    await drainsWell();
    expect(saved()).not.toHaveProperty("legacyBasis");
    expect(heard().at(-1)).toBe("+n");
    // Nothing of the basis leaves the server.
    expect(JSON.stringify(requests.map(({ body }) => body))).not.toMatch(/legacy|slot|version/);
  });
});

it("AC8 redacts connection failures and invalid addresses", async () => {
  record("test-downtown", "alert", "2026-11-01T12:01:00Z");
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
    expect(leaks()).toEqual([]);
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
    expect(leaks()).toEqual([]);
  }
  answer = () => new Response("Ok.");
  const lines = printed.length;
  expect(await run((minute += 6) * 60)).toBe(true);
  expect(received).toHaveLength(1);
  expect(printed.slice(lines)).toEqual([
    "Stock alert for test-downtown, recorded 2026-11-01T12:01:00.000Z: delivered.",
  ]);
  // Also not a little later.
  await delay(60);
  expect(leaks()).toEqual([]);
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
  expect(leaks()).toEqual([]);
  for (const name of readdirSync(directory))
    expect(readFileSync(join(directory, name), "utf8")).not.toContain(secret);
});
