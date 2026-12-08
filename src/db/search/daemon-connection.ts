import { connect, type Socket } from "node:net";

// One connection to the search daemon, `lcb-search serve` (decision 159). Each frame is
// a u32 little-endian length, then that many bytes of JSON. Every request carries an id
// its reply echoes, so requests share the connection without waiting on each other. It
// connects on the first request, and again on the next one after the daemon goes away.
// While no request waits, the socket keeps no command from exiting.

// The longest reply read, as the daemon's own limit (searchd/src/protocol.rs).
const MAX_FRAME = 16 << 20;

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

  // address: a socket file's path, or @name for a Linux abstract socket. onClose runs
  // when a connection ends, whatever ended it.
  constructor(
    private readonly address: string,
    private readonly onClose: () => void,
  ) {}

  // Sends a request and waits for its reply, at most waitMs.
  async call(body: Record<string, unknown>, waitMs: number): Promise<Reply> {
    const socket = await (this.opening ??= this.open());
    if (socket !== this.socket) throw new Error("the search daemon closed the connection");
    const id = this.nextId++;
    const json = Buffer.from(JSON.stringify({ id, ...body }), "utf8");
    const head = Buffer.alloc(4);
    head.writeUInt32LE(json.length, 0);
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settle(id)?.reject(
          new Error(`the search daemon didn't answer in ${Math.round(waitMs)} ms`),
        );
      }, waitMs);
      if (this.waiting.size === 0) socket.ref();
      this.waiting.set(id, { resolve, reject, timer });
      socket.write(Buffer.concat([head, json]));
    });
  }

  // Ends the connection, failing the requests still waiting. The next request opens a
  // new one.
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
      const socket = connect({ path });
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

  // Reads every whole reply that has arrived.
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
      if (!isReply(reply)) {
        return this.end(socket, new Error("the search daemon sent a malformed reply"));
      }
      const rest = buffer.subarray(4 + length);
      this.parts = rest.length > 0 ? [rest] : [];
      this.bytes = rest.length;
      this.settle(reply.id)?.resolve(reply);
    }
  }

  // Takes a request off the waiting list, if it is still on it.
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

function isReply(value: unknown): value is Reply {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { id?: unknown }).id === "number" &&
    typeof (value as { ok?: unknown }).ok === "boolean"
  );
}
