import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { onLinux } from "../linux-only";
import { runs } from "./runs";
import { type Copy, each, SLOW, together, verifier } from "./tools-verify-copy";

const linux = onLinux("properties/tools-verify-run.test.ts", "lcb-verify.sh");

let tool: ReturnType<typeof verifier>;
let ours: number;
let another: number;
let servers: Server[] = [];
let locks: ChildProcess[] = [];

beforeAll(() => {
  tool = verifier();
  ours = tool.hold();
  another = tool.hold();
  const daemon = join(tool.checkout, "searchd/target/release/lcb-search");
  mkdirSync(dirname(daemon), { recursive: true });
  writeFileSync(daemon, "#!/bin/sh\nexec /bin/sleep 600\n");
  chmodSync(daemon, 0o755);
});

afterEach(() => {
  for (const server of servers) server.close();
  for (const lock of locks) process.kill(-lock.pid!, "SIGKILL");
  servers = [];
  locks = [];
});

afterAll(() => {
  tool.cleanup();
});

type Reply = Record<string, unknown> | undefined;
/** Answers on a socket as the search daemon would, with the nth reply for the nth question. */
async function daemon(path: string, reply: (nth: number) => Reply) {
  let asked = 0;
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", () => {
      const fields = reply(asked++);
      if (!fields) return socket.destroy();
      const body = Buffer.from(JSON.stringify({ id: 1, ok: true, generation: "g1", ...fields }));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      socket.write(Buffer.concat([head, body]));
    });
  });
  servers.push(server);
  mkdirSync(dirname(path), { recursive: true });
  await once(server.listen(path), "listening");
  return server;
}
const daemonRun = (pid = ours) => {
  const copy = tool.copy();
  copy.launched(`DAEMON_PID=${pid}\nSEARCH_VIA=daemon\n`);
  return copy;
};
const evidence = (copy: Copy) => {
  const folder = join(copy.run, "evidence");
  return existsSync(folder) ? readdirSync(folder).sort() : [];
};
const lastEvidence = (copy: Copy) =>
  readFileSync(join(copy.run, "evidence", evidence(copy).at(-1)!));
const settings = (text: string | undefined) =>
  Object.fromEntries((text ?? "").split("\0").map((line) => line.split(/=(.*)/s).slice(0, 2)));

describe.runIf(linux)("lcb-verify run", SLOW, () => {
  // The tests' resets emptied a copy they were run against (#667).
  it("refuses whatever starts the tests before anything runs, and runs the rest once", async () => {
    const tests = [
      ["npm", "test"],
      ["npm", "t"],
      ["env", "-u", "X", "timeout", "-k", "5", "600", "npm", "run", "test"],
      ["bash", "-c", "tool x; npm test"],
      ["nohup", "npx", "vitest"],
      ["node", "./node_modules/vitest/vitest.mjs"],
    ];
    const others = [
      ["tool"],
      ["env", "A=1", "tool", "npm test"],
      ["bash", "-c", "tool 'npm test'"],
      ["timeout", "5", "tool", "npm", "test"],
    ];
    const cases = [
      ...tests.map((argv) => ({ argv, runs: false })),
      ...others.map((argv) => ({ argv, runs: true })),
      { argv: [], runs: false },
    ];
    await each([...cases.entries()], async ([i, { argv, runs: allowed }]) => {
      const label = argv.join(" ");
      const copy = tool.copy();
      copy.launched();
      const code = [0, 1, 17, 255][i % 4]!;
      const dashes = i % 3 ? ["--"] : [];
      const result = await copy.start(["run", "check", ...dashes, ...argv], {
        TOOL_CODE: `${code}`,
      });
      expect(result.code, label + result.stderr).toBe(allowed ? code : 1);
      const started = copy.steps().filter((step) => /^(tool|npm|npx|node)/.test(step));
      expect(started, label).toHaveLength(allowed ? 1 : 0);
      expect(evidence(copy), label).toEqual(allowed ? ["01-check.txt"] : []);
      if (!allowed) {
        // Not even the database was asked.
        expect(copy.steps(), label).toEqual([]);
        if (argv.length) expect(result.stderr, label).toContain("run refuses test commands");
      }
    });
  });

  // Output with no last newline ran into the next heading: done--- stderr --- (#1109).
  it("keeps both outputs byte for byte in the evidence, each under its own heading", async () => {
    const part = fc.oneof(
      fc.constantFrom("done", "\n", "\r\n", "--- stderr ---", "--- stdout ---\n", "\0", "é"),
      fc.uint8Array({ maxLength: 4 }),
    );
    const output = fc
      .array(part, { maxLength: 4 })
      .map((parts) => Buffer.concat(parts.map((one) => Buffer.from(one as string))));
    await fc.assert(
      together(fc.tuple(output, output, fc.nat(255)), async ([out, err, code]) => {
        const copy = tool.copy();
        copy.launched();
        copy.write("out", out);
        copy.write("err", err);
        const result = await copy.start(["run", "x", "--", "tool"], { TOOL_CODE: `${code}` });
        expect(result.code).toBe(code);
        expect(result.raw.equals(out)).toBe(true);
        const file = lastEvidence(copy);
        const start = file.indexOf(`exit code: ${code}\n--- stdout ---\n`);
        expect(start).toBeGreaterThan(0);
        const newline = out.length && out.at(-1) !== 10 ? "\n" : "";
        const expected = [out, Buffer.from(`${newline}--- stderr ---\n`), err];
        const kept = file.subarray(start + `exit code: ${code}\n--- stdout ---\n`.length);
        expect(kept.toString("latin1")).toBe(Buffer.concat(expected).toString("latin1"));
      }),
      runs(3),
    );
  });

  // A daemon that restarted between two counts gave a made-up number of replies, reported
  // as proof of who answered (#1088).
  it("counts replies only between two sound readings of one daemon", async () => {
    const served = fc.constantFrom<unknown>(
      ...[0, 1, 5, 6, 7, 40, 2 ** 53 - 1, 2 ** 53, -1, 1.5, "6", "invalid", null, undefined],
    );
    const reading = fc.oneof(
      { arbitrary: fc.record({ served, same: fc.boolean() }), weight: 9 },
      fc.constant(undefined),
    );
    type Reading = { served: unknown; same: boolean } | undefined;
    const sound = (value: unknown): value is number =>
      Number.isSafeInteger(value) && Number(value) >= 0;
    const check = async ([before, after]: [Reading, Reading]) => {
      const copy = daemonRun();
      const readings = [before && { ...before, same: true }, after];
      await daemon(copy.socket, (nth) => {
        const one = readings[nth];
        return one && { pid: one.same ? ours : another, served: one.served };
      });
      const result = await copy.start(["run", "x", "--", "tool"]);
      expect(result.code, result.stderr).toBe(0);
      const note = /^search daemon: (.*)$/m.exec(lastEvidence(copy).toString())![1]!;
      const count = /^reply count during this command was (-?\d+) /.exec(note)?.[1];
      const [a, b] = [before?.served, after?.served];
      const real = after?.same && sound(a) && sound(b) && b > a;
      expect(count, `${JSON.stringify([before, after])}: ${note}`).toBe(
        real ? `${b - a - 1}` : undefined,
      );
      if (!real) expect(note).toMatch(/unverified/i);
    };
    await fc.assert(together(fc.tuple(reading, reading), check), {
      ...runs(2),
      examples: [
        [
          [
            [
              { served: 2, same: true },
              { served: 9, same: false },
            ],
            [
              { served: 9, same: true },
              { served: 0, same: false },
            ],
            [
              { served: 9, same: true },
              { served: 0, same: true },
            ],
            [
              { served: 2, same: true },
              { served: 5, same: true },
            ],
          ],
        ],
      ],
    });
  });
});

const EMPTIED = ["LCB_SEARCH_STANDBY_SOCKET", "LCB_DB_IDLE_CONNECTIONS", "LCB_PHOTON_URL"];
const NAMES = ["PGHOST", "PGPORT", "DATABASE_URL", "LCB_SEARCH_SOCKET", "LCB_SEARCH_SNAPSHOT"];

describe.runIf(linux)("the settings lcb-verify hands to a command or a shell", SLOW, () => {
  // The caller's own daemon socket stayed set, so another database could answer (#898).
  // `env` split paths with spaces and ran what followed a semicolon (#996), and left out
  // PGPORT, so the shell it set up could reach another server (#996).
  it("are the run's own and exact, whatever the caller, the run and the shell had set", async () => {
    const odd = fc.oneof(
      fc.constantFrom("/srv/pg", "@other", "my runs;touch x", "$(touch x)", "`touch x`", "it's"),
      fc.string({
        unit: fc.constantFrom(..." '\"\\$`;&|*?~#(){}=!é\nab"),
        minLength: 1,
        maxLength: 8,
      }),
    );
    const maybe = fc.option(fc.oneof(odd, fc.constant("")), { nil: undefined, freq: 4 });
    const port = fc.constantFrom(undefined, undefined, "", "5432", "5499");
    const caller = fc.record({
      PGHOST: maybe,
      PGPORT: port,
      DATABASE_URL: maybe,
      LCB_SEARCH_SOCKET: maybe,
      LCB_SEARCH_SNAPSHOT: maybe,
      LCB_SEARCH_STANDBY_SOCKET: maybe,
      LCB_DB_IDLE_CONNECTIONS: maybe,
      LCB_PHOTON_URL: maybe,
    });
    let homes = 0;
    await fc.assert(
      together(
        fc.tuple(caller, caller, odd, fc.boolean()),
        async ([run, shell, folder, viaDaemon]) => {
          const home = join(tool.root, `h${homes++}`, folder.replaceAll("/", "_"));
          const copy = tool.copy(home);
          copy.launched(viaDaemon ? "SEARCH_VIA=daemon\nDAEMON_PID=\n" : "");
          const expected: Record<string, string | undefined> = {
            PGHOST: run.PGHOST || "/var/run/postgresql",
            PGPORT: run.PGPORT,
            DATABASE_URL: `postgresql:///lcb_verify_${tool.name}`,
            LCB_SEARCH_SOCKET: viaDaemon ? copy.socket : "",
            LCB_SEARCH_SNAPSHOT: viaDaemon ? join(copy.run, "search.lcb-snap.bin") : "",
            ...Object.fromEntries(EMPTIED.map((name) => [name, ""])),
          };
          const picked = (text: string | undefined) => {
            const all = settings(text);
            return Object.fromEntries([...NAMES, ...EMPTIED].map((name) => [name, all[name]]));
          };

          const [command, env] = await Promise.all([
            copy.start(["run", "x", "--", "tool"], run),
            copy.start(["env"], run),
          ]);
          expect(command.code, command.stderr).toBe(0);
          expect(picked(copy.read("env"))).toEqual(expected);

          expect(env.code, env.stderr).toBe(0);
          const made = readdirSync(tool.checkout);
          const read = await copy.exec(
            "bash",
            ["-c", 'eval "$1" && env -0', "-", env.stdout],
            shell,
          );
          expect(read.stderr).toBe("");
          expect(picked(read.stdout)).toEqual(expected);
          expect(readdirSync(tool.checkout)).toEqual(made);
        },
      ),
      runs(2),
    );
  });
});

describe.runIf(linux)("lcb-verify and whoever answers on its daemon's socket", SLOW, () => {
  type Who = "ours" | "another" | "nobody" | "gone";
  const pidOf = (who: Who) => (who === "another" ? another : who === "gone" ? 2 ** 22 + 1 : ours);
  const publishes = (copy: Copy) =>
    copy.steps().filter((step) => step.includes("searchd:publish")).length;

  // Another run's daemon was loaded with this copy's data, and searches and shells were
  // pointed at a daemon that served other data (#994, #996).
  it("publishes to it, or hands out its socket, only when the run's own daemon answers", async () => {
    const answers: Record<string, Who[]> = {
      ours: ["ours"],
      another: ["another"],
      nobody: [],
      "a process that has gone": ["gone"],
      // Taken over after the first question.
      "ours, then another": ["ours", "another"],
    };
    const commands: Record<string, string[]> = {
      run: ["run", "x", "--", "tool"],
      env: ["env"],
      snapshot: ["daemon", "snapshot"],
      start: ["daemon", "start"],
      status: ["daemon", "status"],
      site: ["web", "start"],
    };
    const cases = Object.keys(commands).flatMap((command) =>
      Object.keys(answers).map((who) => ({ command, who })),
    );
    await each(cases, async ({ command, who }) => {
      const label = `${command}, ${who}`;
      const order = answers[who]!;
      const copy = daemonRun(who === "a process that has gone" ? pidOf("gone") : ours);
      if (order.length) {
        await daemon(copy.socket, (nth) => ({
          pid: pidOf(order[Math.min(nth, order.length - 1)]!),
          served: nth,
        }));
      }
      const { code, stdout, stderr } = await copy.start(commands[command]!);
      const [first] = order;
      const steps = copy.steps();

      if (first && first !== "ours") {
        expect(code, label).toBe(1);
        expect(stderr, label).toContain(`NOT OURS: pid ${pidOf(first)}`);
        if (command !== "status") expect(stdout, label).toBe("");
        expect(
          steps.filter((step) => !/^identity$/.test(step)),
          label,
        ).toEqual([]);
      }
      if (command === "run")
        expect(steps.includes("tool "), label).toBe(!first || first === "ours");
      if (command === "env") expect(/LCB_SEARCH_SOCKET=./.test(stdout), label).toBe(code === 0);
      if (command === "snapshot") expect(publishes(copy), label).toBe(who === "ours" ? 1 : 0);
      if (command === "start") expect(publishes(copy), label).toBe(0);
    });
  });

  it("won't publish when another daemon takes the socket while this run builds its own", async () => {
    await each<Who>(["ours", "another"], async (who) => {
      const copy = tool.copy();
      copy.launched();
      const started = () => Number(/^DAEMON_PID=(\d+)$/m.exec(copy.savedState()!)?.[1]);
      await daemon(join(copy.run, "next.sock"), () => ({
        pid: who === "ours" ? started() : another,
        served: 1,
      }));
      const start = await copy.start(["daemon", "start"]);
      expect(start.code, start.stderr).toBe(who === "ours" ? 0 : 1);
      expect(publishes(copy)).toBe(who === "ours" ? 1 : 0);
      if (who === "another") expect(start.stderr).toContain(`NOT OURS: pid ${another}`);
      await copy.start(["daemon", "stop"]);
    });
  });

  // stop and cleanup removed a socket that another live program had taken (#994).
  it("removes only a socket that refuses connections, and only while its lock is free", async () => {
    const dead = async (path: string) => {
      const server = await daemon(`${path}.old`, () => undefined);
      renameSync(`${path}.old`, path);
      server.close();
      await once(server, "close");
    };
    const kinds: Record<string, (path: string) => unknown> = {
      nothing: () => undefined,
      "a file": (path) => writeFileSync(path, "unrelated"),
      "a folder": (path) => mkdirSync(path),
      "a dead socket": dead,
      "a live socket": (path) => daemon(path, () => ({ pid: another })),
      "a silent socket": (path) => daemon(path, () => undefined),
      "a live socket closed to us": async (path) => {
        await daemon(path, () => ({ pid: another }));
        chmodSync(path, 0);
      },
    };
    const cases = Object.keys(kinds).flatMap((kind) =>
      [false, true].flatMap((held) =>
        [["daemon", "stop"], ["cleanup"]].map((args) => ({ kind, held, args })),
      ),
    );
    await each(cases, async ({ kind, held, args }) => {
      const label = `${args.join(" ")} with ${kind}, lock ${held ? "held" : "free"}`;
      const copy = daemonRun(2 ** 22 + 1);
      await kinds[kind]!(copy.socket);
      if (held) {
        const lock = spawn(
          "flock",
          ["-o", `${copy.socket}.lock`, "sh", "-c", "echo; exec sleep 60"],
          {
            detached: true,
            stdio: ["ignore", "pipe", "ignore"],
          },
        );
        locks.push(lock);
        await once(lock.stdout, "data");
      }
      const entry = () => lstatSync(copy.socket, { throwIfNoEntry: false })?.ino;
      const before = entry();
      const result = await copy.start(args);
      expect(result.code, label + result.stderr).toBe(0);
      expect(entry(), label).toBe(kind === "a dead socket" && !held ? undefined : before);
    });
  });
});

describe.runIf(linux)("lcb-verify's check that the daemon is newer than its source", SLOW, () => {
  // The start was saved in whole seconds, so a file saved earlier in that second read as
  // changed since, and doctor called a fresh daemon STALE (LCB-306).
  it("says STALE exactly when a source file changed after the build began", async () => {
    const files = ["searchd/src/main.rs", "searchd/Cargo.toml", "searchd/Cargo.lock"];
    files.push("src/db/search/query.ts");
    const old = 1_600_000_000;
    for (const file of files) {
      mkdirSync(dirname(join(tool.checkout, file)), { recursive: true });
      writeFileSync(join(tool.checkout, file), "");
      utimesSync(join(tool.checkout, file), old, old);
    }
    // Not 0: a file's time set from here can land a microsecond off.
    const milliseconds = fc
      .oneof(fc.integer({ min: -999, max: 999 }), fc.integer({ min: -2000, max: 2000 }))
      .filter((offset) => offset !== 0);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 99 }),
        fc.integer({ min: 100, max: 999 }),
        fc.array(fc.tuple(fc.constantFrom(...files), milliseconds), { minLength: 2, maxLength: 2 }),
        async (second, fraction, changes) => {
          const copy = tool.copy();
          copy.launched();
          const pid = () => Number(/^DAEMON_PID=(\d+)$/m.exec(copy.savedState()!)?.[1]);
          await daemon(join(copy.run, "next.sock"), () => ({ pid: pid(), snapshotBytes: 1 }));
          const start = 1_700_000_000_000 + second * 1000 + fraction;
          const began = await copy.start(["daemon", "start"], { FAKE_NOW: `${start / 1000}` });
          expect(began.code, began.stderr).toBe(0);
          // Two are always saved near the start, one in the same second before it and one after it.
          for (const [file, offset] of [
            [files[0]!, -fraction],
            [files[0]!, 1],
            ...changes,
          ] as const) {
            const path = join(tool.checkout, file);
            utimesSync(path, (start + offset) / 1000, (start + offset) / 1000);
            const status = await copy.start(["daemon", "status"]);
            utimesSync(path, old, old);
            const stale = offset > 0;
            expect(status.stdout.includes(`STALE: ${file} changed`), status.stdout).toBe(stale);
            expect(status.code).toBe(stale ? 1 : 0);
          }
          await copy.start(["daemon", "stop"]);
        },
      ),
      runs(1),
    );
  });
});
