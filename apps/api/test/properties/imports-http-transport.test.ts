// What a Scryfall of the test's own gets on this machine: one request for each turn, and
// each in its turn, however the answer or the connection goes.
import { once } from "node:events";
import { createServer as createHttpServer, type RequestListener, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect, createServer as createTcpServer, type AddressInfo, type Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import type { ScryfallPace } from "@/lib/http-client/scryfall-pace";
import { selfSigned } from "../self-signed";
import { runs } from "./runs";

afterEach(() => {
  vi.restoreAllMocks();
});

const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

async function listening<S extends Server | ReturnType<typeof createTcpServer>>(server: S) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

// A pace that gives turns at once, and counts them.
function countedPace() {
  const turns = { taken: 0 };
  const pace: ScryfallPace = {
    send: (request) => {
      turns.taken++;
      return request();
    },
    pause: async () => {},
  };
  return { pace, turns };
}

interface Reply {
  status: number;
  // How the answer ends: whole, partway through its body, or before it starts.
  ends: "whole" | "cut" | "unanswered";
  // Whether the server then closes the connection, which the next request may be about to use.
  closes: boolean;
}

// Asks `calls` times in turn, and checks that no turn brings the server a second request.
async function askInTurns(calls: number, maxRetries: number, replies: Reply[]) {
  const { pace, turns } = countedPace();
  // For each request, the turns taken when it came.
  const arrivals: number[] = [];
  const answer: RequestListener = (request, response) => {
    arrivals.push(turns.taken);
    const reply = replies[arrivals.length - 1] ?? { status: 200, ends: "whole", closes: false };
    if (reply.ends === "unanswered") return void request.socket.destroy();
    const { status } = reply;
    response.writeHead(status);
    if (reply.ends === "cut") {
      response.write("{");
      return void setImmediate(() => request.socket.destroy());
    }
    response.end(status === 204 || status === 304 ? undefined : "{}", () => {
      if (reply.closes) request.socket.destroy();
    });
  };
  const server = await listening(createHttpServer(answer));
  try {
    for (let call = 0; call < calls; call++) {
      // Each a job of its own, which another's 429 doesn't stop.
      const client = createHttpClient({
        scryfallStandIn: { port: portOf(server) },
        scryfallPace: pace,
        sleep: async () => {},
        maxRetries,
      });
      await client.getText(`http://api.scryfall.com/${call}`).catch(() => undefined);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
  return { turns: turns.taken, arrivals };
}

describe("a turn at Scryfall", () => {
  // After a 421 Node's fetch sends the same request again by itself (#759).
  it("sends one request, whatever status answers it", async () => {
    const statuses = Array.from({ length: 400 }, (_, i) => 200 + i);
    const replies = statuses.map((status) => ({ status, ends: "whole" as const, closes: false }));
    const { turns, arrivals } = await askInTurns(statuses.length, 0, replies);
    expect(arrivals).toEqual(statuses.map((_, i) => i + 1));
    expect(turns).toBe(statuses.length);
  });

  it("sends at most one request, however its answer or its connection ends", async () => {
    const reply = fc.record({
      status: fc.oneof(
        fc.constantFrom(200, 421, 421, 408, 425, 429, 503),
        fc.integer({ min: 200, max: 599 }),
      ),
      ends: fc.constantFrom("whole", "whole", "cut", "unanswered"),
      closes: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 4 }),
        fc.nat(3),
        fc.array(reply, { maxLength: 6 }),
        async (calls, maxRetries, replies) => {
          const { turns, arrivals } = await askInTurns(calls, maxRetries, replies);
          expect(new Set(arrivals).size, `turns of the requests: ${arrivals.join(", ")}`).toBe(
            arrivals.length,
          );
          // Only a request written to a connection its server had just closed is lost.
          const lost = replies.slice(0, arrivals.length).filter(({ closes }) => closes).length;
          expect(turns - arrivals.length).toBeLessThanOrEqual(lost);
        },
      ),
      {
        ...runs(100),
        examples: [[1, 0, [{ status: 421, ends: "whole", closes: false }]]],
      },
    );
  });
});

// What stands between the client and the server does with each new connection: lets it
// through after a while, drops it, or leaves it unanswered.
const opening = fc.oneof(
  { arbitrary: fc.nat(8).map((after) => ({ does: "opens" as const, after })), weight: 8 },
  {
    arbitrary: fc.nat(3).map((after) => ({ does: "drops" as const, after })),
    weight: 2,
  },
  { arbitrary: fc.constant({ does: "nothing" as const, after: 0 }), weight: 1 },
);

describe("a connection to Scryfall", () => {
  // Opening one inside a turn once let two requests arrive 228 ms apart (#764).
  it("opens before its request's turn is taken, and takes none if it never opens", async () => {
    const setTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
      // The 10 seconds a connection has to open, cut short.
      setTimeout(run, ms === 10_000 ? 50 : ms)) as typeof globalThis.setTimeout);
    const { key, cert } = selfSigned("scryfall stand-in", ["*.scryfall.com", "*.scryfall.io"]);
    const seen = { opened: 0, unopened: 0 };

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3 }),
        fc.nat(2),
        fc.array(opening, { maxLength: 5 }),
        fc.array(fc.boolean(), { maxLength: 5 }),
        async (calls, maxRetries, openings, keeps) => {
          const { pace, turns } = countedPace();
          let arrivals = 0;
          const server = await listening(
            createHttpsServer({ key, cert }, (_request, response) => {
              const kept = keeps[arrivals++] ?? false;
              response.writeHead(200, kept ? {} : { connection: "close" }).end("{}");
            }),
          );
          // Turns taken for requests still to come, as each connection was let through.
          const taken: number[] = [];
          const sockets = new Set<Socket>();
          let connections = 0;
          const front = await listening(
            createTcpServer((socket) => {
              sockets.add(socket);
              socket.on("error", () => {});
              const { does, after } = openings[connections++] ?? { does: "opens", after: 0 };
              if (does === "nothing") return void seen.unopened++;
              void delay(after).then(() => {
                if (socket.destroyed) return;
                taken.push(turns.taken - arrivals);
                if (does === "drops") {
                  seen.unopened++;
                  return void socket.destroy();
                }
                seen.opened++;
                const onward = connect(portOf(server), "127.0.0.1");
                sockets.add(onward);
                onward.on("error", () => {});
                socket.pipe(onward).pipe(socket);
              });
            }),
          );
          try {
            const client = createHttpClient({
              scryfallStandIn: { port: portOf(front), ca: cert },
              scryfallPace: pace,
              sleep: async () => {},
              maxRetries,
            });
            for (let call = 0; call < calls; call++) {
              await client.getText(`https://api.scryfall.com/${call}`).catch(() => undefined);
            }
            expect(taken, "turns held while a connection opened").toEqual(taken.map(() => 0));
            expect(turns.taken, "turns and requests").toBe(arrivals);
          } finally {
            for (const socket of sockets) socket.destroy();
            front.close();
            server.closeAllConnections();
            server.close();
          }
        },
      ),
      { ...runs(40), examples: [[1, 0, [{ does: "nothing", after: 0 }], []]] },
    );
    expect(seen.opened).toBeGreaterThan(20);
    expect(seen.unopened).toBeGreaterThan(0);
  });
});
