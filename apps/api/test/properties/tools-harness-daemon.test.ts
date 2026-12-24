// The stand-ins and checks the search daemon's tests rest on.
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as db from "../db";
import type * as Fixture from "../search-daemon-fixture";
import { withSilentDaemon } from "../search-daemon-fixture";
import { withSocketServer } from "../socket-server";
import { loadCopy } from "./collected-tests";
import { runs } from "./runs";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the check whether a run can test the search daemon", () => {
  const gates = new Map<boolean, typeof Fixture.daemonTestGate>();
  beforeAll(async () => {
    for (const hasRealPostgres of [true, false]) {
      const copy = await loadCopy<typeof Fixture>("../search-daemon-fixture.ts", {
        "./db": { ...db, hasRealPostgres },
      });
      gates.set(hasRealPostgres, copy.daemonTestGate);
    }
  });

  // The binaries a folder holds, oldest first.
  const BINARIES = [[], ["release"], ["debug"], ["debug", "release"], ["release", "debug"]];

  // With no binary a run skipped the daemon's tests without a word (#912). With one it could
  // not use, or on PGlite, it skipped them even where they are required (#947, LCB-335).
  it("skips them only when they can't run and aren't required, always saying why", () => {
    const home = process.cwd();
    const folder = mkdtempSync(join(tmpdir(), "lcb-daemon-gate-"));
    let said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    let checked = 0;
    try {
      for (const [i, built] of BINARIES.entries()) {
        const at = join(folder, String(i));
        for (const [age, profile] of built.entries()) {
          const binary = join(at, "searchd/target", profile, "lcb-search");
          mkdirSync(join(binary, ".."), { recursive: true });
          writeFileSync(binary, "");
          utimesSync(binary, 1_000 + age, 1_000 + age);
        }
        mkdirSync(at, { recursive: true });
        process.chdir(at);
        for (const [postgres, gate] of gates) {
          for (const setting of [undefined, "", "required", "Required", "1"]) {
            vi.stubEnv("LCB_SEARCH_DAEMON_TESTS", setting);
            said = [];
            const why = !postgres
              ? "this run uses PGlite"
              : built.length === 0
                ? "Run `npm run searchd:build`"
                : undefined;
            const required = setting === "required";
            const { skip, requireBinary } = gate("test/some.test.ts");
            const place = `Postgres ${postgres}, built ${built.join()}, setting ${setting}`;
            expect(skip, place).toBe(why !== undefined && !required);
            expect(said, place).toEqual(
              skip ? [expect.stringMatching(/^test\/some\.test\.ts skips [^\n]+\n$/)] : [],
            );
            if (skip) expect(said[0], place).toContain(why);
            if (why) expect(requireBinary, place).toThrow(why);
            else expect(requireBinary(), place).toBe(`searchd/target/${built.at(-1)}/lcb-search`);
            checked++;
          }
        }
      }
    } finally {
      process.chdir(home);
      rmSync(folder, { recursive: true, force: true });
    }
    expect(checked).toBe(50);
  });
});

describe("the silent stand-in daemon", () => {
  const inherited = [...Object.getOwnPropertyNames(Object.prototype), "", "prototype", "length"];
  const operation = fc
    .oneof(fc.constantFrom(...inherited), fc.string({ maxLength: 8 }))
    .filter((name) => name !== "meta" && name !== "last");

  // It answered any operation named like something every object has, such as toString (#1117).
  it("answers exactly the operations it was given answers for", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(operation, { minLength: 1, maxLength: 12 }),
        fc.nat(5),
        async (names, given) => {
          const answered = names.slice(0, given);
          const answers = Object.fromEntries([...answered, "last"].map((name) => [name, { name }]));
          const replies = await askInTurn([...names.toReversed(), "last"], answers);
          expect(replies.map(({ name }) => name).toSorted()).toEqual(
            [...answered, "last"].toSorted(),
          );
        },
      ),
      {
        ...runs(100),
        examples: [
          [["constructor", "toString"], 0],
          [inherited, 0],
        ],
      },
    );
  }, 120_000);

  // Sends every operation at once. The stand-in reads them in order, so once it has answered
  // the last, it has sent all it will.
  async function askInTurn(operations: string[], answers: Record<string, object>) {
    const replies: { id: number; name: string }[] = [];
    await withSilentDaemon(
      undefined,
      async () => {
        const socket = connect({ path: process.env.LCB_SEARCH_SOCKET! });
        let held = Buffer.alloc(0);
        const last = new Promise<void>((resolve, reject) => {
          socket.on("error", reject);
          socket.on("data", (chunk: Buffer) => {
            held = Buffer.concat([held, chunk]);
            while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
              const end = 4 + held.readUInt32LE(0);
              replies.push(JSON.parse(held.toString("utf8", 4, end)));
              held = held.subarray(end);
              if (replies.at(-1)!.id === operations.length - 1) resolve();
            }
          });
        });
        const frames = operations.map((op, id) => {
          const body = Buffer.from(JSON.stringify({ id, op, path: "" }));
          const head = Buffer.alloc(4);
          head.writeUInt32LE(body.length, 0);
          return Buffer.concat([head, body]);
        });
        socket.write(Buffer.concat(frames));
        try {
          await last;
        } finally {
          socket.destroy();
        }
      },
      answers,
    );
    return replies;
  }
});

describe("a test's own socket server", () => {
  // Abstract sockets exist on Linux alone, and macOS allows 103 bytes for a path, of which
  // its temporary folder takes half (#1147).
  it("listens on a socket file with a path short enough for a Mac, however long the temporary folder's", async () => {
    const folder = fc.stringMatching(/^[a-z0-9]{1,200}$/).map((name) => `/var/folders/${name}/T`);
    await fc.assert(
      fc.asyncProperty(fc.option(folder, { nil: undefined }), async (temporary) => {
        vi.stubEnv("TMPDIR", temporary);
        let greeted = 0;
        await withSocketServer(
          (connection) => {
            greeted++;
            connection.end("hello");
          },
          async (path) => {
            expect(path).toMatch(/^\/[^\0]+$/);
            expect(Buffer.byteLength(path)).toBeLessThanOrEqual(103);
            expect(statSync(path).isSocket()).toBe(true);
            const [said] = (await once(connect({ path }), "data")) as [Buffer];
            expect(String(said)).toBe("hello");
          },
        );
        expect(greeted).toBe(1);
      }),
      runs(40),
    );
  });

  it("is the only one, as no test listens on an abstract socket, and the tests of a Linux script check for Linux", () => {
    const files = readdirSync("test", { recursive: true, encoding: "utf8" }).filter(
      (file) => file.endsWith(".ts") && !file.startsWith("properties/"),
    );
    const code = (file: string) =>
      readFileSync(join("test", file), "utf8").replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    const listening = files.filter((file) => /\blisten\(\s*[^)]*\\0/.test(code(file)));
    expect(listening).toEqual([]);

    // These use /proc, flock and other Linux tools.
    const scripts = /from "\.\/verify-checkout"|\?\? "[^"]+\.sh"|\brun\([`"][^`"]*deploy\/dev\//;
    const running = files.filter((file) => file.endsWith(".test.ts") && scripts.test(code(file)));
    expect(running.length).toBeGreaterThan(5);
    expect(running.filter((file) => !/= onLinux\(|\(onLinux\(/.test(code(file)))).toEqual([]);
  });
});
