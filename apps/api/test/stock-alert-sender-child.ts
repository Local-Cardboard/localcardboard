// The only way a stock alert rehearsal may post, and one run of the real sender in a process of its
// own that posts that way, for stock-alert-rehearsal.test.ts. The address comes on stdin, so no
// command line holds it.
//   tsx test/stock-alert-sender-child.ts <folder> <now> <the receiver's process ID>
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { sendStockAlerts } from "@/tools/send-stock-alerts";

type Connected = (error: Error | null, socket: Socket | null) => void;
type Agent = new (options: {
  pipelining: number;
  connect: (options: unknown, done: Connected) => void;
}) => object;

// Node loads the agent behind its fetch with the first fetch. This one needs no connection.
await fetch("data:,");

const LISTENING = "0A";
// 127.0.0.1 and a port as Linux writes them.
const onLoopback = (port: number) => `0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`;

// This machine's IPv4 sockets. One that no program has accepted yet has the inode 0.
const sockets = () =>
  readFileSync("/proc/net/tcp", "utf8")
    .trimEnd()
    .split("\n")
    .slice(1)
    .map((line) => {
      const fields = line.trim().split(/\s+/);
      return { local: fields[1]!, remote: fields[2]!, state: fields[3]!, inode: fields[9]! };
    });

// Whether a process holds a socket. One that is gone holds none.
function holds(pid: number, inode: string) {
  const folder = `/proc/${pid}/fd`;
  const links = () => readdirSync(folder).map((name) => linkOf(join(folder, name)));
  try {
    return links().includes(`socket:[${inode}]`);
  } catch {
    return false;
  }
}
function linkOf(path: string) {
  try {
    return readlinkSync(path);
  } catch {
    return undefined; // Closed since the folder was read.
  }
}

// The port a process listens on, once it does.
export function listeningPort(pid: number) {
  const own = sockets().find(({ state, inode }) => state === LISTENING && holds(pid, inode));
  return own && Number.parseInt(own.local.split(":")[1]!, 16);
}

// A connection that this process has accepted itself. Its port alone wouldn't show that: when it
// dies, any program on this machine can get the port.
async function connectTo(pid: number, port: number): Promise<Socket> {
  const local = onLoopback(port);
  const listens = () =>
    sockets().some(
      (each) => each.local === local && each.state === LISTENING && holds(pid, each.inode),
    );
  if (!listens()) throw new Error("the receiver does not hold that port");
  const socket = connect(port, "127.0.0.1");
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once("connect", resolve);
      socket.once("error", reject);
    });
    const own = onLoopback(socket.localPort!);
    for (;;) {
      const peer = sockets().find((each) => each.local === local && each.remote === own);
      if (peer && peer.inode !== "0") {
        if (holds(pid, peer.inode)) return socket;
        throw new Error("another program took the connection");
      }
      if (socket.destroyed || !listens()) throw new Error("the receiver stopped");
      await delay(1);
    }
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

// Node's own fetch over such connections alone, a new one for each request. Nothing is written
// before the check, so no other program can get even a part of a notice.
export function fetchFrom(
  receiver: { pid: number; url: string },
  refused: (problem: string) => void,
): typeof fetch {
  // That agent, which Node exports nowhere else.
  const { constructor } = (globalThis as unknown as Record<symbol, object>)[
    Symbol.for("undici.globalDispatcher.2")
  ]!;
  const dispatcher = new (constructor as Agent)({
    pipelining: 0,
    connect: (_, done) => {
      connectTo(receiver.pid, Number(new URL(receiver.url).port)).then(
        (socket) => done(null, socket),
        (error: Error) => {
          refused(error.message);
          done(error, null);
        },
      );
    },
  });
  return (address, init) => {
    const problem =
      address !== receiver.url || URL.parse(receiver.url)?.hostname !== "127.0.0.1"
        ? "a request went to another address"
        : init?.redirect === "manual"
          ? undefined
          : "a request would follow a redirect";
    if (!problem) return fetch(receiver.url, { ...init, dispatcher } as RequestInit);
    refused(problem);
    return Promise.reject(new Error(problem));
  };
}

if (import.meta.main) {
  const [directory, now, pid] = process.argv.slice(2);
  if (!directory || !now || !pid)
    throw new Error("The rehearsal's sender needs a folder, a time and a receiver");
  const url = await text(process.stdin);
  const send = fetchFrom({ pid: Number(pid), url }, (problem) => {
    console.error(`The sender left the rehearsal's receiver: ${problem}`);
    process.exit(3);
  });
  const good = await sendStockAlerts({ directory, url, now: new Date(now), send });
  process.exitCode = good ? 0 : 1;
}
