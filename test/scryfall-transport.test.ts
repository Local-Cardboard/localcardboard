import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import {
  connect as tcpConnect,
  createServer as createTcpServer,
  Socket,
  type AddressInfo,
} from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { TLSSocket } from "node:tls";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createHttpClient, userAgent } from "@/lib/http-client";
import {
  createScryfallPace,
  SCRYFALL_GAP_MS,
  type ScryfallPace,
} from "@/lib/http-client/scryfall-pace";
import type { ScryfallStandIn } from "@/lib/http-client/scryfall-transport";
import { runCommand } from "./command";
import { paceFolder } from "./fake-machine";
import { refusedPort } from "./moxfield-server";
import { selfSigned } from "./self-signed";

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

// A relay in front of a stand-in that holds the first bytes of its nth connection, the
// client's TLS hello, for `slowMs[n - 1]` before passing them on: a connection slow to
// open, as after a lost packet or a slow DNS answer.
async function slowRelay(to: ScryfallStandIn, slowMs: number[]): Promise<ScryfallStandIn> {
  const sockets = new Set<Socket>();
  let opened = 0;
  const relay = createTcpServer((socket) => {
    const slow = slowMs[opened++] ?? 0;
    const upstream = tcpConnect(to.port, "127.0.0.1");
    for (const end of [socket, upstream]) {
      sockets.add(end);
      end.on("error", () => {});
      end.on("close", () => (end === socket ? upstream : socket).destroy());
    }
    socket.pause();
    upstream.pipe(socket);
    setTimeout(() => socket.pipe(upstream), slow);
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((done) => relay.close(done));
  });
  return { port: (relay.address() as AddressInfo).port, ca: to.ca };
}

// A server that writes `head` when a request comes, and then nothing more, keeping the
// connection open: an answer that stops partway.
async function stoppingStandIn(head: string): Promise<ScryfallStandIn> {
  const sockets = new Set<Socket>();
  const server = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("data", () => socket.write(head));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((done) => server.close(done));
  });
  return { port: (server.address() as AddressInfo).port };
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

// A pace that counts the turns taken and sends at once, and keeps the pauses asked for.
function countedPace() {
  const turns = { taken: 0 };
  const pauses: number[] = [];
  const pace: ScryfallPace = {
    send: (request) => {
      turns.taken++;
      return request();
    },
    pause: async (ms) => void pauses.push(ms),
  };
  return { pace, turns, pauses };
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

  it("makes the command-test fake refuse the same malformed request headers as Node", async () => {
    const ran = await runCommand("test/probe-scryfall-headers.ts", [], { downloads: {} });

    expect(ran).toEqual({
      status: 0,
      stderr: "",
      stdout:
        "refused ERR_INVALID_CHAR\nrefused ERR_INVALID_HTTP_TOKEN\nanswered 200\nanswered 200\n",
    });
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

  // The machine's turns keep calls to the transport more than 1,200 ms apart; a request
  // must reach Scryfall more than a second after the one before it too (LOC-191).
  it(
    "sends each request in its turn however long its connection takes to open",
    { timeout: 20_000 },
    async () => {
      const scryfall = await scryfallStandIn([json({ n: 1 }), json({ n: 2 }), json({ n: 3 })]);
      const client = createHttpClient({
        scryfallStandIn: await slowRelay(scryfall.standIn, [1000]),
        scryfallPace: createScryfallPace({ dir: await paceFolder() }),
      });

      for (const n of [1, 2, 3]) expect(await client.getJson(`${sets}?n=${n}`)).toEqual({ n });

      const gaps = scryfall.times.slice(1).map((at, index) => at - scryfall.times[index]!);
      expect(gaps).toHaveLength(2);
      for (const gap of gaps) expect(gap).toBeGreaterThan(SCRYFALL_GAP_MS);
    },
  );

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
    const dir = await mkdtemp(join(tmpdir(), "lcb-transport-"));
    try {
      await createHttpClient({ scryfallStandIn: scryfall.standIn }).download(
        "https://data.scryfall.io/default-cards/x.jsonl.gz",
        join(dir, "x.jsonl.gz"),
        { bytes: file.length },
      );
      expect((await readFile(join(dir, "x.jsonl.gz"))).equals(file)).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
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

    await expect(
      createHttpClient({ scryfallStandIn: silent, scryfallPace: pace, maxRetries: 0 }).getJson(
        sets,
      ),
    ).rejects.toThrow(`${sets}: gave up after 1 try (no connection in 10 seconds)`);
    expect(turns.taken).toBe(0);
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

  it("says why a connection failed, before taking a turn, and sends it no second time", async () => {
    const port = await refusedPort();
    const { pace, turns } = countedPace();
    const client = createHttpClient({
      scryfallStandIn: { port },
      scryfallPace: pace,
      maxRetries: 0,
    });

    await expect(client.getJson(sets)).rejects.toThrow(
      `${sets}: gave up after 1 try (connect ECONNREFUSED 127.0.0.1:${port})`,
    );
    expect(turns.taken).toBe(0);
  });

  // The connection opens before the turn, and waits for it with no process kept running.
  it(
    "lets a command end whose turn never comes, and keeps one running that waits for its turn",
    { timeout: 30_000 },
    async () => {
      const command = (...args: string[]) =>
        promisify(execFile)(
          resolve("node_modules/.bin/tsx"),
          [resolve("test/scryfall-waiting-command.ts"), ...args],
          { timeout: 10_000 },
        ).then(
          ({ stdout }) => stdout,
          (failure: { killed?: boolean; stderr?: string }) =>
            failure.killed ? "still running after 10 seconds" : String(failure.stderr),
        );

      expect(await command("failing")).toBe("1 connection; the pace failed\n");
      expect(await command("real", await paceFolder())).toBe("1 connection; answered\n");
    },
  );

  // Written then, on a new connection, it would go out as late as the connection took.
  it("sends nothing on a connection that closed before its turn, and tries again", async () => {
    const { key, cert } = selfSigned("scryfall stand-in", ["*.scryfall.com", "*.scryfall.io"]);
    const arrivals: string[] = [];
    const server = createHttpsServer({ key, cert }, (request, response) => {
      arrivals.push(request.url ?? "");
      json({ ok: true })(request, response);
    });
    // The server closes the first connection once it is open, and the first turn comes
    // once the client has seen it close. The server's side opens after the client's, so
    // the turn waits for the connection under it, which comes first.
    let firstClosed!: Promise<unknown>;
    server.once("connection", (socket: Socket) => {
      firstClosed = once(socket, "close");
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
    const sockets = new Set<Socket>();
    let firstClosed!: Promise<unknown>;
    const server = createTcpServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      if (sockets.size === 1) {
        firstClosed = once(socket, "close");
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
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(async () => {
      for (const socket of sockets) socket.destroy();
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
    const client = createHttpClient({
      scryfallStandIn: { port: (server.address() as AddressInfo).port },
      scryfallPace: pace,
      sleep: async () => {},
    });

    expect(await client.getJson("http://api.scryfall.com/sets")).toEqual({ ok: true });

    expect(arrivals).toEqual(["GET /sets HTTP/1.1"]);
    expect(sockets.size).toBe(2);
    expect(turns.taken).toBe(2);
  });

  it("closes the connection of a request the pace fails to give a turn", async () => {
    const sockets = new Set<Socket>();
    let requests = 0;
    let closed!: Promise<unknown>;
    const server = createTcpServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("data", () => requests++);
      closed = once(socket, "close");
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((done) => server.close(done));
    });
    const pace: ScryfallPace = {
      send: () => Promise.reject(new Error("no turn")),
      pause: async () => {},
    };
    const client = createHttpClient({
      scryfallStandIn: { port: (server.address() as AddressInfo).port },
      scryfallPace: pace,
    });

    await expect(client.getText("http://api.scryfall.com/sets")).rejects.toThrow("no turn");

    expect(await Promise.race([closed.then(() => "closed"), delay(2000, "still open")])).toBe(
      "closed",
    );
    expect(requests).toBe(0);
  });
});
