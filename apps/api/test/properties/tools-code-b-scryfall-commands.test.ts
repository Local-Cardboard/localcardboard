import { once } from "node:events";
import { createServer, validateHeaderValue, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as httpClient from "@/lib/http-client";
import { runs } from "./runs";

const { createHttpClient } = httpClient;
const ADDRESS = "http://api.scryfall.com/cards/search?q=t%3Aelf";

let server: Server;
let port: number;
let answer: { status: number; body: string };
let arrived: (string | undefined)[];
let turns: number;
let waits: number;

beforeAll(async () => {
  server = createServer((request, response) => {
    arrived.push(request.headers.accept);
    response.writeHead(answer.status, { "Content-Type": "application/json; charset=utf-8" });
    response.end(answer.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  ({ port } = server.address() as AddressInfo);
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
});

beforeEach(() => {
  answer = { status: 200, body: "{}" };
  [arrived, turns, waits] = [[], 0, 0];
});

/** The real client, sending to a server on this machine and counting its turns and waits. */
const standInClient = () =>
  createHttpClient({
    scryfallStandIn: { port },
    scryfallPace: {
      send(request) {
        turns++;
        return request();
      },
      pause: () => Promise.resolve(),
    },
    sleep() {
      waits++;
      return Promise.resolve();
    },
  });

const argv = process.argv;
let imports = 0;

afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
});

/** Runs a command as npm run does, on a client of the test's, and reads what it printed. */
async function run(tool: string, args: string[], client: httpClient.HttpClient) {
  const printed = { stdout: "", stderr: "" };
  const spies = [
    vi.spyOn(httpClient, "createHttpClient").mockReturnValue(client),
    vi.spyOn(process.stdout, "write").mockImplementation((text) => {
      printed.stdout += String(text);
      return true;
    }),
    vi.spyOn(console, "log").mockImplementation((line) => void (printed.stdout += `${line}\n`)),
    vi.spyOn(console, "error").mockImplementation((line) => void (printed.stderr += `${line}\n`)),
    vi.spyOn(process, "exit").mockImplementation((code) => {
      process.exitCode = code;
      return undefined as never;
    }),
  ];
  const before = process.exitCode;
  process.exitCode = undefined;
  process.argv = [argv[0]!, tool, ...args];
  try {
    // A command runs as it is imported, so each run imports a copy of its own.
    await import(new URL(`../../src/tools/${tool}.ts?run=${++imports}`, import.meta.url).href);
    return { ...printed, exitCode: process.exitCode ?? 0 };
  } finally {
    process.exitCode = before;
    process.argv = argv;
    for (const spy of spies) spy.mockRestore();
  }
}

// What node:http, which sends the request, says about a header's value.
function sendable(value: string): boolean {
  try {
    validateHeaderValue("Accept", value);
    return true;
  } catch {
    return false;
  }
}

const EDGES = [
  "\n",
  "\r",
  "\t",
  "\0",
  "\x1f",
  " ",
  "~",
  "\x7f",
  "\x80",
  "\xff",
  "\u0100",
  "🃏",
  "é",
];
const accept = fc
  .array(
    fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom("*/*", "application/json", ";q=0.8", ", ") },
      { weight: 1, arbitrary: fc.constantFrom(...EDGES) },
      { weight: 1, arbitrary: fc.nat(0x120).map((n) => String.fromCodePoint(n)) },
    ),
    { maxLength: 5 },
  )
  .map((parts) => parts.join(""));
const EDGE_EXAMPLES = ["", "text/plain\nX: y", ...EDGES].map((text): [string] => [text]);

describe("an Accept header", { timeout: 60_000 }, () => {
  // Bug: one that node:http can't send took four tries and seven seconds (#800).
  it("is refused by the client, before a turn, a request or a wait, when Node can't send it", async () => {
    const methods = fc.constantFrom("getText", "getResponse", "getBytes");
    await fc.assert(
      fc.asyncProperty(accept, methods, async (value, method) => {
        [arrived, turns, waits] = [[], 0, 0];
        const sent = await standInClient()
          [method](ADDRESS, value)
          .then(
            () => true,
            () => false,
          );
        expect({ sent, requests: arrived.length, turns, waits }).toEqual(
          sendable(value)
            ? { sent: true, requests: 1, turns: 1, waits: 0 }
            : { sent: false, requests: 0, turns: 0, waits: 0 },
        );
      }),
      { ...runs(120), examples: EDGE_EXAMPLES.map(([text]) => [text, "getText"]) },
    );
  });

  it("is refused by scryfall:get, which names its first unsendable character, or sent as typed", async () => {
    await fc.assert(
      fc.asyncProperty(accept, async (value) => {
        [arrived, turns] = [[], 0];
        const { stderr, exitCode } = await run(
          "scryfall-get",
          [`--accept=${value}`, ADDRESS],
          standInClient(),
        );
        const bad = [...value].find((character) => !sendable(character));
        if (bad === undefined) {
          expect(exitCode, stderr).toBe(0);
          // A server reads a header without the spaces and tabs around it.
          expect(arrived).toEqual([value.replace(/^[ \t]+|[ \t]+$/g, "")]);
        } else {
          expect({ exitCode, arrived, turns }).toEqual({ exitCode: 1, arrived: [], turns: 0 });
          expect(stderr).toMatch(/^scryfall:get: --accept /);
          const code = bad.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
          expect(stderr).toMatch(new RegExp(`U\\+${code}$`, "m"));
        }
      }),
      { ...runs(50), examples: EDGE_EXAMPLES },
    );
  });
});

describe("npm run scryfall:get", { timeout: 60_000 }, () => {
  // Bug: Scryfall's explanation of a 404 was thrown away (#841).
  it("prints Scryfall's whole answer, on stderr with the address when it is a 404", async () => {
    const body = fc.oneof(
      fc.constantFrom("", "\n", '{"object":"error","details":"No card found"}', "100% %s"),
      fc.string({ unit: "grapheme", maxLength: 40 }),
      fc
        .record({ object: fc.constant("error"), details: fc.string() })
        .map((e) => JSON.stringify(e, null, 2)),
      // More than one read of a socket or a pipe holds.
      fc.integer({ min: 60_000, max: 200_000 }).map((size) => `${"é".repeat(size / 2)}\n`),
    );
    await fc.assert(
      fc.asyncProperty(body, fc.constantFrom(200, 404), async (text, status) => {
        [arrived, turns, waits] = [[], 0, 0];
        answer = { status, body: text };
        const result = await run("scryfall-get", [ADDRESS], standInClient());
        const error = `scryfall:get: ${ADDRESS}: HTTP 404\n${text && `${text}\n`}`;
        expect(result).toEqual(
          status === 200
            ? { stdout: text, stderr: "", exitCode: 0 }
            : { stdout: "", stderr: error, exitCode: 1 },
        );
        expect({ requests: arrived.length, turns, waits }).toEqual({
          requests: 1,
          turns: 1,
          waits: 0,
        });
      }),
      { ...runs(40), examples: [['{"details":"No card found"}', 404]] },
    );
  });
});

describe("npm run scryfall:search -- --names", { timeout: 60_000 }, () => {
  const PAGE = 5;

  /** Scryfall's pages of a search that finds this many cards. */
  function pages(total: number) {
    const asked: number[] = [];
    const fetch = (input: string | URL | Request) => {
      const page = Number(new URL(String(input)).searchParams.get("page") ?? 1);
      asked.push(page);
      const numbers = Array.from({ length: total }, (_, n) => n + 1);
      const data = numbers.slice((page - 1) * PAGE, page * PAGE).map((n) => ({
        ...{ id: `id-${n}`, name: `Card ${n}`, set: "tst", collector_number: `${n}` },
        ...{ released_at: "2026-01-01", lang: "en" },
      }));
      const has_more = page * PAGE < total;
      return Promise.resolve(Response.json({ object: "list", total_cards: total, has_more, data }));
    };
    return { asked, client: createHttpClient({ fetch }) };
  }

  // Bug: "--names abc" printed no names and no reason (LOC-56).
  it("prints as many names as the whole number asks for, or refuses before sending", async () => {
    const total = fc.integer({ min: 1, max: 12 });
    const words = ["all", "ALL", "abc", "", " ", "-1", "+3", "1.0", "2.5", "1e3", "0x5", "NaN"];
    const names = fc.oneof(
      fc.nat(14).map(String),
      fc.tuple(fc.nat(14), fc.constantFrom("0", "00")).map(([n, zeros]) => zeros + n),
      fc.constantFrom(...words, "Infinity", "3 ", "٣", "1,000", "9".repeat(400)),
      fc.string({ maxLength: 4 }),
    );
    await fc.assert(
      fc.asyncProperty(names, total, async (typed, found) => {
        const { asked, client } = pages(found);
        const result = await run("scryfall-search", [`--names=${typed}`, "t:elf"], client);
        const digits = [...typed];
        const isNumber = digits.length > 0 && digits.every((digit) => "0123456789".includes(digit));
        if (typed !== "all" && !isNumber) {
          expect({ ...result, asked }).toEqual({
            stdout: "",
            stderr: `scryfall:search: --names takes a whole number from 0, or all, not ${typed}\n`,
            exitCode: 1,
            asked: [],
          });
          return;
        }
        // Long division in one's head: the digits' value, held at the number of cards.
        const wanted =
          typed === "all"
            ? found
            : digits.reduce((n, digit) => Math.min(found, n * 10 + Number(digit)), 0);
        const printed = result.stdout.split("\n").filter((line) => line.startsWith("  Card "));
        expect(result.exitCode, result.stderr).toBe(0);
        expect(printed).toEqual(Array.from({ length: wanted }, (_, n) => `  Card ${n + 1}`));
        expect(result.stdout).toContain(`  ${found} card`);
        expect(asked.length).toBe(Math.max(1, Math.ceil(wanted / PAGE)));
      }),
      {
        ...runs(70),
        examples: [
          ["abc", 3],
          ["0", 3],
          ["007", 12],
          ["1e3", 3],
          ["5", 5],
        ],
      },
    );
  });
});
