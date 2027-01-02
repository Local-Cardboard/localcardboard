import { connect, type NetConnectOpts, type Socket } from "node:net";

const MAX_FRAME = 16 << 20;
// Node's default 16 KiB socket highWaterMark triggers writableNeedDrain on concurrent bursts
// over one Unix socket. 256 KiB absorbs 512 concurrent search frames while still exerting
// backpressure well below 1 MiB when the daemon stops reading.
const SOCKET_HIGH_WATER_MARK = 256 << 10;

// The version of the daemon's messages that this code expects by default, the same as MESSAGES
// in handle.rs. MIN_MESSAGES is the oldest version still accepted without falling back to
// Postgres during a rolling upgrade (MESSAGES 3 sent printing images as JSON-encoded strings;
// MESSAGES 4 sends compact image descriptors).
export const MESSAGES = 4;
export const MIN_MESSAGES = 3;

export function isSupportedMessages(version: unknown): boolean {
  return (
    typeof version === "number" &&
    Number.isInteger(version) &&
    version >= MIN_MESSAGES &&
    version <= MESSAGES
  );
}

// The daemon reads each request with serde_json, which refuses JSON nested 128 levels deep.
const MOST_NESTING = 127;

export class RequestTooDeep extends Error {
  constructor() {
    super(`the search daemon can't read a request nested over ${MOST_NESTING} levels`);
  }
}

export type Reply = Record<string, unknown> & {
  id: number;
  ok: boolean;
  error?: string;
  timedOut?: boolean;
};

interface Waiting {
  resolve: (reply: Reply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

export class DaemonConnection {
  private opening: Promise<Socket> | undefined;
  private socket: Socket | undefined;
  private nextId = 1;
  private readonly waiting = new Map<number, Waiting>();
  private parts: Buffer[] = [];
  private bytes = 0;

  constructor(
    private readonly address: string,
    private readonly onClose: () => void,
  ) {}

  async call(body: Record<string, unknown>, waitMs: number): Promise<Reply> {
    // The daemon's reply to a request it can't read carries no id, so it is refused here.
    if (nestedDeeper(body, MOST_NESTING)) throw new RequestTooDeep();
    const until = performance.now() + waitMs;
    const late = () => new Error(`the search daemon didn't answer in ${Math.round(waitMs)} ms`);
    const socket = await within((this.opening ??= this.open()), waitMs, late);
    if (socket !== this.socket) throw new Error("the search daemon closed the connection");
    if (socket.writableNeedDrain) throw new Error("the connection to the search daemon is full");
    const leftMs = until - performance.now();
    if (leftMs <= 0) throw late();
    const id = this.nextId++;
    const json = Buffer.from(JSON.stringify({ id, ...body }), "utf8");
    const head = Buffer.alloc(4);
    head.writeUInt32LE(json.length, 0);
    return new Promise<Reply>((resolve, reject) => {
      // While Node is busy, a reply can arrive in time but still be unread when the timer
      // fires. setImmediate runs after Node next reads its sockets, so that reply still counts.
      const giveUp = () => this.settle(id)?.reject(late());
      const timer = setTimeout(() => setImmediate(giveUp), leftMs);
      if (this.waiting.size === 0) socket.ref();
      this.waiting.set(id, { resolve, reject, timer });
      socket.write(Buffer.concat([head, json]));
    });
  }

  close(): void {
    const closed = new Error("the search daemon's connection was closed");
    if (this.socket) this.end(this.socket, closed);
    else
      void this.opening?.then(
        (socket) => this.end(socket, closed),
        () => undefined,
      );
  }

  private open(): Promise<Socket> {
    const path = this.address.startsWith("@") ? `\0${this.address.slice(1)}` : this.address;
    return new Promise((resolve, reject) => {
      // A path option, so a socket named "12345" is never read as a TCP port.
      // Node's net.connect forwards Duplex highWaterMark, though @types/node omits it from IpcNetConnectOpts.
      const socket = connect({
        path,
        highWaterMark: SOCKET_HIGH_WATER_MARK,
      } as NetConnectOpts);
      socket.once("error", (error: NodeJS.ErrnoException) => {
        this.opening = undefined;
        reject(new Error(`can't reach the search daemon at ${this.address} (${error.code})`));
      });
      socket.once("connect", () => {
        socket.removeAllListeners("error");
        socket.setNoDelay(true);
        socket.unref();
        socket.on("data", (chunk: Buffer) => this.take(socket, chunk));
        socket.on("error", (error) => this.end(socket, error));
        socket.on("close", () =>
          this.end(socket, new Error("the search daemon closed the connection")),
        );
        this.socket = socket;
        resolve(socket);
      });
    });
  }

  private take(socket: Socket, chunk: Buffer): void {
    this.parts.push(chunk);
    this.bytes += chunk.length;
    while (this.bytes >= 4) {
      if (this.parts[0]!.length < 4) this.parts = [Buffer.concat(this.parts)];
      const length = this.parts[0]!.readUInt32LE(0);
      if (length > MAX_FRAME) {
        return this.end(socket, new Error(`the search daemon sent a ${length}-byte reply`));
      }
      if (this.bytes < 4 + length) return;
      const buffer = this.parts.length === 1 ? this.parts[0]! : Buffer.concat(this.parts);
      let reply: unknown;
      try {
        reply = JSON.parse(buffer.toString("utf8", 4, 4 + length));
      } catch (error) {
        const cause = new Error("the search daemon sent a reply that isn't JSON", { cause: error });
        return this.end(socket, cause);
      }
      const rest = buffer.subarray(4 + length);
      this.parts = rest.length > 0 ? [rest] : [];
      this.bytes = rest.length;
      // The daemon answers a request it couldn't read with no id, as it can't tell which one
      // it was. That call waits out its time, and the others on this socket carry on.
      if (isUnmatched(reply)) continue;
      if (!isReply(reply)) {
        return this.end(socket, new Error("the search daemon sent a malformed reply"));
      }
      this.settle(reply.id)?.resolve(reply);
    }
  }

  private settle(id: number): Waiting | undefined {
    const waiting = this.waiting.get(id);
    if (!waiting) return undefined;
    clearTimeout(waiting.timer);
    this.waiting.delete(id);
    if (this.waiting.size === 0) this.socket?.unref();
    return waiting;
  }

  private end(socket: Socket, error: Error): void {
    socket.destroy();
    if (socket !== this.socket) return;
    this.socket = undefined;
    this.opening = undefined;
    this.parts = [];
    this.bytes = 0;
    for (const id of [...this.waiting.keys()]) this.settle(id)?.reject(error);
    this.onClose();
  }
}

export function within<T>(promise: Promise<T>, waitMs: number, late: () => Error): Promise<T> {
  if (waitMs <= 0) return Promise.reject(late());
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(late()), waitMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function nestedDeeper(value: unknown, levels: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  if (levels === 0) return true;
  return Object.values(value).some((item) => nestedDeeper(item, levels - 1));
}

function isUnmatched(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { id?: unknown }).id === null &&
    (value as { ok?: unknown }).ok === false
  );
}

function isReply(value: unknown): value is Reply {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { id?: unknown }).id === "number" &&
    typeof (value as { ok?: unknown }).ok === "boolean"
  );
}
