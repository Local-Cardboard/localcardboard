import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { GET as search } from "@/app/api/search/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { closeDbs } from "@/db/client";
import { causeWithCode, DeadlineExceeded } from "@/db/query";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { hasRealPostgres } from "./db";

// The two player routes that need a search path. Each asks for Lightning Bolt.
const routes = [
  { route: "/api/search", GET: search, answered: { ok: true, page: 1 } },
  { route: "/api/suggest", GET: suggest, answered: { mode: "name", query: "bolt" } },
] as const;
type Route = (typeof routes)[number];

// A socket where no daemon listens.
const NO_DAEMON = `@lcb-outage-test-${process.pid}`;

// Parts of a setting that must never reach a player or a log.
const SECRETS = ["s3cret", "lcb_private", "127.0.0.1", "nonexistent", "lcb_outage_missing", "OFF"];

let written: string[];
let errors: string[];

beforeEach(async () => {
  // Pools and daemon clients from an earlier file would hide the settings each test makes.
  closeSearchDaemons();
  await closeDbs();
  written = [];
  errors = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    errors.push(parts.join(" "));
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  closeSearchDaemons();
  await closeDbs();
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

// The worker's database URL with one part changed.
function workerUrl(change: (url: URL) => void): string {
  const url = new URL(process.env.DATABASE_URL!);
  change(url);
  return url.href;
}

const MISSING_DATABASE = () => workerUrl((url) => (url.pathname = "/lcb_outage_missing"));

const REFUSED = { status: 503, caching: "no-store", body: { error: "search unavailable" } };

async function expectRefused(route: Route, reason: string | RegExp) {
  const answer = await ask(route);
  expect(answer).toEqual(REFUSED);
  expect(requestLog()).toEqual([logLine(route.route, 503)]);
  expect(errors).toEqual([
    typeof reason === "string" ? `search unavailable: ${reason}` : expect.stringMatching(reason),
  ]);
  const seen = [JSON.stringify(answer.body), ...written, ...errors].join("\n");
  for (const secret of [...SECRETS, "bolt"]) expect(seen).not.toContain(secret);
}

describe.each(routes)("GET $route with no way to reach Postgres", (route) => {
  it.each([
    ["unset, with a socket", { DATABASE_URL: undefined, LCB_SEARCH_SOCKET: NO_DAEMON }],
    ["empty, without a socket", { DATABASE_URL: "", LCB_SEARCH_SOCKET: "" }],
  ])("answers 503 when DATABASE_URL is %s", async (_, settings) => {
    stub(settings);
    await expectRefused(route, /^search unavailable: DATABASE_URL is missing/);
  });

  it("answers 503 when Postgres's socket is missing", async () => {
    stub({
      DATABASE_URL: "postgresql://lcb:s3cret@localhost/lcb_private?host=/nonexistent",
      LCB_SEARCH_SOCKET: "",
    });
    await expectRefused(route, "Postgres can't be reached (ENOENT)");
  });

  it("answers 503 when Postgres refuses the connection", async () => {
    stub({
      DATABASE_URL: "postgresql://lcb:s3cret@127.0.0.1:1/lcb_private",
      LCB_SEARCH_SOCKET: "",
    });
    await expectRefused(route, "Postgres can't be reached (ECONNREFUSED)");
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
    stub({ DATABASE_URL: MISSING_DATABASE(), LCB_SEARCH_SOCKET: NO_DAEMON });
    await expectRefused(route, "Postgres can't be reached (3D000)");
  });

  it("answers 503 when the fallback is invalid and the database doesn't exist", async () => {
    stub({
      DATABASE_URL: MISSING_DATABASE(),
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
      body: { error: "search daemon unavailable" },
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
    stub({ DATABASE_URL: MISSING_DATABASE(), LCB_SEARCH_SOCKET: "" });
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
  // postgres.js gives up opening a connection with this.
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
