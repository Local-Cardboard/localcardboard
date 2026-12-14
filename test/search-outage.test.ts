import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { GET as search } from "@/app/api/search/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { closeDbs } from "@/db/client";
import { causeWithCode, DeadlineExceeded } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { hasRealPostgres } from "./db";

const routes = [
  { route: "/api/search", GET: search, answered: { ok: true, page: 1 } },
  { route: "/api/suggest", GET: suggest, answered: { mode: "name", query: "bolt" } },
] as const;
type Route = (typeof routes)[number];

const NO_DAEMON = `@lcb-outage-test-${process.pid}`;

const SECRETS = ["s3cret", "lcb_private", "127.0.0.1", "nonexistent", "lcb_outage_missing", "OFF"];

let written: string[];
let errors: string[];
let warnings: string[];

async function resetSearchClients() {
  closeSearchDaemons();
  await closeDbs();
}

beforeEach(async () => {
  await resetSearchClients();
  written = [];
  errors = [];
  warnings = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    errors.push(parts.join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation((...parts: unknown[]) => {
    warnings.push(parts.join(" "));
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await resetSearchClients();
});

function stub(settings: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
}

async function ask({ route, GET }: Route) {
  const response = await GET(new Request(`http://127.0.0.1${route}?q=bolt`));
  return {
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: (await response.json()) as unknown,
  };
}

function requestLog(): unknown[] {
  return written
    .join("")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

const logLine = (route: string, status: number) => ({
  time: expect.any(String),
  route,
  status,
  ms: expect.any(Number),
  late: false,
});

function workerUrl(change: (url: URL) => void): string {
  const url = new URL(process.env.DATABASE_URL!);
  change(url);
  return url.href;
}

const missingDatabase = () => workerUrl((url) => (url.pathname = "/lcb_outage_missing"));

const unavailable = (what: string) => ({
  ok: false,
  refusal: "unavailable",
  message: `${what} right now. Try again later.`,
});
const REFUSED = { status: 503, caching: "no-store", body: unavailable("Search is unavailable") };

async function expectRefused(route: Route, reason: string | RegExp) {
  const answer = await ask(route);
  expect(answer).toEqual(REFUSED);
  expect(requestLog()).toEqual([logLine(route.route, 503)]);
  expect(errors).toEqual([
    typeof reason === "string" ? `search unavailable: ${reason}` : expect.stringMatching(reason),
  ]);
  const seen = [JSON.stringify(answer.body), ...written, ...errors, ...warnings].join("\n");
  for (const secret of [...SECRETS, "bolt"]) expect(seen).not.toContain(secret);
  expect(seen).not.toContain("Postgres answers instead");
}

describe.each(routes)("GET $route with no way to reach Postgres", (route) => {
  it.each([
    ["unset, with a socket", { DATABASE_URL: undefined, LCB_SEARCH_SOCKET: NO_DAEMON }],
    ["empty, without a socket", { DATABASE_URL: "", LCB_SEARCH_SOCKET: "" }],
  ])("answers 503 when DATABASE_URL is %s", async (_, settings) => {
    stub(settings);
    await expectRefused(route, /^search unavailable: DATABASE_URL is missing/);
  });

  it("keeps a malformed database address out of the response and logs", async () => {
    stub({ DATABASE_URL: "lcb:s3cret@127.0.0.1/lcb_private", LCB_SEARCH_SOCKET: "" });
    await expectRefused(route, "DATABASE_URL must start with postgres:// or postgresql://");
  });

  describe.each(["", NO_DAEMON])("with LCB_SEARCH_SOCKET=%j", (socket) => {
    it("answers 503 when Postgres's socket is missing", async () => {
      stub({
        DATABASE_URL: "postgresql://lcb:s3cret@localhost/lcb_private?host=/nonexistent",
        LCB_SEARCH_SOCKET: socket,
      });
      await expectRefused(route, "Postgres can't be reached (ENOENT)");
    });

    it("answers 503 when Postgres refuses the connection", async () => {
      stub({
        DATABASE_URL: "postgresql://lcb:s3cret@127.0.0.1:1/lcb_private",
        LCB_SEARCH_SOCKET: socket,
      });
      await expectRefused(route, "Postgres can't be reached (ECONNREFUSED)");
    });
  });

  it("answers 503 when the fallback is invalid and Postgres can't be reached", async () => {
    stub({
      DATABASE_URL: "postgresql://lcb:s3cret@127.0.0.1:1/lcb_private",
      LCB_SEARCH_SOCKET: NO_DAEMON,
      LCB_SEARCH_FALLBACK: "OFF",
    });
    await expectRefused(route, /^search unavailable: /);
  });
});

describe.runIf(hasRealPostgres).each(routes)("GET $route with a bad search setting", (route) => {
  it.each(["of", "OFF"])(
    "answers 503 when LCB_SEARCH_FALLBACK=%j and a socket is set",
    async (fallback) => {
      stub({ LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: fallback });
      await expectRefused(route, "LCB_SEARCH_FALLBACK must be postgres or off");
    },
  );

  it("answers 503 when DATABASE_URL names a database that doesn't exist", async () => {
    stub({ DATABASE_URL: missingDatabase(), LCB_SEARCH_SOCKET: NO_DAEMON });
    await expectRefused(route, "Postgres can't be reached (3D000)");
  });

  it("answers 503 when the fallback is invalid and the database doesn't exist", async () => {
    stub({
      DATABASE_URL: missingDatabase(),
      LCB_SEARCH_SOCKET: NO_DAEMON,
      LCB_SEARCH_FALLBACK: "OFF",
    });
    await expectRefused(route, /^search unavailable: /);
  });

  it("keeps the daemon's own 503 when fallback is off and no daemon answers", async () => {
    stub({ LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: "off" });
    expect(await ask(route)).toEqual({
      status: 503,
      caching: "no-store",
      body: unavailable("The search daemon is unavailable"),
    });
    expect(requestLog()).toEqual([logLine(route.route, 503)]);
    expect(errors).toEqual([]);
  });

  it("still fails a Postgres error that isn't an outage", async () => {
    stub({
      DATABASE_URL: workerUrl((url) => url.searchParams.set("search_path", "lcb_no_schema")),
      LCB_SEARCH_SOCKET: "",
    });
    const failure: unknown = await ask(route).catch((error: unknown) => error);
    expect(causeWithCode(failure, "42P01")).toBeInstanceOf(Error);
    expect(requestLog()).toEqual([logLine(route.route, 500)]);
    expect(errors).toEqual([]);
  });

  const answered = { status: 200, body: route.answered };

  it("answers again once DATABASE_URL is set", async () => {
    const url = process.env.DATABASE_URL;
    stub({ DATABASE_URL: "", LCB_SEARCH_SOCKET: "" });
    expect(await ask(route)).toEqual(REFUSED);
    stub({ DATABASE_URL: url });
    expect(await ask(route)).toMatchObject(answered);
  });

  it("answers from Postgres once the fallback is fixed", async () => {
    stub({ LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: "of" });
    expect(await ask(route)).toEqual(REFUSED);
    stub({ LCB_SEARCH_FALLBACK: "postgres" });
    expect(await ask(route)).toMatchObject(answered);
  });

  it("answers again after a restart with the right database", async () => {
    const url = process.env.DATABASE_URL;
    stub({ DATABASE_URL: missingDatabase(), LCB_SEARCH_SOCKET: "" });
    expect(await ask(route)).toEqual(REFUSED);
    stub({ DATABASE_URL: url });
    await closeDbs();
    expect(await ask(route)).toMatchObject(answered);
  });
});

describe("a failure that isn't an outage", () => {
  const fileMissing = Object.assign(new Error("ENOENT: no such file or directory"), {
    code: "ENOENT",
    syscall: "open",
  });
  const connectTimedOut = Object.assign(new Error("write CONNECT_TIMEOUT 10.0.0.1:5432"), {
    code: "CONNECT_TIMEOUT",
  });

  it.each([
    ["a missing file", fileMissing],
    ["a missing file under a failed query", new Error("Failed query", { cause: fileMissing })],
    ["a connection that timed out", connectTimedOut],
    ["a read past its deadline", new DeadlineExceeded()],
    ["a bug", new TypeError("cards is undefined")],
  ])("passes on %s unchanged, thrown or rejected", async (_, error) => {
    await expect(answerOrRefuse(() => Promise.reject(error))).rejects.toBe(error);
    await expect(
      answerOrRefuse(() => {
        throw error;
      }),
    ).rejects.toBe(error);
    expect(errors).toEqual([]);
  });
});
