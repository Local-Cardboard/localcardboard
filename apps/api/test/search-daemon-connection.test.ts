import type { Socket } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { DaemonConnection } from "@/db/search/daemon-connection";
import { frame } from "./proofs/virtual-loop";
import { withSocketServer } from "./socket-server";

interface StandIn {
  address: string;
  // Resolves once the stand-in has read `count` requests.
  read(count: number): Promise<void>;
  // Answers each request it holds, as the daemon's workers do after its inline replies.
  answerHeld(): void;
}

// A stand-in for the daemon, which holds each request until the test has it answer.
async function withStandIn(work: (daemon: StandIn) => Promise<void>) {
  const held: { connection: Socket; id: number }[] = [];
  const readers: (() => void)[] = [];
  let read = 0;
  const take = (connection: Socket) => {
    let unread = Buffer.alloc(0);
    connection.on("data", (chunk: Buffer) => {
      unread = Buffer.concat([unread, chunk]);
      while (unread.length >= 4 && unread.length >= 4 + unread.readUInt32LE(0)) {
        const end = 4 + unread.readUInt32LE(0);
        const text = unread.toString("utf8", 4, end);
        unread = unread.subarray(end);
        held.push({ connection, id: (JSON.parse(text) as { id: number }).id });
        read += 1;
        for (const reader of readers.splice(0)) reader();
      }
    });
  };
  await withSocketServer(take, (address) =>
    work({
      address,
      read: (count) =>
        new Promise((resolve) => {
          const check = () => (read >= count ? resolve() : readers.push(check));
          check();
        }),
      answerHeld: () => {
        for (const { connection, id } of held.splice(0)) connection.write(frame({ id, ok: true }));
      },
    }),
  );
}

describe("a DaemonConnection", () => {
  it("ignores a late reply when the next player is waiting on the same socket", async () => {
    await withStandIn(async (daemon) => {
      const connection = new DaemonConnection(daemon.address, vi.fn());
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const first = expect(connection.call({ op: "search" }, 30_000)).rejects.toThrow(
          "didn't answer",
        );
        await daemon.read(1);
        await vi.advanceTimersByTimeAsync(30_000);
        await first;
        const next = connection.call({ op: "search" }, 30_000);
        await daemon.read(2);
        daemon.answerHeld();
        expect(await next).toEqual({ id: 2, ok: true });
      } finally {
        vi.useRealTimers();
        connection.close();
      }
    });
  });

  it("reads a reply that arrived in time while Node was busy", async () => {
    await withStandIn(async (daemon) => {
      const connection = new DaemonConnection(daemon.address, vi.fn());
      try {
        const reply = connection.call({ op: "suggest" }, 100);
        await daemon.read(1);
        // Timers run right after an immediate, before Node reads its sockets.
        setImmediate(() => {
          daemon.answerHeld();
          const until = performance.now() + 150;
          while (performance.now() < until);
        });
        expect(await reply).toMatchObject({ ok: true });
      } finally {
        connection.close();
      }
    });
  });

  it("absorbs a burst of 512 concurrent search requests without hitting the socket highWaterMark", async () => {
    await withStandIn(async (daemon) => {
      const onClose = vi.fn();
      const connection = new DaemonConnection(daemon.address, onClose);
      try {
        const warmup = connection.call({ op: "ping" }, 30_000);
        await daemon.read(1);
        daemon.answerHeld();
        await warmup;
        const body = {
          op: "search",
          leaves: [{ p: { op: "namePlain", folded: "bolt", matched: "bolt", trigram: true } }],
          tree: { l: 0, n: false },
          unique: "cards",
          order: "name",
          page: 1,
          pageSize: 60,
        };
        const calls = Array.from({ length: 512 }, () => connection.call(body, 30_000));
        await daemon.read(513);
        daemon.answerHeld();
        const replies = await Promise.all(calls);
        expect(replies).toHaveLength(512);
        expect(replies.every((r) => r.ok)).toBe(true);
        expect(onClose).not.toHaveBeenCalled();
      } finally {
        connection.close();
      }
    });
  });
});
