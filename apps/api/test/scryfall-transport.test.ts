import dns from "node:dns";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import {
  createServer as createHttpServer,
  get as httpGet,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect as http2Connect } from "node:http2";
import { createServer as createHttpsServer, request as httpsRequest } from "node:https";
import {
  connect as tcpConnect,
  createServer as createTcpServer,
  Socket,
  type AddressInfo,
} from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createHttpClient, userAgent } from "@/lib/http-client";
import type { ScryfallPace } from "@/lib/http-client/scryfall-pace";
import type { ScryfallStandIn } from "@/lib/http-client/scryfall-transport";
import { countedPace } from "./fake-machine";
import { selfSigned } from "./self-signed";
import { temporaryFolder } from "./temporary-folder";

type Answer = (request: IncomingMessage, response: ServerResponse) => void;

interface Arrival {
  method: string;
  path: string;
  servername: string | false | null;
  host: string | undefined;
  userAgent: string | undefined;
  accept: string | undefined;
  acceptEncoding: string | undefined;
}

// A test's own Scryfall on this machine, over TLS with a certificate for Scryfall's
// hosts, answering each request with the next of `answers`. The client sends it the
// request it would send Scryfall; only the address and the trusted certificate change.
async function scryfallStandIn(answers: Answer[], tls = true) {
  const arrivals: Arrival[] = [];
  // When each request's head came in, on this process's clock.
  const times: number[] = [];
  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    times.push(performance.now());
    arrivals.push({
      method: request.method ?? "",
      path: request.url ?? "",
      servername: tls ? (request.socket as TLSSocket).servername : null,
      host: request.headers.host,
      userAgent: request.headers["user-agent"],
      accept: request.headers.accept,
      acceptEncoding: request.headers["accept-encoding"],
    });
    (answers.shift() ?? ((_request, unasked) => unasked.writeHead(500).end()))(request, response);
  };
  const { key, cert } = selfSigned("scryfall stand-in", ["*.scryfall.com", "*.scryfall.io"]);
  const server: Server = tls
    ? createHttpsServer({ key, cert }, onRequest)
    : createHttpServer(onRequest);
  const connections = { opened: 0 };
  server.on("connection", () => connections.opened++);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const standIn: ScryfallStandIn = { port: (server.address() as AddressInfo).port, ca: cert };
  return { standIn, arrivals, times, connections };
}

// A raw TCP server on this machine, closed when the test ends. `onConnection` gets each
// connection once it is in `sockets`.
async function tcpStandIn(onConnection: (socket: Socket, sockets: Set<Socket>) => void) {
  const sockets = new Set<Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    onConnection(socket, sockets);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((done) => server.close(done));
  });
  return { port: (server.address() as AddressInfo).port, sockets };
}

// A server that writes `head` when a request comes, and then nothing more, keeping the
// connection open: an answer that stops partway.
async function stoppingStandIn(head: string): Promise<ScryfallStandIn> {
  const { port } = await tcpStandIn((socket) => {
    socket.once("data", () => socket.write(head));
  });
  return { port };
}

// The transport's 10 seconds for a connection to open, 100 ms in this test.
function shortConnect() {
  const setTimeout = globalThis.setTimeout;
  const shortened = vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(((handler: () => void, ms?: number) =>
      setTimeout(handler, ms === 10_000 ? 100 : ms)) as typeof globalThis.setTimeout);
  onTestFinished(() => shortened.mockRestore());
}

// The transport's 300 seconds to wait, 100 ms in this test.
function shortWait() {
  const setTimeout = Socket.prototype.setTimeout;
  const shortened = vi.spyOn(Socket.prototype, "setTimeout").mockImplementation(function (
    this: Socket,
    ms: number,
    ...rest: [(() => void)?]
  ) {
    return setTimeout.call(this, ms === 300_000 ? 100 : ms, ...rest);
  });
  onTestFinished(() => shortened.mockRestore());
}

const sets = "https://api.scryfall.com/sets";
const json =
  (body: unknown): Answer =>
  (_request, response) =>
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));

describe("Scryfall's transport", () => {
  it("refuses a malformed Accept header before opening a connection, taking a turn or retrying", async () => {
    const scryfall = await scryfallStandIn([json({ object: "card" })]);
    const { pace, turns } = countedPace();
    const waits: number[] = [];
    const client = createHttpClient({
      scryfallStandIn: scryfall.standIn,
      scryfallPace: pace,
      sleep: async (ms) => void waits.push(ms),
    });

    const outcome = await client.getText(sets, "text/html\u007f").catch((error: unknown) => error);
    expect({
      outcome,
      waits,
      turns: turns.taken,
      connections: scryfall.connections.opened,
    }).toEqual({
      outcome: expect.objectContaining({ code: "ERR_INVALID_CHAR" }),
      waits: [],
      turns: 0,
      connections: 0,
    });

    const valid = "text/\u0080\u00ff;\tq=0.9";
    await expect(client.getText(sets, valid)).resolves.toBe('{"object":"card"}');
    expect(scryfall.arrivals.map((request) => request.accept)).toEqual([valid]);
    expect(turns.taken).toBe(1);
  });

  it("lets Fetch normalize Accept and checks the original value before following a redirect to Scryfall", async () => {
    const loopback = await scryfallStandIn(
      [
        json({ object: "card" }),
        (_request, response) => response.writeHead(302, { location: sets }).end(),
      ],
      false,
    );
    const { pace, turns } = countedPace();
    const waits: number[] = [];
    const client = createHttpClient({
      scryfallStandIn: loopback.standIn,
      scryfallPace: pace,
      sleep: async (ms) => void waits.push(ms),
    });
    const local = `http://127.0.0.1:${loopback.standIn.port}`;
    const accept = "\r\ntext/plain\r\n";

    await expect(client.getText(local, accept)).resolves.toBe('{"object":"card"}');
    await expect(client.getText(local, accept)).rejects.toHaveProperty("code", "ERR_INVALID_CHAR");
    expect(loopback.arrivals.map((request) => request.accept)).toEqual([
      "text/plain",
      "text/plain",
    ]);
    expect({ turns: turns.taken, waits }).toEqual({ turns: 0, waits: [] });
  });

  it("sends one request for a 421, in one turn, and the client stops there", async () => {
    const scryfall = await scryfallStandIn([(_request, response) => response.writeHead(421).end()]);
    const { pace, turns } = countedPace();
    const client = createHttpClient({ scryfallStandIn: scryfall.standIn, scryfallPace: pace });

    await expect(client.getJson(sets)).rejects.toThrow(`${sets}: HTTP 421`);

    expect(scryfall.arrivals).toHaveLength(1);
    expect(turns.taken).toBe(1);
  });

  it("sends Scryfall's host name, our User-Agent and Accept header, and asks for no encoding", async () => {
    const scryfall = await scryfallStandIn([json({ object: "card" })]);
    const client = createHttpClient({ scryfallStandIn: scryfall.standIn });

    expect(await client.getJson("https://api.scryfall.com/cards/named?exact=Opt")).toEqual({
      object: "card",
    });

    expect(scryfall.arrivals).toEqual([
      {
        method: "GET",
        path: "/cards/named?exact=Opt",
        servername: "api.scryfall.com",
        host: `api.scryfall.com:${scryfall.standIn.port}`,
        userAgent,
        accept: "application/json",
        acceptEncoding: "identity",
      },
    ]);
  });

  it("sends each redirect hop and each retry as a request of its own, in a turn of its own", async () => {
    const scryfall = await scryfallStandIn([
      (_request, response) =>
        response.writeHead(302, { location: "https://data.scryfall.io/sets?page=2" }).end(),
      (_request, response) => response.writeHead(503).end(),
      json({ ok: true }),
    ]);
    const { pace, turns } = countedPace();
    const waited: number[] = [];
    const client = createHttpClient({
      scryfallStandIn: scryfall.standIn,
      scryfallPace: pace,
      sleep: async (ms) => void waited.push(ms),
    });

    expect(await client.getJson(sets)).toEqual({ ok: true });

    expect(scryfall.arrivals.map(({ servername, path }) => [servername, path])).toEqual([
      ["api.scryfall.com", "/sets"],
      ["data.scryfall.io", "/sets?page=2"],
      ["data.scryfall.io", "/sets?page=2"],
    ]);
    expect(turns.taken).toBe(3);
    expect(waited).toEqual([1000]);
  });

  // A request on an open connection goes out at once, in its turn; one on a new
  // connection waits for it to open, and may reach Scryfall late.
  it("keeps its connection open for the next request", async () => {
    const scryfall = await scryfallStandIn([json({ n: 1 }), json({ n: 2 }), json({ n: 3 })]);
    const client = createHttpClient({ scryfallStandIn: scryfall.standIn });

    for (const n of [1, 2, 3]) expect(await client.getJson(`${sets}?n=${n}`)).toEqual({ n });

    expect(scryfall.arrivals).toHaveLength(3);
    expect(scryfall.connections.opened).toBe(1);
  });

  it("saves a download as it streams in", async () => {
    const file = Buffer.alloc(3 * 1024 * 1024, "lcb");
    const scryfall = await scryfallStandIn([
      (_request, response) => {
        response.writeHead(200, { "content-type": "application/gzip" });
        for (let at = 0; at < file.length; at += 64 * 1024) {
          response.write(file.subarray(at, at + 64 * 1024));
        }
        response.end();
      },
    ]);
    const dir = temporaryFolder("lcb-transport-");
    await createHttpClient({ scryfallStandIn: scryfall.standIn }).download(
      "https://data.scryfall.io/default-cards/x.jsonl.gz",
      join(dir, "x.jsonl.gz"),
      { bytes: file.length },
    );
    expect((await readFile(join(dir, "x.jsonl.gz"))).equals(file)).toBe(true);
  });

  it("sends to http:// as it was given", async () => {
    const scryfall = await scryfallStandIn([json({ ok: true })], false);
    const client = createHttpClient({ scryfallStandIn: scryfall.standIn });

    expect(await client.getJson("http://api.scryfall.com/sets")).toEqual({ ok: true });

    expect(scryfall.arrivals.map(({ path, host }) => [path, host])).toEqual([
      ["/sets", `api.scryfall.com:${scryfall.standIn.port}`],
    ]);
  });

  it("keeps an encoded answer's status, so a 429 still holds every process, and fails its body when read", async () => {
    const gzipped =
      (status: number, headers: Record<string, string> = {}): Answer =>
      (_request, response) =>
        response.writeHead(status, { "content-encoding": "gzip", ...headers }).end(gzipSync("{}"));
    const scryfall = await scryfallStandIn([gzipped(429, { "retry-after": "45" }), gzipped(200)]);
    const { pace, turns, pauses } = countedPace();
    const waited: number[] = [];
    const client = createHttpClient({
      scryfallStandIn: scryfall.standIn,
      scryfallPace: pace,
      sleep: async (ms) => void waited.push(ms),
    });

    await expect(client.getText(sets)).rejects.toThrow("answered in gzip, which was not asked for");

    expect(pauses).toEqual([45_000]);
    expect(waited).toEqual([45_000]);
    expect(turns.taken).toBe(2);
    expect(scryfall.arrivals).toHaveLength(2);
  });

  it("fails a body that stops coming, even one its server would end by closing", async () => {
    shortWait();
    const closes = await stoppingStandIn(
      'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"partial":1}',
    );
    const chunked = await stoppingStandIn(
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n",
    );
    const nothing = await stoppingStandIn("");

    await expect(
      createHttpClient({ scryfallStandIn: closes }).getJson("http://api.scryfall.com/sets"),
    ).rejects.toThrow("no answer for 300 seconds");
    await expect(
      createHttpClient({ scryfallStandIn: chunked }).getText("http://api.scryfall.com/sets"),
    ).rejects.toThrow("no answer for 300 seconds");
    await expect(
      createHttpClient({ scryfallStandIn: nothing, maxRetries: 0 }).getText(
        "http://api.scryfall.com/sets",
      ),
    ).rejects.toThrow(
      "http://api.scryfall.com/sets: gave up after 1 try (no answer for 300 seconds)",
    );
  });

  it("limits the wait for a reply on an interactive client", async () => {
    const client = createHttpClient({
      scryfallStandIn: await stoppingStandIn(""),
      scryfallTimeoutMs: 100,
      maxRetries: 0,
    });
    await expect(client.getText("http://api.scryfall.com/sets")).rejects.toThrow(
      "no answer for 0.1 seconds",
    );
  });

  // The 300 seconds are for the answer: a request can wait longer for its turn.
  it("waits for its turn longer than for an answer, and still sends", async () => {
    shortWait();
    const { standIn, arrivals } = await scryfallStandIn([json({ ok: true })]);
    const pace: ScryfallPace = {
      send: async (request) => {
        await delay(300);
        return request();
      },
      pause: async () => {},
    };
    const client = createHttpClient({
      scryfallStandIn: standIn,
      scryfallPace: pace,
      maxRetries: 0,
    });

    expect(await client.getJson(sets)).toEqual({ ok: true });
    expect(arrivals).toHaveLength(1);
  });

  // A connection opens before its request's turn, which nothing sent takes no part of.
  it("gives up on a connection that doesn't open in 10 seconds, before taking a turn", async () => {
    shortConnect();
    const silent = await stoppingStandIn("");
    const { pace, turns } = countedPace();
    const advance = vi.fn();

    await expect(
      createHttpClient({
        scryfallStandIn: silent,
        scryfallPace: pace,
        beforeScryfallConnect: async () => advance,
        maxRetries: 0,
      }).getJson(sets),
    ).rejects.toThrow(`${sets}: gave up after 1 try (no connection in 10 seconds)`);
    expect(turns.taken).toBe(0);
    expect(advance).toHaveBeenCalledOnce();
  });

  it("fails a request that closes with no answer, as after a 101", async () => {
    const switches = await stoppingStandIn(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: h2c\r\nConnection: Upgrade\r\n\r\n",
    );
    const { pace, turns } = countedPace();

    await expect(
      createHttpClient({ scryfallStandIn: switches, scryfallPace: pace, maxRetries: 0 }).getText(
        "http://api.scryfall.com/sets",
      ),
    ).rejects.toThrow("http://api.scryfall.com/sets: gave up after 1 try (closed with no answer)");
    expect(turns.taken).toBe(1);
  });

  // Written then, on a new connection, it would go out as late as the connection took.
  it("sends nothing on a connection that closed before its turn, and tries again", async () => {
    const { key, cert } = selfSigned("scryfall stand-in", ["*.scryfall.com", "*.scryfall.io"]);
    const arrivals: string[] = [];
    const server = createHttpsServer({ key, cert }, (request, response) => {
      arrivals.push(request.url ?? "");
      json({ ok: true })(request, response);
    });
    // The server closes the first connection once it is open, and the first turn comes
    // once the client has seen it close. The client can be ready for its turn before the
    // server has accepted the connection.
    const firstClosed = new Promise<unknown>((close) => {
      server.once("connection", (socket: Socket) => socket.once("close", close));
    });
    server.once("secureConnection", (socket: TLSSocket) => socket.destroy());
    const connections = { opened: 0 };
    server.on("connection", () => connections.opened++);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(async () => {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    });
    const turns = { taken: 0 };
    const pace: ScryfallPace = {
      send: async (request) => {
        if (turns.taken++ === 0) await firstClosed.then(() => delay(100));
        return request();
      },
      pause: async () => {},
    };
    const waited: number[] = [];
    const client = createHttpClient({
      scryfallStandIn: { port: (server.address() as AddressInfo).port, ca: cert },
      scryfallPace: pace,
      sleep: async (ms) => void waited.push(ms),
    });

    expect(await client.getJson(sets)).toEqual({ ok: true });

    expect(arrivals).toEqual(["/sets"]);
    expect(connections.opened).toBe(2);
    expect(turns.taken).toBe(2);
    expect(waited).toEqual([1000]);
  });

  // A server can answer a connection left idle, with a 408, before any request comes.
  it("sends nothing on a connection answered before its turn, and tries again", async () => {
    const arrivals: string[] = [];
    const { promise: firstClosed, resolve: close } = Promise.withResolvers<unknown>();
    const { port, sockets } = await tcpStandIn((socket, { size }) => {
      if (size === 1) {
        socket.once("close", close);
        const idle =
          "HTTP/1.1 408 Request Timeout\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        setTimeout(() => socket.end(idle), 50);
        return;
      }
      socket.once("data", (data: Buffer) => {
        arrivals.push(data.toString().split("\r\n")[0]!);
        const ok = '{"ok":true}';
        socket.end(
          `HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: ${ok.length}\r\n\r\n${ok}`,
        );
      });
    });
    const turns = { taken: 0 };
    const pace: ScryfallPace = {
      send: async (request) => {
        if (turns.taken++ === 0) await firstClosed.then(() => delay(100));
        return request();
      },
      pause: async () => {},
    };
    const client = createHttpClient({
      scryfallStandIn: { port },
      scryfallPace: pace,
      sleep: async () => {},
    });

    expect(await client.getJson("http://api.scryfall.com/sets")).toEqual({ ok: true });

    expect(arrivals).toEqual(["GET /sets HTTP/1.1"]);
    expect(sockets.size).toBe(2);
    expect(turns.taken).toBe(2);
  });

  it("closes the connection of a request the pace fails to give a turn", async () => {
    let requests = 0;
    const { promise: closed, resolve: close } = Promise.withResolvers<unknown>();
    const { port } = await tcpStandIn((socket) => {
      socket.on("data", () => requests++);
      socket.once("close", close);
    });
    const pace: ScryfallPace = {
      send: () => Promise.reject(new Error("no turn")),
      pause: async () => {},
    };
    const advance = vi.fn();
    const client = createHttpClient({
      scryfallStandIn: { port },
      scryfallPace: pace,
      beforeScryfallConnect: async () => advance,
    });

    await expect(client.getText("http://api.scryfall.com/sets")).rejects.toThrow("no turn");

    expect(await Promise.race([closed.then(() => "closed"), delay(2000, "still open")])).toBe(
      "closed",
    );
    expect(requests).toBe(0);
    expect(advance).toHaveBeenCalledOnce();
  });

  it("aborts an in-flight Scryfall request awaiting headers without retrying and preserves serialization for queued callers", async () => {
    const { promise: firstArrived, resolve: notifyFirstArrived } = Promise.withResolvers<void>();
    const { promise: firstClosed, resolve: notifyFirstClosed } = Promise.withResolvers<void>();
    const { promise: thirdArrived, resolve: notifyThirdArrived } = Promise.withResolvers<void>();
    const { promise: releaseThird, resolve: finishThird } = Promise.withResolvers<void>();
    let fourthSawThirdFinished = false;
    let thirdFinished = false;

    const scryfall = await scryfallStandIn([
      // 1: holds headers until aborted by caller
      (req) => {
        req.on("close", () => notifyFirstClosed());
        notifyFirstArrived();
      },
      // 2: immediately answers after 1 aborts
      (_req, res) => res.writeHead(200, { "Content-Type": "image/webp" }).end("ok-2"),
      // 3: holds until released so queued 4 can abort while 5 queues behind
      (_req, res) => {
        notifyThirdArrived();
        void releaseThird.then(() => {
          thirdFinished = true;
          res.writeHead(200, { "Content-Type": "image/webp" }).end("ok-3");
        });
      },
      // 4 (sent for request 5): must only arrive after request 3 has finished
      (_req, res) => {
        fourthSawThirdFinished = thirdFinished;
        res.writeHead(200, { "Content-Type": "image/webp" }).end("ok-5");
      },
    ]);
    const pace: ScryfallPace = { send: (fn) => fn(), pause: async () => {} };
    let released = 0;
    const client = createHttpClient({
      scryfallStandIn: scryfall.standIn,
      scryfallPace: pace,
      beforeScryfallConnect: async () => () => {
        released++;
      },
      sleep: async () => {},
    });

    // Part 1: abort while waiting for headers -> tears down socket, does NOT retry, unblocks next request
    const c1 = new AbortController();
    const p1 = client.getResponse(
      "https://cards.scryfall.io/art/first.webp",
      "image/webp",
      undefined,
      c1.signal,
    );
    await firstArrived;
    c1.abort();
    await expect(p1).rejects.toThrow();
    expect(await Promise.race([firstClosed.then(() => "closed"), delay(2000, "still open")])).toBe(
      "closed",
    );
    expect(released).toBe(1);

    const r2 = await client.getResponse("https://cards.scryfall.io/art/second.webp", "image/webp");
    expect(await r2.text()).toBe("ok-2");
    expect(scryfall.arrivals.map((a) => a.path)).toEqual(["/art/first.webp", "/art/second.webp"]);

    // Part 2: aborting a queued request rejects it immediately without breaking serialization between A and C
    const p3 = client.getResponse("https://cards.scryfall.io/art/third.webp", "image/webp");
    await thirdArrived;

    const c4 = new AbortController();
    const p4 = client.getResponse(
      "https://cards.scryfall.io/art/aborted-queued.webp",
      "image/webp",
      undefined,
      c4.signal,
    );
    const p5 = client.getResponse("https://cards.scryfall.io/art/fifth.webp", "image/webp");

    c4.abort();
    await expect(p4).rejects.toThrow();
    // Request 5 must still wait for request 3 (no overlap!)
    await delay(30);
    expect(scryfall.arrivals.map((a) => a.path)).toEqual([
      "/art/first.webp",
      "/art/second.webp",
      "/art/third.webp",
    ]);

    finishThird();
    expect(await (await p3).text()).toBe("ok-3");
    expect(await (await p5).text()).toBe("ok-5");
    expect(fourthSawThirdFinished).toBe(true);
    expect(scryfall.arrivals.map((a) => a.path)).toEqual([
      "/art/first.webp",
      "/art/second.webp",
      "/art/third.webp",
      "/art/fifth.webp",
    ]);
  });
});

// vitest.config.ts sets REFUSE_SCRYFALL for every test, and loads test/refuse-scryfall.ts
// in every worker. These in-process checks verify nothing reaches Scryfall
// or MTGJSON without a fake network or stand-in server.
describe("a test that forgot its fake network", () => {
  const REFUSES = Symbol.for("localcardboard.refuses-scryfall");
  const REFUSAL = "Not sent: no test sends to Scryfall (apps/api/test/refuse-scryfall.ts)";
  const MTGJSON_REFUSAL = "Not sent: no test sends to MTGJSON (apps/api/test/refuse-scryfall.ts)";
  const MOXFIELD_REFUSAL = "Not sent: no test sends to Moxfield (apps/api/test/refuse-scryfall.ts)";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function connections() {
    const tried: unknown[] = [];
    vi.spyOn(Socket.prototype, "connect").mockImplementation(function (...args: unknown[]) {
      tried.push(args[0]);
      throw new Error("tried to connect");
    });
    return tried;
  }

  it("fails the client's own fetch to Scryfall without opening a socket", async () => {
    expect(REFUSES in globalThis.fetch).toBe(true);
    const tried = connections();
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const fake = vi.fn(fetch);

    await expect(createHttpClient({ fetch: fake, maxRetries: 0 }).getJson(sets)).rejects.toThrow(
      `${sets}: gave up after 1 try (${REFUSAL})`,
    );

    expect(fake).toHaveBeenCalledOnce();
    expect(tried).toEqual([]);
    expect(said).toHaveBeenCalled();
  });

  it("fails Node network and DNS calls to Scryfall, MTGJSON and Moxfield hosts while leaving localhost alone", async () => {
    expect(REFUSES in dns.lookup).toBe(true);
    expect(REFUSES in dns.promises.lookup).toBe(true);
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const failure = (emitter: { on(event: "error", listener: (error: Error) => void): unknown }) =>
      new Promise<string>((done) => emitter.on("error", (error) => done(error.message)));

    const scryfallSockets = [
      httpsRequest("https://api.scryfall.com:9/sets").end(),
      httpGet("http://scryfall.com:9/"),
      tcpConnect(9, "data.scryfall.io"),
      tlsConnect({ host: "cards.scryfall.io", port: 9, servername: "cards.scryfall.io" }),
      http2Connect("https://API.Scryfall.com.:9"),
    ];
    expect(await Promise.all(scryfallSockets.map(failure))).toEqual(
      Array(scryfallSockets.length).fill(REFUSAL),
    );
    for (const socket of scryfallSockets) socket.destroy();

    const mtgjsonReq = httpsRequest("https://mtgjson.com:9/api/v5/Meta.json").end();
    expect(await failure(mtgjsonReq)).toBe(MTGJSON_REFUSAL);
    mtgjsonReq.destroy();
    const moxfieldReq = httpsRequest("https://API2.Moxfield.com.:9/v3/decks/all/x").end();
    expect(await failure(moxfieldReq)).toBe(MOXFIELD_REFUSAL);
    moxfieldReq.destroy();

    await expect(dns.promises.lookup("api.scryfall.com")).rejects.toThrow(REFUSAL);
    await expect(promisify(dns.lookup)("data.scryfall.io")).rejects.toThrow(REFUSAL);
    await expect(dns.promises.lookup("mtgjson.com")).rejects.toThrow(MTGJSON_REFUSAL);
    await expect(promisify(dns.lookup)("moxfield.com")).rejects.toThrow(MOXFIELD_REFUSAL);
    expect(await promisify(dns.lookup)("localhost", { family: 4 })).toEqual({
      address: "127.0.0.1",
      family: 4,
    });
    expect(said).toHaveBeenCalled();
  });
});
