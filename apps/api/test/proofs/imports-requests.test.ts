// How requests to Scryfall leave this machine, checked with the real pace and the real
// transport. The pace's own steps are proved on a model of it
// (.agents/skills/verify-invariants/tla/ScryfallPace.tla), and the first two tests here tie
// the two together by stopping the real code between its steps. They stand for
// createScryfallPace (src/lib/http-client/scryfall-pace.ts) and scryfallTransport.open
// (src/lib/http-client/scryfall-transport.ts).
import { once } from "node:events";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import { setImmediate as turnOfLoop, setTimeout as delay } from "node:timers/promises";
import fc from "fast-check";
import { describe, expect, it, onTestFinished } from "vitest";
import { createScryfallPace } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import { fakeMachine, gaps, paceFolder } from "../fake-machine";
import { runs } from "../properties/runs";

const full = process.env.LCB_PROOFS === "full";

class Killed extends Error {}

describe("turns at Scryfall", () => {
  // Bounds: 2 to 4 processes of 3 requests each, whose next steps come from one random list:
  // a stop of up to 3 seconds before any look at the clock, or a kill there and a new
  // process in its place, timers up to 2 seconds late, up to 200 ms between the last look
  // and the request, a 429 after a request and files left from before a restart.
  it("start over a second apart, and after any pause they could see, however processes stop", async () => {
    // Mostly stops within a turn's 50 ms window, where a wrong pace still sends.
    const ms = (most: number) =>
      fc.oneof(
        { weight: 6, arbitrary: fc.constant(0) },
        { weight: 3, arbitrary: fc.integer({ min: 1, max: 60 }) },
        { weight: 1, arbitrary: fc.integer({ min: 0, max: most }) },
      );
    const step = fc.record({
      stop: ms(3000),
      killed: fc.integer({ min: 0, max: 40 }).map((n) => n === 40),
      late: ms(2000),
      call: fc.constantFrom(0, 100, 200),
      limited: fc.integer({ min: 0, max: 3 }).map((n) => n === 3),
      pause: fc.integer({ min: 1, max: 90_000 }),
    });
    const folder = await paceFolder();
    let run = 0;
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 4 }),
        fc.array(step, { maxLength: 120, size: "max" }),
        fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { maxLength: 4 }),
        fc.boolean(),
        async (processes, steps, leftTurns, leftPause) => {
          const dir = join(folder, `run-${run++}`);
          await mkdir(dir);
          const left = leftTurns.map((turn) => `turn-${turn}`);
          if (leftPause) left.push("pause-90000000");
          await Promise.all(left.map((name) => writeFile(join(dir, name), "")));

          const machine = fakeMachine();
          let taken = 0;
          // Once the list runs out nothing else goes wrong, so every request gets its turn.
          const calm = { stop: 0, killed: false, late: 0, call: 0, limited: false, pause: 1 };
          const next = () => steps[taken++] ?? calm;
          const sent: number[] = [];
          const pauses: { end: number }[] = [];
          const work = async () => {
            let done = 0;
            while (done < 3) {
              // Every pause here was written before this process next read the folder.
              let known: { end: number }[] = [...pauses];
              const pace = createScryfallPace({
                dir,
                now: () => {
                  const { stop, killed } = next();
                  if (stop > 0) machine.stall(stop);
                  if (killed) throw new Killed();
                  return machine.now();
                },
                sleep: async (ms) => {
                  await machine.sleep(ms + next().late);
                  known = [...pauses];
                },
              });
              try {
                const at = await pace.send(async () => {
                  machine.stall(next().call);
                  return machine.now();
                });
                sent.push(at);
                done += 1;
                for (const { end } of known) expect(at).toBeGreaterThanOrEqual(end);
                const { limited, pause } = next();
                if (!limited) continue;
                const earliest = machine.now();
                await pace.pause(pause);
                pauses.push({ end: earliest + Math.min(pause, 60_000) });
              } catch (error) {
                if (!(error instanceof Killed)) throw error;
              }
            }
          };
          await Promise.all(Array.from({ length: processes }, () => machine.run(work)));
          expect(sent).toHaveLength(processes * 3);
          expect(Math.min(...gaps(sent))).toBeGreaterThan(1000);
        },
      ),
      full ? { numRuns: 5000 } : runs(15),
    );
  }, 600_000);

  // Another process sends as each turn begins that nobody has a file for, and deletes its
  // file once the turn's window is over. Ours sends one request and is stopped twice, each
  // time just after a look at the clock, so what it then does to the folder comes late.
  // Bounds: stops at any two of its first 20 looks, each past a turn's window, to just before
  // the next turn or into it (1,710). A normal run takes two such pairs of stops at any two
  // of the first 12 (132). A stop over 200 ms after the last look is outside the promise.
  it("start over a second apart, wherever a process is stopped twice", async () => {
    const [TURN, WINDOW, SLACK] = [1250, 50, 200];
    const folder = await paceFolder();
    let run = 0;
    const gapWith = async (stops: ReadonlyMap<number, number>) => {
      const dir = join(folder, `run-${run++}`);
      mkdirSync(dir);
      const fileOf = (turn: number) => join(dir, `turn-${turn}`);
      const theirs = new Set<number>();
      const sent: number[] = [];
      let time = 0;
      const passTo = (end: number) => {
        for (;;) {
          const turn = Math.floor(time / TURN);
          const closes = turn * TURN + WINDOW;
          const next = time < closes ? closes : (turn + 1) * TURN;
          if (next > end) break;
          time = next;
          if (time === closes) {
            if (theirs.delete(turn)) rmSync(fileOf(turn), { force: true });
          } else if (!existsSync(fileOf(turn + 1))) {
            writeFileSync(fileOf(turn + 1), "");
            theirs.add(turn + 1);
            sent.push(time);
          }
        }
        time = end;
      };
      let looks = 0;
      let stopped = 0;
      const pace = createScryfallPace({
        dir,
        now: () => {
          const at = time;
          stopped = stops.get(++looks) ?? 0;
          passTo(time + stopped);
          return at;
        },
        sleep: async (ms) => passTo(time + ms),
      });
      sent.push(await pace.send(async () => time));
      expect(looks).toBeLessThanOrEqual(20);
      return stopped > SLACK ? Infinity : Math.min(...gaps(sent));
    };
    const lengths = [60, 1210, 1260];
    const pairs = full
      ? lengths.flatMap((one) => lengths.map((other) => [one, other] as const))
      : ([
          [60, 1260],
          [1260, 60],
        ] as const);
    const wrong: string[] = [];
    for (let other = 2; other <= (full ? 20 : 12); other++) {
      for (let one = 1; one < other; one++) {
        for (const [first, second] of pairs) {
          const stops = [
            [one, first],
            [other, second],
          ] as const;
          const gap = await gapWith(new Map(stops));
          if (gap <= 1000) wrong.push(`${JSON.stringify(stops)}: ${gap} ms`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(run).toBe(full ? 1710 : 132);
  }, 60_000);
});

describe("one turn at Scryfall", () => {
  type Act = (socket: Socket) => void;
  const head = (status: string, length: number, more = "") =>
    `HTTP/1.1 ${status}\r\nContent-Length: ${length}\r\n${more}\r\n`;

  // What a server may do to a connection before our turn, and once our request is in.
  const before: Record<string, Act> = {
    nothing: () => {},
    "closes it": (socket) => socket.end(),
    "resets it": (socket) => socket.resetAndDestroy(),
    "answers early": (socket) => socket.write(`${head("408 Request Timeout", 0)}`),
    "answers early and closes": (socket) => socket.end(head("408 Request Timeout", 0)),
    "sends noise": (socket) => socket.write("noise\r\n\r\n"),
  };
  const after: Record<string, Act> = {
    answers: (socket) => socket.write(`${head("200 OK", 2)}ok`),
    "answers and closes": (socket) => socket.end(`${head("200 OK", 2, "Connection: close\r\n")}ok`),
    "answers 421": (socket) => socket.write(head("421 Misdirected Request", 0)),
    "answers 429": (socket) => socket.write(head("429 Too Many Requests", 0)),
    redirects: (socket) => socket.write(head("302 Found", 0, "Location: /again\r\n")),
    "answers 304": (socket) => socket.write("HTTP/1.1 304 Not Modified\r\n\r\n"),
    "switches protocols": (socket) =>
      socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: upgrade\r\n\r\n"),
    "says to go on, then answers": (socket) =>
      socket.write(`HTTP/1.1 100 Continue\r\n\r\n${head("200 OK", 2)}ok`),
    "cuts its body short": (socket) => socket.end(`${head("200 OK", 20)}ok`),
    "stops in its head": (socket) => socket.write("HTTP/1.1 200 OK\r\nContent-"),
    "stops in its body": (socket) => socket.write(`${head("200 OK", 20)}ok`),
    "sends noise": (socket) => socket.write("noise\r\n\r\n"),
    "closes it": (socket) => socket.end(),
    "resets it": (socket) => socket.resetAndDestroy(),
    "says nothing": () => {},
  };

  async function standIn() {
    // Each connection's requests as they arrived, and what to do next.
    const state = { heads: 0, onConnection: before.nothing!, onHead: after.answers! };
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => {});
      socket.on("close", () => sockets.delete(socket));
      let text = "";
      socket.on("data", (data) => {
        text += data.toString("latin1");
        while (text.includes("\r\n\r\n")) {
          text = text.slice(text.indexOf("\r\n\r\n") + 4);
          state.heads += 1;
          state.onHead(socket);
        }
      });
      state.onConnection(socket);
    }).listen(0, "127.0.0.1");
    await once(server, "listening");
    onTestFinished(async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    });
    return { state, sockets, port: (server.address() as AddressInfo).port };
  }

  const settled = async (open: Promise<() => Promise<Response>>, turn: () => void) => {
    let send: () => Promise<Response>;
    try {
      send = await open;
    } catch {
      return "refused before its turn";
    }
    await delay(3);
    turn();
    try {
      const response = await send();
      await response.arrayBuffer();
      return "answered";
    } catch {
      return "failed";
    }
  };

  // Bounds: each of 6 things a server may do to a connection before our turn, with each of 15
  // once a request is in (90 orders), on a new connection and on one an earlier request left
  // open. A normal run takes the 15 on a new connection left alone until then, and every 29th.
  it("sends one request at most, none before the turn, and always ends", async () => {
    const cases = Object.entries(before).flatMap(([early, act]) =>
      Object.entries(after).flatMap(([late, answer]) =>
        [false, true].map((reused) => ({ early, act, late, answer, reused })),
      ),
    );
    expect(cases).toHaveLength(180);
    const some = cases.filter(
      ({ early, reused }, n) => (early === "nothing" && !reused) || n % 29 === 0,
    );
    const ends = new Set<string>();
    const check = async ({ early, act, late, answer, reused }: (typeof cases)[number]) => {
      const what = `${early}, then ${late}${reused ? ", on a used connection" : ""}`;
      const { state, sockets, port } = await standIn();
      const open = (timeoutMs = 40) =>
        scryfallTransport.open("http://127.0.0.1/", {}, { port }, undefined, timeoutMs);
      if (reused) {
        // This one must be answered, so a busy machine gets longer than the 40 ms.
        expect(await settled(open(5000), () => {}), what).toBe("answered");
        await turnOfLoop();
        state.heads = 0;
      } else {
        state.onConnection = act;
      }
      state.onHead = answer;
      const opened = open();
      if (reused) for (const socket of sockets) act(socket);
      let atTurn = -1;
      const end = await Promise.race([
        settled(opened, () => (atTurn = state.heads)),
        delay(5000, "never ended", { ref: false }),
      ]);
      await delay(2);
      expect(end, what).not.toBe("never ended");
      expect(atTurn, `${what}: sent before its turn`).toBeLessThanOrEqual(0);
      expect(state.heads, `${what}: requests`).toBeLessThanOrEqual(1);
      if (early === "nothing") expect(state.heads, `${what}: requests`).toBe(1);
      ends.add(end);
    };
    // Each case has a server of its own, so a few run side by side.
    const waiting = full ? [...cases] : some;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let next = waiting.pop(); next; next = waiting.pop()) await check(next);
      }),
    );
    expect([...ends].sort()).toContain("answered");
    expect([...ends].sort()).toContain("failed");
  }, 120_000);
});
