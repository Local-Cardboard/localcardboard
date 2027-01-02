import dns from "node:dns";
import { once } from "node:events";
import { globSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as cardPrintings } from "@/app/api/cards/[cardKey]/printings/route";
import { GET as card } from "@/app/api/cards/[cardKey]/route";
import { answerOrRefuse } from "@/app/api/daemon-failure";
import { POST as deck } from "@/app/api/deck/route";
import { GET as go } from "@/app/api/go/route";
import { GET as printing } from "@/app/api/printings/[printingId]/route";
import { GET as search } from "@/app/api/search/route";
import { GET as setSymbol } from "@/app/api/set-symbols/[file]/route";
import { GET as shops } from "@/app/api/shops/route";
import { GET as suggest } from "@/app/api/suggest/route";
import { closeDbs } from "@/db/client";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { resetDeckSubmissions } from "@/lib/deck/same-submission";
import { inContract } from "../contract-check";
import { hasRealPostgres } from "../db";
import { runs } from "./runs";

const SECRET = "s3cret";
const ID = "4457ed35-7c10-48c8-9776-456485fdf070";
const NO_DAEMON = `@lcb-outage-property-${process.pid}`;

let output: string[];
let errors: string[];

// No host has a name here, so no lookup leaves this machine, and an address that leaves the
// server or its port out finds none.
const lookup = (host: string, _options: unknown, done: (error: Error) => void) =>
  done(
    Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
      ...{ code: "ENOTFOUND", syscall: "getaddrinfo" },
    }),
  );
function withoutServers() {
  vi.spyOn(dns, "lookup").mockImplementation(lookup as unknown as typeof dns.lookup);
  vi.stubEnv("PGHOST", "127.0.0.1");
  vi.stubEnv("PGPORT", "1");
}

beforeEach(async () => {
  closeSearchDaemons();
  await closeDbs();
  output = [];
  errors = [];
  const keep = (...parts: unknown[]) => void output.push(parts.map(String).join(" "));
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => (keep(chunk), true));
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation((...parts) => {
    keep(...parts);
    errors.push(parts.map(String).join(" "));
  });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetDeckSubmissions();
  closeSearchDaemons();
  await closeDbs();
});

const at = (path: string, init?: RequestInit) => new Request(`http://127.0.0.1${path}`, init);
const post = (body: string) => at("/api/deck", { method: "POST", body });

interface Route {
  contract?: Parameters<typeof inContract>[0];
  what: string;
  valid: () => Promise<Response>;
  invalid: (() => Promise<Response>)[];
}

const cardAt = (cardKey: string, query = "") =>
  card(at(`/api/cards/${cardKey}${query}`), { params: Promise.resolve({ cardKey }) });
const cardPrintingsAt = (cardKey: string, query = "") =>
  cardPrintings(at(`/api/cards/${cardKey}/printings${query}`), {
    params: Promise.resolve({ cardKey }),
  });
const printingAt = (printingId: string) =>
  printing(at(`/api/printings/${printingId}`), { params: Promise.resolve({ printingId }) });
const symbolAt = (file: string) =>
  setSymbol(at(`/api/set-symbols/${file}`), { params: Promise.resolve({ file }) });

// Every route that reads Postgres, by its folder. Health reports on Postgres, and places
// doesn't use it.
const NOT_READING_POSTGRES = ["health", "places"];
const routes: Record<string, Route> = {
  search: {
    contract: "GET /api/search",
    what: "Search is unavailable",
    valid: () => search(at("/api/search?q=bolt")),
    invalid: [() => search(at("/api/search?q=bolt&page=0")), () => search(at("/api/search"))],
  },
  suggest: {
    contract: "GET /api/suggest",
    what: "Search is unavailable",
    valid: () => suggest(at("/api/suggest?q=bolt")),
    invalid: [() => suggest(at(`/api/suggest?q=${"x".repeat(1_001)}`))],
  },
  "cards/[cardKey]": {
    contract: "GET /api/cards/{cardKey}",
    what: "Card details are unavailable",
    valid: () => cardAt(ID),
    invalid: [() => cardAt("bolt"), () => cardAt(ID, "?cursor=1")],
  },
  "cards/[cardKey]/printings": {
    contract: "GET /api/cards/{cardKey}/printings",
    what: "Card details are unavailable",
    valid: () => cardPrintingsAt(ID),
    invalid: [() => cardPrintingsAt("bolt"), () => cardPrintingsAt(ID, "?cursor=1")],
  },
  "printings/[printingId]": {
    contract: "GET /api/printings/{printingId}",
    what: "Card details are unavailable",
    valid: () => printingAt(ID),
    invalid: [() => printingAt("bolt")],
  },
  shops: {
    contract: "GET /api/shops",
    what: "The shop list is unavailable",
    valid: () => shops(at("/api/shops?place=36.154,-95.9928&miles=8")),
    invalid: [() => shops(at("/api/shops?miles=8"))],
  },
  "set-symbols/[file]": {
    what: "Set symbols are unavailable",
    valid: () => symbolAt("lea.svg"),
    invalid: [() => symbolAt("lea.png")],
  },
  go: {
    contract: "GET /api/go",
    what: "Shop links are unavailable",
    valid: () => go(at("/api/go?shop=bolt-shop&from=search")),
    invalid: [() => go(at("/api/go?shop=%00"))],
  },
  deck: {
    contract: "POST /api/deck",
    what: "Deck checks are unavailable",
    valid: () => deck(post(JSON.stringify({ list: "1 Lightning Bolt" }))),
    invalid: [() => deck(post("{")), () => deck(post(JSON.stringify({ mode: "any" })))],
  },
};

async function expectUnavailable({ contract, what, valid }: Route) {
  errors.length = 0;
  const response = await valid();
  const body = (await response.json()) as unknown;
  expect({ status: response.status, caching: response.headers.get("Cache-Control"), body }).toEqual(
    {
      status: 503,
      caching: "no-store",
      body: {
        ok: false,
        refusal: "unavailable",
        message: `${what} right now. Try again later.`,
      },
    },
  );
  if (contract) inContract(contract, 503, body);
  expect(errors).toHaveLength(1);
  expect(errors[0]).toMatch(new RegExp(`^${what}: `));
}

async function expectNoSecretIn(...replies: Response[]) {
  const bodies = await Promise.all(replies.map((reply) => reply.text()));
  for (const text of [...output, ...bodies]) expect(text).not.toContain(SECRET);
}

// Starting, no such database, no such user and a wrong password.
const REFUSED_LOGINS = ["57P03", "3D000", "28000", "28P01"];

// Postgres answers each new connection with this error and closes it.
async function refusingServer(code: string) {
  const fields = Buffer.from(`SFATAL\0VFATAL\0C${code}\0M${SECRET} is not here\0\0`);
  const head = Buffer.from("E\0\0\0\0");
  head.writeInt32BE(fields.length + 4, 1);
  const refusal = Buffer.concat([head, fields]);
  const server = createServer((client) => {
    client.on("error", () => {}).once("data", () => client.end(refusal));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return { url: `postgres://${SECRET}:${SECRET}@127.0.0.1:${port}/${SECRET}`, server };
}

describe("every route that reads Postgres", () => {
  it("answers 503 with no address in the reply or the log, however Postgres is out of reach (#978, #1134)", async () => {
    const folders = globSync("src/app/api/**/route.ts")
      .map((path) => path.slice("src/app/api/".length, -"/route.ts".length))
      .filter((folder) => !NOT_READING_POSTGRES.includes(folder));
    expect(Object.keys(routes).sort()).toEqual(folders.sort());

    const servers = await Promise.all(REFUSED_LOGINS.map(refusingServer));
    const ways: Record<string, string | undefined> = {
      unset: undefined,
      empty: "",
      "not an address": `lcb:${SECRET}@127.0.0.1/${SECRET}`,
      "another database's": `mysql://lcb:${SECRET}@127.0.0.1/${SECRET}`,
      "missing socket": `postgresql://lcb:${SECRET}@localhost/${SECRET}?host=/nonexistent/${SECRET}`,
      refused: `postgresql://lcb:${SECRET}@127.0.0.1:1/${SECRET}`,
      "at no known host": `postgresql://lcb:${SECRET}@${SECRET}.invalid/${SECRET}`,
      "at no known port": `postgresql://lcb:${SECRET}@127.0.0.1:99999/${SECRET}`,
      ...Object.fromEntries(servers.map(({ url }, k) => [REFUSED_LOGINS[k]!, url])),
    };
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    withoutServers();
    try {
      for (const [way, url] of Object.entries(ways)) {
        vi.stubEnv("DATABASE_URL", url);
        await closeDbs();
        // Each route waits for Postgres alone, so ask them together.
        for (const [name, route] of Object.entries(routes)) {
          await expectUnavailable(route).catch((error: unknown) => {
            throw new Error(`${name} with a database address that is ${way}`, { cause: error });
          });
          const refused = await Promise.all(route.invalid.map((send) => send()));
          for (const { status } of refused) expect([200, 400, 404, 503]).toContain(status);
          await expectNoSecretIn(...refused);
        }
      }
    } finally {
      for (const { server } of servers) server.close();
    }
  });

  it("answers 503 for any DATABASE_URL it can't use, and repeats no part of it (#978)", async () => {
    const part = fc.string({ unit: fc.constantFrom(..."ab1:/@?&=% ."), maxLength: 12 });
    // `a::` and `1.1.1.1` aren't looked up, so a connection to one would leave this machine.
    const numbers = /::|\d+(?:\.\d+){3}/;
    const unusable = fc.oneof(
      // Whatever a mistyped setting holds. Some of it starts as a Postgres address does.
      fc
        .tuple(
          fc.constantFrom(
            ...["", "http://", "mysql://", "postgres:/", "Postgres://", "'"],
            ...["postgres://", "postgresql://"],
          ),
          part,
          part,
        )
        .map(([scheme, before, after]) => `${scheme}${before}${SECRET}${after}`)
        .filter((url) => !numbers.test(url)),
      fc
        .tuple(
          fc.constantFrom("postgres", "postgresql"),
          fc.webSegment(),
          fc.constantFrom("127.0.0.1", "[::1]", "nohost.invalid", "127.0.0.1,nohost.invalid"),
          fc.constantFrom(1, 65_536, 99_999),
          fc.webSegment(),
        )
        .map(
          ([scheme, user, host, port, name]) =>
            `${scheme}://${user}:${SECRET}@${host}:${port}/${name}${SECRET}?application_name=${SECRET}`,
        ),
      fc.constantFrom("", undefined),
    );
    vi.stubEnv("LCB_SEARCH_SOCKET", "");
    withoutServers();
    await fc.assert(
      fc.asyncProperty(unusable, fc.constantFrom(...Object.values(routes)), async (url, route) => {
        await closeDbs();
        output.length = 0;
        vi.stubEnv("DATABASE_URL", url);
        await expectUnavailable(route);
        await expectNoSecretIn();
      }),
      {
        ...runs(100),
        examples: Object.values(routes).map((route) => ["", route] satisfies [string, Route]),
      },
    );
  });
});

describe.runIf(hasRealPostgres)("a search or suggestion with a mistyped setting", () => {
  it("answers 503 and names the setting in the log, and answers 200 when every setting is right (#978)", async () => {
    const near = (...valid: string[]) =>
      fc
        .constantFrom(...valid)
        .chain((value) =>
          fc.constantFrom(
            ...[value.toUpperCase(), ` ${value}`, `${value} `, value.slice(0, -1), value + value],
            ...["true", "0", "none"],
          ),
        );
    const setting = (...valid: string[]) =>
      fc.oneof(
        { arbitrary: fc.constantFrom(undefined, "", ...valid), weight: 3 },
        { arbitrary: near(...valid), weight: 2 },
      );
    const settings = fc.record({
      LCB_SEARCH_SOCKET: fc.constantFrom("", NO_DAEMON, NO_DAEMON),
      LCB_SEARCH_STANDBY_SOCKET: fc.constantFrom(undefined, "", `${NO_DAEMON}-2`, NO_DAEMON),
      LCB_SEARCH_FALLBACK: setting("postgres", "off"),
      LCB_DB_IDLE_CONNECTIONS: setting("close", "keep"),
    });
    await fc.assert(
      fc.asyncProperty(
        settings,
        fc.constantFrom(routes.search!, routes.suggest!),
        async (env, route) => {
          closeSearchDaemons();
          await closeDbs();
          errors.length = 0;
          for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
          const right = (value: string | undefined, ...valid: string[]) =>
            !value || valid.includes(value);
          const daemon = env.LCB_SEARCH_SOCKET !== "";
          const bad = [
            !right(env.LCB_DB_IDLE_CONNECTIONS, "close", "keep") && "LCB_DB_IDLE_CONNECTIONS",
            daemon && !right(env.LCB_SEARCH_FALLBACK, "postgres", "off") && "LCB_SEARCH_FALLBACK",
            daemon && env.LCB_SEARCH_STANDBY_SOCKET === NO_DAEMON && "LCB_SEARCH_STANDBY_SOCKET",
          ].filter((name) => name !== false);
          const response = await route.valid();
          inContract(route.contract!, response.status, await response.json());
          if (bad.length > 0) {
            expect(response.status).toBe(503);
            expect(errors).toHaveLength(1);
            expect(bad.some((name) => errors[0]!.includes(`: ${name} must `))).toBe(true);
          } else if (daemon && env.LCB_SEARCH_FALLBACK === "off") {
            expect(response.status).toBe(503);
          } else {
            expect(response.status).toBe(200);
            expect(errors).toEqual([]);
          }
        },
      ),
      {
        ...runs(40),
        examples: Object.values([routes.search!, routes.suggest!]).map(
          (route) =>
            [
              {
                LCB_SEARCH_SOCKET: NO_DAEMON,
                LCB_SEARCH_STANDBY_SOCKET: undefined,
                LCB_SEARCH_FALLBACK: "OFF",
                LCB_DB_IDLE_CONNECTIONS: undefined,
              },
              route,
            ] satisfies [object, Route],
        ),
      },
    );
  });
});

describe("an error from Postgres or its driver", () => {
  // The driver never got a connection or lost it.
  const NO_CONNECTION = [
    ...["CONNECT_TIMEOUT", "QUERY_TIMEOUT", "SSL_NOT_SUPPORTED"],
    ...["CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED"],
    ...["ECONNRESET", "EPIPE"],
  ];
  // Node's codes for a connection it couldn't open. Some also come from files, so only a
  // failed connect or lookup counts.
  const FROM_CONNECT = [
    ...["ENOENT", "EACCES", "ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"],
    ...["ENOTFOUND", "EAI_AGAIN"],
  ];

  type Spec =
    | { kind: "leaf"; code: unknown; syscall?: string }
    // Whatever its code, a fatal error means Postgres refused the connection or ended it.
    | { kind: "from Postgres"; code: string; severity: string }
    // One error for each address of a host, as Node gives it: the first one's code.
    | { kind: "each address"; tried: { code: string; syscall?: string }[] }
    | { kind: "not an error" };

  const sqlState = fc.oneof(
    fc.constantFrom("3D000", "28P01", "57P01", "57P03", "53300", "25P04", "42P01", "57014"),
    fc.string({ unit: fc.constantFrom(..."0123456789ABDFPS"), minLength: 5, maxLength: 5 }),
  );
  const fromPostgres = fc.record({
    kind: fc.constant("from Postgres" as const),
    code: sqlState,
    severity: fc.constantFrom("FATAL", "PANIC", "ERROR"),
  });
  const code = fc.oneof(
    { arbitrary: fc.constantFrom(...NO_CONNECTION, ...FROM_CONNECT), weight: 4 },
    { arbitrary: fc.constantFrom<unknown>("08006", "econnreset", 53300, undefined), weight: 3 },
    { arbitrary: sqlState, weight: 1 },
  );
  const syscall = fc.constantFrom("connect", "connect", "getaddrinfo", "open", "read", undefined);
  // The addresses of one host all fail while connecting, each in its own way.
  const eachAddress = fc
    .tuple(
      fc.array(fc.constantFrom(...FROM_CONNECT), { minLength: 1, maxLength: 4 }),
      fc.constantFrom("connect", "connect", "open"),
    )
    .map(([codes, call]) => ({
      kind: "each address" as const,
      tried: codes.map((each) => ({ code: each, syscall: call })),
    }));
  const spec: fc.Arbitrary<Spec> = fc.oneof(
    { arbitrary: fc.record({ kind: fc.constant("leaf" as const), code, syscall }), weight: 5 },
    { arbitrary: fromPostgres, weight: 3 },
    { arbitrary: eachAddress, weight: 2 },
    { arbitrary: fc.constant({ kind: "not an error" as const }), weight: 1 },
  );

  const failure = (code: unknown, syscall?: string) =>
    Object.assign(new Error(`connect ${String(code)} ${SECRET}:5432`), {
      ...(code !== undefined && { code }),
      ...(syscall && { syscall }),
    });
  function build(each: Spec): unknown {
    if (each.kind === "leaf") return failure(each.code, each.syscall);
    if (each.kind === "from Postgres") {
      return Object.assign(failure(each.code), { severity: each.severity });
    }
    if (each.kind === "not an error") return { code: "3D000", severity: "FATAL" };
    const tried = each.tried.map((address) => failure(address.code, address.syscall));
    return Object.assign(new AggregateError(tried), { code: tried[0]!.code });
  }
  const lost = (each: Spec): unknown => {
    if (each.kind === "not an error") return undefined;
    if (each.kind === "from Postgres") return each.severity === "ERROR" ? undefined : each.code;
    const [first] = each.kind === "leaf" ? [each] : each.tried;
    if (NO_CONNECTION.includes(first!.code as string)) return first!.code;
    const connecting = ["connect", "getaddrinfo"].includes(first!.syscall!);
    return typeof first!.code === "string" && connecting ? first!.code : undefined;
  };

  it("becomes a 503 exactly when no connection was made or it was lost, however deep it is wrapped, and is passed on unchanged otherwise (#978, #1134, #1167)", async () => {
    const thrown = fc.record({
      spec,
      wraps: fc.array(fc.constantFrom("Failed query", "read", `query on ${SECRET}`), {
        maxLength: 4,
      }),
      rejects: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(thrown, async ({ spec: root, wraps, rejects }) => {
        errors.length = 0;
        const error = wraps.reduce<unknown>(
          (cause, message) => new Error(message, { cause }),
          build(root),
        );
        const answer = answerOrRefuse(() => {
          if (rejects) return Promise.reject(error as Error);
          throw error;
        }, "The shop list is unavailable");
        const reached = lost(root);
        if (reached === undefined) {
          await expect(answer).rejects.toBe(error);
          expect(errors).toEqual([]);
          return;
        }
        const { response, late } = await answer;
        expect({ late, status: response.status }).toEqual({ late: false, status: 503 });
        expect(response.headers.get("Cache-Control")).toBe("no-store");
        expect(await response.json()).toEqual({
          ok: false,
          refusal: "unavailable",
          message: "The shop list is unavailable right now. Try again later.",
        });
        expect(errors).toEqual([
          `The shop list is unavailable: Postgres can't be reached (${String(reached)})`,
        ]);
      }),
      runs(500),
    );
  });
});
