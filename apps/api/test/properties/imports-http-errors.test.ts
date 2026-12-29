// Why a request failed, down to the system's own reason, reaches the message a person reads.
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { createServer as createTlsServer } from "node:tls";
import fc from "fast-check";
import { describe, expect, it, onTestFinished } from "vitest";
import { errorMessage } from "@/lib/error-message";
import { createHttpClient } from "@/lib/http-client";
import { selfSigned } from "../self-signed";
import { runs } from "./runs";

interface Failure {
  // An AggregateError holds others, as when every address of a host refuses.
  members?: Failure[];
  // An error's own message may be empty, as those of Node's AggregateErrors are.
  silent: boolean;
  cause?: Failure | "text" | "object" | "the first";
}

const { failure } = fc.letrec<{ failure: Failure }>((tie) => ({
  failure: fc.record(
    {
      silent: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
      members: fc.array(tie("failure"), { maxLength: 4, depthIdentifier: "failure" }),
      cause: fc.oneof(
        { maxDepth: 5, depthIdentifier: "failure" },
        fc.constantFrom("text" as const, "object" as const, "the first" as const),
        { arbitrary: tie("failure"), weight: 4 },
      ),
    },
    { requiredKeys: ["silent"] },
  ),
}));

// Builds the error, and lists every message in it in the order a person should read them:
// an error's own, then its members', then its cause's.
function build(failure: Failure, said: string[], first?: Error): Error {
  const message = failure.silent ? "" : `reason ${said.length}`;
  if (message) said.push(message);
  const error = failure.members ? new AggregateError([], message) : new Error(message);
  const root = first ?? error;
  const members = failure.members?.map((each) => build(each, said, root));
  if (error instanceof AggregateError) error.errors.push(...members!);
  const { cause } = failure;
  if (cause === "text") error.cause = "a text";
  else if (cause === "object") error.cause = { code: 1 };
  else if (cause === "the first") error.cause = root;
  else if (cause) error.cause = build(cause, said, root);
  return error;
}

describe("an error's message", () => {
  // Node's fetch says only "fetch failed", and kept why in its cause (#727).
  it("gives every reason in the error, its causes and each address that refused, in order", async () => {
    const seen = { several: 0, runs: 0 };
    fc.assert(
      fc.property(failure, (each) => {
        const said: string[] = [];
        const error = build(each, said);
        const shown = errorMessage(error);
        expect(shown.match(/reason \d+/g) ?? []).toEqual(said);
        // Only punctuation is left once the reasons are taken out, with no empty address.
        const marks = shown.replace(/reason \d+/g, "|");
        expect(marks).toMatch(/^[:; |]*$/);
        expect(marks).not.toMatch(/^;|; ?(;|$)/);
        seen.runs++;
        if (said.length > 1) seen.several++;
      }),
      {
        ...runs(500),
        examples: [
          [{ silent: false, cause: { silent: false } }],
          [{ silent: false, cause: { silent: true, members: [{ silent: false }] } }],
          [{ silent: false, members: [] }],
          [{ silent: false, cause: "the first" }],
        ],
      },
    );
    expect(seen.several).toBeGreaterThan(seen.runs / 10);
  });

  it("joins a chain of causes with colons, and the addresses of a host with semicolons", () => {
    const reason = fc.string({ minLength: 1 });
    fc.assert(
      fc.property(fc.array(reason), reason, fc.array(reason), (chain, last, addresses) => {
        const refused = new AggregateError(addresses.map((each) => new Error(each)));
        const end = addresses.length > 0 ? refused : new Error(last);
        const error = chain.reduceRight<Error>((cause, each) => new Error(each, { cause }), end);
        const ending = addresses.length > 0 ? addresses.join("; ") : last;
        expect(errorMessage(error)).toBe([...chain, ending].join(": "));
      }),
      runs(200),
    );
  });
});

// A server on this machine for each way a connection fails before any answer.
async function failingPorts() {
  const { key, cert } = selfSigned("scryfall stand-in", ["*.scryfall.com", "*.scryfall.io"]);
  const resets = createServer((socket) => {
    socket.on("error", () => {});
    socket.once("data", () => socket.resetAndDestroy());
  });
  const closes = createServer((socket) => socket.once("data", () => socket.destroy()));
  const untrusted = createTlsServer({ key, cert });
  untrusted.on("tlsClientError", () => {});
  const closed = createServer();
  const servers = { resets, closes, untrusted, closed };
  for (const server of Object.values(servers)) {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  const ports = Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [name, (server.address() as AddressInfo).port]),
  ) as Record<keyof typeof servers, number>;
  closed.close();
  onTestFinished(() => {
    for (const server of [resets, closes, untrusted]) server.close();
  });
  return ports;
}

const REASONS = {
  closed: (port: number) => `connect ECONNREFUSED 127.0.0.1:${port}`,
  resets: () => /ECONNRESET/,
  closes: () => /other side closed|socket hang up/,
  untrusted: () => /self-signed certificate/,
} as const;

describe("a request that fails before any answer", () => {
  it("says the system's reason after its last try, over fetch and to Scryfall alike", async () => {
    const ports = await failingPorts();
    const ways = fc.constantFrom(...(Object.keys(REASONS) as (keyof typeof REASONS)[]));
    await fc.assert(
      fc.asyncProperty(ways, fc.boolean(), fc.nat(2), async (way, toScryfall, maxRetries) => {
        const port = ports[way];
        const scheme = way === "untrusted" ? "https" : "http";
        const network = toScryfall ? { scryfallStandIn: { port } } : {};
        const client = createHttpClient({ ...network, maxRetries, sleep: async () => {} });
        const url = toScryfall
          ? `${scheme}://api.scryfall.com/sets`
          : `${scheme}://127.0.0.1:${port}/sets`;
        const tries = maxRetries === 0 ? "1 try" : `${maxRetries + 1} tries`;
        const failed = client.getJson(url);
        await expect(failed).rejects.toThrow(`${url}: gave up after ${tries} (`);
        await expect(failed).rejects.toThrow(REASONS[way](port));
      }),
      {
        ...runs(40),
        examples: [
          ["closed", true, 0],
          ["closed", false, 0],
        ],
      },
    );
  });
});
