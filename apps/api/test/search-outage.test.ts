import dns from "node:dns";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as card } from "@/app/api/cards/[cardKey]/route";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { POST as deck } from "@/app/api/deck/route";
import { GET as go } from "@/app/api/go/route";
import { GET as printing } from "@/app/api/printings/[printingId]/route";
import { GET as search } from "@/app/api/search/route";
import { GET as shops } from "@/app/api/shops/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { closeDbs, getDb } from "@/db/client";
import { causeWithCode, DeadlineExceeded, readsBefore } from "@/db/query";
import { closeSearchDaemons, DaemonUnavailable } from "@/db/search/daemon-client";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { inContract } from "./contract-check";
import { hasRealPostgres } from "./db";
import { privateLatitude, privatePlace } from "./fixtures";

const ID = "4457ed35-7c10-48c8-9776-456485fdf070";
const at = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1${path}`, init);

interface Route {
  route: string;
  contract: Parameters<typeof inContract>[0];
  what: string;
  send: () => Promise<Response>;
}

const searches = [
  {
    route: "/api/search",
    contract: "GET /api/search",
    what: "Search is unavailable",
    send: () => search(at("/api/search?q=bolt")),
    answered: { ok: true, page: 1 },
  },
  {
    route: "/api/suggest",
    contract: "GET /api/suggest",
    what: "Search is unavailable",
    send: () => suggest(at("/api/suggest?q=bolt")),
    answered: { mode: "name", query: "bolt" },
  },
] satisfies (Route & { answered: object })[];

const routes: Route[] = [
  ...searches,
  {
    route: "/api/cards",
    contract: "GET /api/cards/{cardKey}",
    what: "Card details are unavailable",
    send: () => card(at(`/api/cards/${ID}`), { params: Promise.resolve({ cardKey: ID }) }),
  },
  {
    route: "/api/printings",
    contract: "GET /api/printings/{printingId}",
    what: "Card details are unavailable",
    send: () =>
      printing(at(`/api/printings/${ID}`), { params: Promise.resolve({ printingId: ID }) }),
  },
  {
    route: "/api/shops",
    contract: "GET /api/shops",
    what: "The shop list is unavailable",
    send: () => shops(at(`/api/shops?place=${privatePlace}&miles=8`)),
  },
  {
    route: "/api/go",
    contract: "GET /api/go",
    what: "Shop links are unavailable",
    send: () => go(at("/api/go?shop=bolt-shop&from=search")),
  },
  {
    route: "/api/deck",
    contract: "POST /api/deck",
    what: "Deck checks are unavailable",
    send: () =>
      deck(at("/api/deck", { method: "POST", body: JSON.stringify({ list: "1 Lightning bolt" }) })),
  },
];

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
  resetDeckSubmissions();
  await resetSearchClients();
});

function stub(settings: Record<string, string | undefined>) {
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
}

async function ask({ contract, send }: Route) {
  const response = await send();
  return {
    status: response.status,
    caching: response.headers.get("Cache-Control"),
    body: inContract(contract, response.status, (await response.json()) as unknown),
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
const refused = ({ what }: Route) => ({
  status: 503,
  caching: "no-store",
  body: unavailable(what),
});

// Postgres answers each new connection with this error and closes it, or lets it log in and
// ends it at the first statement.
async function whilePostgresRefuses(
  { code, message, at = "login" }: { code: string; message: string; at?: "login" | "statement" },
  work: (url: string) => Promise<void>,
) {
  const fields = Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${message}\0\0`);
  const head = Buffer.from("E\0\0\0\0");
  head.writeInt32BE(fields.length + 4, 1);
  const refusal = Buffer.concat([head, fields]);
  // AuthenticationOk, then ReadyForQuery.
  const loggedIn = Buffer.from("R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I", "latin1");
  const postgres = createServer((client) => {
    client
      .on("error", () => {})
      .once("data", () => {
        if (at === "login") return client.end(refusal);
        client.write(loggedIn);
        client.once("data", () => client.end(refusal));
      });
  });
  postgres.listen(0, "127.0.0.1");
  await once(postgres, "listening");
  const { port } = postgres.address() as AddressInfo;
  try {
    await work(`postgresql://lcb:s3cret@127.0.0.1:${port}/lcb_private`);
  } finally {
    postgres.close();
  }
}

// Fails every lookup of a host's name, so none leaves this machine.
function unknownHost() {
  const lookup = (host: string, _options: unknown, done: (error: Error) => void) =>
    done(
      Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
        code: "ENOTFOUND",
        syscall: "getaddrinfo",
      }),
    );
  vi.spyOn(dns, "lookup").mockImplementation(lookup as unknown as typeof dns.lookup);
}

async function expectRefused(route: Route, reason: string | RegExp) {
  const answer = await ask(route);
  expect(answer).toEqual(refused(route));
  expect(requestLog()).toEqual([logLine(route.route, 503)]);
  expect(errors).toEqual([
    typeof reason === "string" ? `${route.what}: ${reason}` : expect.stringMatching(reason),
  ]);
  const seen = [JSON.stringify(answer.body), ...written, ...errors, ...warnings].join("\n");
  for (const secret of [...SECRETS, "bolt", ID, privateLatitude])
    expect(seen).not.toContain(secret);
  expect(seen).not.toContain("Postgres answers instead");
}

describe.each(routes)("$contract with no way to reach Postgres", (route) => {
  it.each([
    ["unset, with a socket", { DATABASE_URL: undefined, LCB_SEARCH_SOCKET: NO_DAEMON }],
    ["empty, without a socket", { DATABASE_URL: "", LCB_SEARCH_SOCKET: "" }],
  ])("answers 503 when DATABASE_URL is %s", async (_, settings) => {
    stub(settings);
    await expectRefused(route, /unavailable: DATABASE_URL is missing/);
  });

  it("keeps a malformed database address out of the response and logs", async () => {
    stub({ DATABASE_URL: "lcb:s3cret@127.0.0.1/lcb_private", LCB_SEARCH_SOCKET: "" });
    await expectRefused(route, "DATABASE_URL must start with postgres:// or postgresql://");
  });

  // Only search and suggestions ask the daemon.
  const sockets = searches.some((search) => search.route === route.route) ? ["", NO_DAEMON] : [""];
  describe.each(sockets)("with LCB_SEARCH_SOCKET=%j", (socket) => {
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

  it("answers 503 while Postgres is starting up", async () => {
    const startingUp = { code: "57P03", message: "the database system is starting up" };
    await whilePostgresRefuses(startingUp, async (url) => {
      stub({ DATABASE_URL: url, LCB_SEARCH_SOCKET: "" });
      await expectRefused(route, "Postgres can't be reached (57P03)");
    });
  });

  it("answers 503 when Postgres stops while it reads", async () => {
    const message = "terminating connection due to administrator command";
    await whilePostgresRefuses({ code: "57P01", message, at: "statement" }, async (url) => {
      stub({ DATABASE_URL: url, LCB_SEARCH_SOCKET: "" });
      await expectRefused(route, "Postgres can't be reached (57P01)");
    });
  });

  it("answers 503 when Postgres refuses the login", async () => {
    const wrongPassword = { code: "28P01", message: 'password authentication failed for "lcb"' };
    await whilePostgresRefuses(wrongPassword, async (url) => {
      stub({ DATABASE_URL: url, LCB_SEARCH_SOCKET: "" });
      await expectRefused(route, "Postgres can't be reached (28P01)");
    });
  });

  it("answers 503 when no machine has the host's name", async () => {
    unknownHost();
    stub({
      DATABASE_URL: "postgresql://lcb:s3cret@nonexistent.invalid/lcb_private",
      LCB_SEARCH_SOCKET: "",
    });
    await expectRefused(route, "Postgres can't be reached (ENOTFOUND)");
  });

  it("answers 503 and names the settings when the port is mistyped", async () => {
    stub({
      DATABASE_URL: "postgresql://lcb:s3cret@127.0.0.1:99999/lcb_private",
      LCB_SEARCH_SOCKET: "",
    });
    await expectRefused(route, "DATABASE_URL or PGPORT must give a port from 1 to 65535");
  });

  it.runIf(hasRealPostgres)(
    "answers 503 when DATABASE_URL names a database that doesn't exist",
    async () => {
      stub({ DATABASE_URL: missingDatabase(), LCB_SEARCH_SOCKET: NO_DAEMON });
      await expectRefused(route, "Postgres can't be reached (3D000)");
    },
  );

  it.runIf(hasRealPostgres)("still fails a Postgres error that isn't an outage", async () => {
    stub({
      DATABASE_URL: workerUrl((url) => url.searchParams.set("search_path", "lcb_no_schema")),
      LCB_SEARCH_SOCKET: "",
    });
    const failure: unknown = await ask(route).catch((error: unknown) => error);
    expect(causeWithCode(failure, "42P01")).toBeInstanceOf(Error);
    expect(requestLog()).toEqual([logLine(route.route, 500)]);
    expect(errors).toEqual([]);
  });
});

describe.each(searches)("GET $route with a bad fallback and no Postgres", (route) => {
  it("answers 503 when the fallback is invalid and Postgres can't be reached", async () => {
    stub({
      DATABASE_URL: "postgresql://lcb:s3cret@127.0.0.1:1/lcb_private",
      LCB_SEARCH_SOCKET: NO_DAEMON,
      LCB_SEARCH_FALLBACK: "OFF",
    });
    await expectRefused(route, /^Search is unavailable: /);
  });
});

describe.runIf(hasRealPostgres).each(searches)("GET $route with a bad search setting", (route) => {
  it.each(["of", "OFF"])(
    "answers 503 when LCB_SEARCH_FALLBACK=%j and a socket is set",
    async (fallback) => {
      stub({ LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: fallback });
      await expectRefused(route, "LCB_SEARCH_FALLBACK must be postgres or off");
    },
  );

  it("answers 503 when the fallback is invalid and the database doesn't exist", async () => {
    stub({
      DATABASE_URL: missingDatabase(),
      LCB_SEARCH_SOCKET: NO_DAEMON,
      LCB_SEARCH_FALLBACK: "OFF",
    });
    await expectRefused(route, /^Search is unavailable: /);
  });

  const daemonRefused = {
    status: 503,
    caching: "no-store",
    body: unavailable("The search daemon is unavailable"),
  };

  it("keeps the daemon's own 503 when fallback is off, and logs why once a minute", async () => {
    stub({ LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: "off" });
    expect(await ask(route)).toEqual(daemonRefused);
    expect(await ask(route)).toEqual(daemonRefused);
    expect(requestLog()).toEqual([logLine(route.route, 503), logLine(route.route, 503)]);
    expect(errors).toEqual([
      "Search is unavailable: search publication is pending or unverified (said once a minute)",
    ]);
  });

  it("logs Postgres's code when fallback is off and Postgres can't be reached", async () => {
    const startingUp = { code: "57P03", message: "the database system is starting up" };
    await whilePostgresRefuses(startingUp, async (url) => {
      stub({ DATABASE_URL: url, LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: "off" });
      expect(await ask(route)).toEqual(daemonRefused);
      expect(errors).toEqual(["Search is unavailable: Postgres can't be reached (57P03)"]);
    });
  });

  const answered = { status: 200, body: route.answered };

  it("answers again once DATABASE_URL is set", async () => {
    const url = process.env.DATABASE_URL;
    stub({ DATABASE_URL: "", LCB_SEARCH_SOCKET: "" });
    expect(await ask(route)).toEqual(refused(route));
    stub({ DATABASE_URL: url });
    expect(await ask(route)).toMatchObject(answered);
  });

  it("answers from Postgres once the fallback is fixed", async () => {
    stub({ LCB_SEARCH_SOCKET: NO_DAEMON, LCB_SEARCH_FALLBACK: "of" });
    expect(await ask(route)).toEqual(refused(route));
    stub({ LCB_SEARCH_FALLBACK: "postgres" });
    expect(await ask(route)).toMatchObject(answered);
  });

  it("answers again after a restart with the right database", async () => {
    const url = process.env.DATABASE_URL;
    stub({ DATABASE_URL: missingDatabase(), LCB_SEARCH_SOCKET: "" });
    expect(await ask(route)).toEqual(refused(route));
    stub({ DATABASE_URL: url });
    await closeDbs();
    expect(await ask(route)).toMatchObject(answered);
  });
});

// The driver keeps trying for five seconds before it gives up on a full server, so this
// failure comes without one.
it("answers 503 when other programs hold every Postgres connection", async () => {
  const full = Object.assign(new Error("sorry, too many clients already"), {
    ...{ code: "53300", severity: "FATAL" },
  });
  const failed = new Error("Failed query", { cause: full });
  const what = "The shop list is unavailable";
  const { response, late } = await answerOrRefuse(() => Promise.reject(failed), what);
  expect({ late, status: response.status, body: (await response.json()) as unknown }).toEqual({
    late: false,
    status: 503,
    body: unavailable(what),
  });
  expect(errors).toEqual([`${what}: Postgres can't be reached (53300)`]);
});

it.each(["ECONNREFUSED", "ENETUNREACH"])(
  "answers 503 when a host has two addresses and the first fails with %s",
  async (first) => {
    const failure = (code: string, address: string) =>
      Object.assign(new Error(`connect ${code} ${address}:5432`), { code, syscall: "connect" });
    const both = Object.assign(
      new AggregateError([failure(first, "::1"), failure("ECONNREFUSED", "127.0.0.1")]),
      { code: first },
    );
    const failed = new Error("Failed query", { cause: both });
    const { response } = await answerOrRefuse(() => Promise.reject(failed));
    expect(response.status).toBe(503);
    expect(errors).toEqual([`Search is unavailable: Postgres can't be reached (${first})`]);
  },
);

it.each([
  { code: "57P02", severity: "PANIC" },
  ...["QUERY_TIMEOUT", "SSL_NOT_SUPPORTED"].map((code) => ({ code })),
  ...["CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED"].map((code) => ({ code })),
  ...["ECONNRESET", "EPIPE"].map((code) => ({ code })),
  ...["ETIMEDOUT", "EHOSTUNREACH"].map((code) => ({ code, syscall: "connect" })),
  { code: "EAI_AGAIN", syscall: "getaddrinfo" },
])("answers 503 when Postgres is lost with $code", async (driver) => {
  const cause = Object.assign(new Error("lost"), driver);
  const failed = new Error("Failed query", { cause });
  const { response } = await answerOrRefuse(() => Promise.reject(failed));
  expect(response.status).toBe(503);
  expect(errors).toEqual([`Search is unavailable: Postgres can't be reached (${driver.code})`]);
});

// Postgres also ends a session past a time limit that an operator set.
it.runIf(hasRealPostgres).each([
  ["57P01", [sql`SELECT pg_terminate_backend(pg_backend_pid())`]],
  ["25P04", [sql`SET LOCAL transaction_timeout = 20`, sql`SELECT pg_sleep(1)`]],
])("answers 503 when a real Postgres ends the read's connection with %s", async (code, stop) => {
  const { response } = await answerOrRefuse(async () => {
    await readsBefore(
      getDb(),
      performance.now() + 5_000,
    )(async (tx) => {
      for (const statement of stop) await tx.execute(statement);
    });
    throw new Error("still connected");
  });
  expect(response.status).toBe(503);
  expect(errors).toEqual([`Search is unavailable: Postgres can't be reached (${code})`]);
});

// The daemon's own socket broke, so the line must not blame Postgres.
it.each(["ECONNRESET", "EPIPE"])("names the daemon when its socket fails with %s", async (code) => {
  const reason = "the search daemon closed the connection";
  const cause = Object.assign(new Error(`read ${code}`), { code });
  const { response } = await answerOrRefuse(() =>
    Promise.reject(new DaemonUnavailable(reason, { cause })),
  );
  expect(response.status).toBe(503);
  expect(errors).toEqual([`Search is unavailable: ${reason} (said once a minute)`]);
});

// The driver waits five seconds before it gives up on a connection, so this failure comes
// without one.
it("answers 503 when a new Postgres connection times out", async () => {
  const timedOut = Object.assign(new Error("write CONNECT_TIMEOUT 10.0.0.1:5432"), {
    code: "CONNECT_TIMEOUT",
  });
  for (const error of [timedOut, new Error("Failed query", { cause: timedOut })]) {
    errors = [];
    const { response } = await answerOrRefuse(() => Promise.reject(error));
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual(unavailable("Search is unavailable"));
    expect(errors).toEqual(["Search is unavailable: Postgres can't be reached (CONNECT_TIMEOUT)"]);
  }
});

describe("a failure that isn't an outage", () => {
  const fileMissing = Object.assign(new Error("ENOENT: no such file or directory"), {
    code: "ENOENT",
    syscall: "open",
  });

  it.each([
    ["a missing file", fileMissing],
    ["a missing file under a failed query", new Error("Failed query", { cause: fileMissing })],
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
