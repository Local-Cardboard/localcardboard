import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { dirname, join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { onLinux } from "./linux-only";
import { verificationCheckout } from "./verify-checkout";

const linux = onLinux("lcb-verify-daemon.test.ts", "lcb-verify.sh");

const DAEMON = `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
const path = process.argv[process.argv.indexOf("--socket") + 1];
let served = 0;
const serve = () => net.createServer((conn) => {
  let got = Buffer.alloc(0);
  conn.on("data", (chunk) => {
    got = Buffer.concat([got, chunk]);
    while (got.length >= 4 && got.length >= 4 + got.readUInt32LE(0)) {
      const req = JSON.parse(got.toString("utf8", 4, 4 + got.readUInt32LE(0)));
      got = got.subarray(4 + got.readUInt32LE(0));
      const fields = req.op === "stats" ? { pid: process.pid, snapshotBytes: 1048576, served } : {};
      if (req.op === "stats" && fs.existsSync(path + ".stats")) {
        const plan = JSON.parse(fs.readFileSync(path + ".stats", "utf8"));
        Object.assign(fields, plan.replies[plan.probes++]);
        fs.writeFileSync(path + ".stats", JSON.stringify(plan));
      }
      const reply = req.op === "ping" && process.env.PING_ERROR
        ? { id: req.id, ok: false, error: process.env.PING_ERROR }
        : { id: req.id, ok: true, ...fields, generation: "g1" };
      const body = Buffer.from(JSON.stringify(reply));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      served++;
      conn.write(Buffer.concat([head, body]));
    }
  });
}).listen(path);
net.connect({ path })
  .on("connect", () => { console.error("a daemon already answers on " + path); process.exit(1); })
  .on("error", () => { fs.rmSync(path, { force: true }); serve(); });
`;

let copy: ReturnType<typeof verificationCheckout>;
let socket: string;
let daemon: string;
let others: ChildProcess[] = [];
let servers: Server[] = [];

function published() {
  if (!existsSync(copy.pg)) return 0;
  return readFileSync(copy.pg, "utf8")
    .split("\n")
    .filter((line) => line.includes("searchd:publish")).length;
}

async function statsPidAt(path: string): Promise<number> {
  const conn = connect({ path });
  conn.setTimeout(1000, () => conn.destroy(new Error("no stats reply")));
  const body = Buffer.from(JSON.stringify({ id: 1, op: "stats" }));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  conn.end(Buffer.concat([head, body]));
  const reply = await buffer(conn);
  return JSON.parse(reply.toString("utf8", 4)).pid;
}

const statsPid = () => statsPidAt(socket);

async function checkConnectionAt(path: string) {
  const conn = connect({ path });
  await once(conn, "connect");
  conn.destroy();
}

async function anotherDaemonAt(
  daemonPath: string,
  socketPath: string,
  tracked: ChildProcess[],
  pingError = "",
) {
  const other = spawn(process.execPath, [daemonPath, "serve", "--socket", socketPath], {
    detached: true,
    stdio: "ignore",
    env: { ...process.env, PING_ERROR: pingError },
  });
  tracked.push(other);
  await vi.waitFor(async () => expect(await statsPidAt(socketPath)).toBe(other.pid));
  return other;
}

const anotherDaemon = (pingError = "") => anotherDaemonAt(daemon, socket, others, pingError);

const LISTENERS = {
  "another daemon": async (daemonPath: string, socketPath: string, tracked: ChildProcess[]) => {
    const other = await anotherDaemonAt(daemonPath, socketPath, tracked);
    return async () => expect(await statsPidAt(socketPath)).toBe(other.pid);
  },
  "a program that replies with the text ECONNREFUSED": async (
    daemonPath: string,
    socketPath: string,
    tracked: ChildProcess[],
  ) => {
    const other = await anotherDaemonAt(daemonPath, socketPath, tracked, "ECONNREFUSED");
    return async () => expect(await statsPidAt(socketPath)).toBe(other.pid);
  },
  "a program that never answers": async (
    _daemonPath: string,
    socketPath: string,
    _tracked: ChildProcess[],
    openServers: Server[],
  ) => {
    const server = createServer().listen(socketPath);
    openServers.push(server);
    await once(server, "listening");
    return () => checkConnectionAt(socketPath);
  },
};

function daemonLeft() {
  copy.writeState("MODE=clone\nHEAD=abcdef\nDAEMON_PID=2147483647\nSEARCH_VIA=daemon\n");
}

function createDaemonCopy() {
  const localCopy = verificationCheckout({
    psql: "#!/bin/sh\necho 1\n",
    dropdb: "#!/bin/sh\n",
    npm: `#!/bin/sh
echo "$*" >>"$FAKE_PG"
if [ "$3" = searchd:snapshot ]; then
  path=$(dirname "$6")/search.sock
  if [ -S "$path.next" ]; then mv "$path.next" "$path"; fi
fi
`,
    npx: "#!/bin/sh\nexit 1\n",
  });
  for (const file of ["card-database-tests.mjs", "call.mjs"]) {
    copyFileSync(
      new URL(`../src/tools/${file}`, import.meta.url),
      join(localCopy.checkout, "src/tools", file),
    );
  }
  const localDaemon = join(localCopy.checkout, "searchd/target/release/lcb-search");
  mkdirSync(dirname(localDaemon), { recursive: true });
  writeFileSync(localDaemon, DAEMON, { mode: 0o755 });
  const localSocket = join(dirname(localCopy.state), "search.sock");
  const localOthers: ChildProcess[] = [];
  const localServers: Server[] = [];
  return {
    copy: localCopy,
    daemon: localDaemon,
    socket: localSocket,
    others: localOthers,
    servers: localServers,
    daemonLeft: () =>
      localCopy.writeState("MODE=clone\nHEAD=abcdef\nDAEMON_PID=2147483647\nSEARCH_VIA=daemon\n"),
    deadSocket: () => {
      const killed = `require("node:net").createServer().listen(${JSON.stringify(localSocket)},
        () => process.kill(process.pid, "SIGKILL"))`;
      spawnSync(process.execPath, ["-e", killed]);
      expect(existsSync(localSocket), "the killed program's socket").toBe(true);
    },
    listen: (listener: keyof typeof LISTENERS) =>
      LISTENERS[listener](localDaemon, localSocket, localOthers, localServers),
    teardown: () => {
      for (const other of localOthers) process.kill(-other.pid!, "SIGKILL");
      for (const server of localServers) server.close();
      localOthers.length = 0;
      localServers.length = 0;
      if (existsSync(localCopy.state)) {
        const pid = /^DAEMON_PID=(\d+)$/m.exec(readFileSync(localCopy.state, "utf8"))?.[1];
        if (pid && pid !== "2147483647") localCopy.verify("daemon", "stop");
      }
      localCopy.cleanup();
    },
  };
}

function setupCopy() {
  const local = createDaemonCopy();
  copy = local.copy;
  daemon = local.daemon;
  socket = local.socket;
  others = local.others;
  servers = local.servers;
}

function teardownCopy() {
  for (const other of others) process.kill(-other.pid!, "SIGKILL");
  for (const server of servers) server.close();
  others = [];
  servers = [];
  if (existsSync(copy.state)) {
    const pid = /^DAEMON_PID=(\d+)$/m.exec(readFileSync(copy.state, "utf8"))?.[1];
    if (pid && pid !== "2147483647") copy.verify("daemon", "stop");
  }
  copy.cleanup();
}

describe.runIf(linux)("lcb-verify's search daemon activity probes", () => {
  beforeAll(() => {
    setupCopy();
    const start = copy.verify("daemon", "start");
    expect(start.code, start.out).toBe(0);
  });

  afterAll(teardownCopy);

  // Script the two stats replies after startup so no test has to race a real restart.
  const changed = "PID changed between stats probes. Reply count unverified.";
  const invalid = "invalid reply counters. Reply count unverified.";
  const unavailable = "stats probe failed on ";
  it.each([
    { before: 2, after: { pid: 2147483647, served: 0 }, expected: changed },
    { before: 2, after: { pid: 2147483647, served: 4 }, expected: changed },
    { before: 2, after: { served: 0 }, expected: invalid },
    { before: 2, after: { served: 2 }, expected: invalid },
    { before: -1, after: { served: 4 }, expected: invalid },
    { before: 2, after: { served: "4" }, expected: invalid },
    { before: 2, after: { served: Number.MAX_SAFE_INTEGER + 1 }, expected: invalid },
    { before: 2, after: { served: 3 }, expected: "reply count during this command was 0 " },
    { before: 2, after: { served: 4 }, expected: "reply count during this command was 1 " },
    { before: null, after: { served: 4 }, expected: unavailable },
    { before: 2, after: { served: null }, expected: unavailable },
    { before: 2, after: { ok: false }, expected: unavailable },
  ])("records daemon activity from $before to $after", ({ before, after, expected }) => {
    const plan = socket + ".stats";
    const evidenceFile = join(dirname(socket), "evidence/02-probe.txt");
    rmSync(evidenceFile, { force: true });
    writeFileSync(plan, JSON.stringify({ probes: 0, replies: [{ served: before }, after] }));

    const result = copy.verify("run", "probe", "--", "sh", "-c", "echo out; echo err >&2; exit 17");
    expect(result.code, result.out).toBe(17);
    expect(result.stdout).toBe("out\n");
    expect(result.out).toContain("out\nerr\n[exit 17, kept in ");
    expect(JSON.parse(readFileSync(plan, "utf8")).probes).toBe(before === null ? 1 : 2);
    const evidence = readFileSync(evidenceFile, "utf8");
    expect(evidence).toContain("exit code: 17\n--- stdout ---\nout\n--- stderr ---\nerr\n");
    expect(evidence).toContain(`search daemon: ${expected}`);
  });
});

describe.runIf(linux)("lcb-verify's search daemon socket", () => {
  beforeEach(setupCopy);
  afterEach(teardownCopy);

  it("reports a reachable daemon's reply count without crediting it for a lookup", () => {
    for (const path of ["searchd/src", "src/db/search"]) {
      mkdirSync(join(copy.checkout, path), { recursive: true });
    }
    for (const file of ["Cargo.toml", "Cargo.lock"]) {
      writeFileSync(join(copy.checkout, "searchd", file), "");
    }
    const start = copy.verify("daemon", "start");
    expect(start.code, start.out).toBe(0);
    const status = copy.verify("daemon", "status");
    expect(status.code, status.out).toBe(0);
    expect(status.out).toContain(
      `answered a stats probe on ${socket}, snapshot generation g1 (1 MiB)`,
    );
    expect(status.out).toMatch(/\d+ total replies .*probes.*errors/);

    // The fixture's publish command never contacts the daemon.
    const evidence = readFileSync(join(dirname(socket), "evidence/01-initial-publish.txt"), "utf8");
    expect(evidence).toMatch(
      /^search daemon: reply count during this command was 0 .*other traffic.*errors/m,
    );
  });

  it("keeps the socket configured after stop and describes fallback as conditional", () => {
    daemonLeft();
    const stop = copy.verify("daemon", "stop");
    expect(stop.code, stop.out).toBe(0);
    expect(stop.out).toContain(`still configured for ${socket}`);
    const status = copy.verifyWith({ LCB_SEARCH_FALLBACK: "off" }, "daemon", "status");
    expect(status.code, status.out).toBe(1);
    expect(status.out).toContain(`daemon DOWN: stats probe failed on ${socket}`);
    for (const { out } of [stop, status]) {
      expect(out).toContain("Postgres by default");
      expect(out).toContain("LCB_SEARCH_FALLBACK=off");
      expect(out).toContain("daemon start");
      expect(out).not.toMatch(/Postgres answers|with a warning/);
    }
  });

  it.each([
    { fallback: undefined, code: 0 },
    { fallback: "off", code: 1 },
  ])(
    "records a failed probe separately from exit $code with fallback $fallback",
    ({ fallback, code }) => {
      daemonLeft();
      const result = copy.verifyWith(
        { LCB_SEARCH_FALLBACK: fallback },
        "run",
        "lookup",
        "--",
        "sh",
        "-c",
        'test "$LCB_SEARCH_FALLBACK" != off && echo Bolt',
      );
      expect(result.code, result.out).toBe(code);
      expect(result.stdout).toBe(code === 0 ? "Bolt\n" : "");
      const evidence = readFileSync(join(dirname(socket), "evidence/01-lookup.txt"), "utf8");
      expect(evidence).toContain(
        `search daemon: stats probe failed on ${socket}. Search path unverified.\nexit code: ${code}\n--- stdout ---\n`,
      );
      expect(evidence).not.toContain("Postgres answered");
    },
  );

  it("records the run's configuration even for a command that does no search", () => {
    const result = copy.verify("run", "noop", "--", "printf", "{}");
    expect(result.code, result.out).toBe(0);
    expect(result.stdout).toBe("{}");
    const evidence = readFileSync(join(dirname(socket), "evidence/01-noop.txt"), "utf8");
    expect(evidence).toContain("search daemon: no socket configured for this run\nexit code: 0");
    expect(evidence).toContain("--- stdout ---\n{}\n--- stderr ---\n");
  });

  it("publishes to the daemon it started, and stops and starts it again", () => {
    for (const round of [1, 2]) {
      const start = copy.verify("daemon", "start");
      expect(start.code, start.out).toBe(0);
      expect(start.out).toContain(`search daemon ready on ${socket}`);
      expect(published()).toBe(round);

      const again = copy.verify("daemon", "start");
      expect(again.code, again.out).toBe(0);
      expect(again.out).toContain("already running");
      expect(published()).toBe(round);

      const stop = copy.verify("daemon", "stop");
      expect(stop.code, stop.out).toBe(0);
      expect(stop.out).toContain("stopped the search daemon");
      expect(existsSync(socket), "the stopped daemon's socket").toBe(false);
    }
  }, 30_000);

  it("won't start or publish while another daemon answers on the run's socket", async () => {
    const other = await anotherDaemon();
    const start = copy.verify("daemon", "start");
    expect(start.code, start.out).toBe(1);
    expect(start.out).toContain(`NOT OURS: pid ${other.pid}`);
    expect(start.out).not.toContain("search daemon ready");
    expect(published()).toBe(0);
    expect(await statsPid()).toBe(other.pid);
    expect(existsSync(copy.pg), "no build or snapshot should run").toBe(false);
  }, 30_000);

  it("identifies the answering daemon even after this run's daemon left", async () => {
    daemonLeft();
    const other = await anotherDaemon();
    const status = copy.verify("daemon", "status");
    expect(status.code, status.out).toBe(1);
    expect(status.out).toContain(`NOT OURS: pid ${other.pid}`);
  });

  it("checks the owner again if another daemon claims the socket during the build", async () => {
    const other = await anotherDaemon();
    renameSync(socket, socket + ".next");
    const start = copy.verify("daemon", "start");
    expect(start.code, start.out).toBe(1);
    expect(start.out).toContain(`NOT OURS: pid ${other.pid}`);
    expect(published()).toBe(0);
    expect(await statsPid()).toBe(other.pid);
  });

  it("won't point a command or a new site at a replacement daemon", async () => {
    daemonLeft();
    const other = await anotherDaemon();
    const commands = [
      ["run", "publish", "--", "npm", "run", "-s", "searchd:publish"],
      ["web", "start"],
    ];
    for (const args of commands) {
      const result = copy.verify(...args);
      expect.soft(result.code, result.out).toBe(1);
      expect.soft(result.out).toContain(`NOT OURS: pid ${other.pid}`);
    }
    expect(published()).toBe(0);
  });

  it("refuses to reuse or refresh a replacement while the original process is still alive", async () => {
    const start = copy.verify("daemon", "start");
    expect(start.code, start.out).toBe(0);
    unlinkSync(socket);
    const other = await anotherDaemon();
    for (const command of ["start", "snapshot"]) {
      const result = copy.verify("daemon", command);
      expect.soft(result.code, result.out).toBe(1);
      expect.soft(result.out).toContain(`NOT OURS: pid ${other.pid}`);
    }
    expect(published()).toBe(1);
    expect(await statsPid()).toBe(other.pid);
  });
});

describe.runIf(linux).concurrent("lcb-verify's search daemon socket cleanup", () => {
  describe.concurrent.each([[["daemon", "stop"]], [["cleanup"]]])("%j", (command) => {
    it.concurrent.each(Object.keys(LISTENERS) as (keyof typeof LISTENERS)[])(
      "leaves the socket alone when %s took it after the run's daemon left",
      async (listener) => {
        const local = createDaemonCopy();
        try {
          local.daemonLeft();
          const stillListens = await local.listen(listener);
          const before = statSync(local.socket).ino;

          const result = await local.copy.verifyAsync(...command);
          expect(result.code, result.out).toBe(0);
          expect(existsSync(local.socket), result.out).toBe(true);
          expect(statSync(local.socket).ino).toBe(before);
          await stillListens();
        } finally {
          local.teardown();
        }
      },
      30_000,
    );

    it.concurrent("removes a socket nothing listens on", async () => {
      const local = createDaemonCopy();
      try {
        local.daemonLeft();
        local.deadSocket();

        const result = await local.copy.verifyAsync(...command);
        expect(result.code, result.out).toBe(0);
        expect(existsSync(local.socket), result.out).toBe(false);
      } finally {
        local.teardown();
      }
    });

    it.concurrent("preserves an unrelated file on the socket path", async () => {
      const local = createDaemonCopy();
      try {
        local.daemonLeft();
        writeFileSync(local.socket, "unrelated");
        const result = await local.copy.verifyAsync(...command);
        expect(result.code, result.out).toBe(0);
        expect(readFileSync(local.socket, "utf8")).toBe("unrelated");
      } finally {
        local.teardown();
      }
    });

    it.concurrent("leaves the socket alone while a daemon holds its lock to replace it", async () => {
      const local = createDaemonCopy();
      try {
        local.daemonLeft();
        local.deadSocket();
        const lock = `${local.socket}.lock`;
        local.others.push(
          spawn("flock", ["-o", lock, "sleep", "60"], { detached: true, stdio: "ignore" }),
        );
        await vi.waitFor(() => expect(spawnSync("flock", ["-n", lock, "true"]).status).toBe(1));

        const result = await local.copy.verifyAsync(...command);
        expect(result.code, result.out).toBe(0);
        expect(existsSync(local.socket), result.out).toBe(true);
      } finally {
        local.teardown();
      }
    }, 30_000);
  });
});

const READ_SETTINGS =
  'console.log(JSON.stringify(process.env, ["PGHOST","PGPORT","DATABASE_URL","LCB_SEARCH_SOCKET","LCB_SEARCH_STANDBY_SOCKET","LCB_SEARCH_SNAPSHOT","LCB_DB_IDLE_CONNECTIONS"]))';
const HOST = "/srv/.lcb proof/pg's $(printf wrong) & `printf wrong`;";

function shellAfter(output: string) {
  const shell = spawnSync(
    "bash",
    ["-c", 'eval "$1" && node -e "$2"', "bash", output, READ_SETTINGS],
    {
      env: {
        NODE_ENV: "test",
        PATH: process.env.PATH,
        PGHOST: "/elsewhere",
        PGPORT: "6543",
        DATABASE_URL: "postgresql:///localcardboard",
        LCB_SEARCH_SOCKET: "/elsewhere/search.sock",
        LCB_SEARCH_STANDBY_SOCKET: "/elsewhere/standby.sock",
        LCB_SEARCH_SNAPSHOT: "/elsewhere/search.lcb-snap.bin",
        LCB_DB_IDLE_CONNECTIONS: "keep",
      },
      encoding: "utf8",
    },
  );
  expect(shell.status, shell.stderr).toBe(0);
  return JSON.parse(shell.stdout);
}

function handedOver(source: Record<string, string | undefined>) {
  const env = copy.verifyWith(source, "env");
  expect(env.code, env.out).toBe(0);
  const command = copy.verifyWith(source, "run", "vars", "--", "node", "-e", READ_SETTINGS);
  expect(command.code, command.out).toBe(0);
  const received = shellAfter(env.stdout);
  expect(received).toEqual(JSON.parse(command.stdout));
  return received;
}

describe.runIf(linux)("lcb-verify env", () => {
  beforeEach(setupCopy);
  afterEach(teardownCopy);

  it.each(["down", "running"])(
    "hands another shell the run's port and paths while the run's daemon is %s",
    (status) => {
      if (status === "down") daemonLeft();
      else expect(copy.verify("daemon", "start").code).toBe(0);
      expect(
        handedOver({
          PGHOST: HOST,
          PGPORT: "5499",
          LCB_SEARCH_STANDBY_SOCKET: "@other",
          LCB_DB_IDLE_CONNECTIONS: "keep",
        }),
      ).toMatchObject({
        PGHOST: HOST,
        PGPORT: "5499",
        LCB_SEARCH_SOCKET: socket,
        LCB_SEARCH_STANDBY_SOCKET: "",
        LCB_SEARCH_SNAPSHOT: join(dirname(socket), "search.lcb-snap.bin"),
        LCB_DB_IDLE_CONNECTIONS: "",
      });
    },
    30_000,
  );

  it("drops the other shell's port when the run used Postgres's default", () => {
    const received = handedOver({ PGHOST: "/srv/pg", PGPORT: undefined });
    expect(received).not.toHaveProperty("PGPORT");
    expect(received).toMatchObject({ LCB_SEARCH_SOCKET: "", LCB_SEARCH_SNAPSHOT: "" });
  });

  it("preserves an empty port and a multiline socket directory", () => {
    const source = { PGHOST: "/srv/québec\nfolder", PGPORT: "" };
    expect(handedOver(source)).toMatchObject(source);
  });

  it("prints nothing to evaluate and fails while another daemon answers", async () => {
    daemonLeft();
    const other = await anotherDaemon();
    const env = copy.verifyWith({ PGHOST: HOST, PGPORT: "5499" }, "env");
    expect(env.code, env.out).toBe(1);
    expect(env.stdout).toBe("");
    expect(env.out).toContain(`NOT OURS: pid ${other.pid}`);
  });
});

const SNAPSHOT_DAEMON = `#!/usr/bin/env node
const fs = require("node:fs");
const net = require("node:net");
const snap = process.argv[process.argv.indexOf("--snapshot") + 1];
const path = process.argv[process.argv.indexOf("--socket") + 1];
const generation = JSON.parse(fs.readFileSync(snap, "utf8")).generation;
let served = 0;
const serve = () => net.createServer((conn) => {
  let got = Buffer.alloc(0);
  conn.on("data", (chunk) => {
    got = Buffer.concat([got, chunk]);
    while (got.length >= 4 && got.length >= 4 + got.readUInt32LE(0)) {
      const req = JSON.parse(got.toString("utf8", 4, 4 + got.readUInt32LE(0)));
      got = got.subarray(4 + got.readUInt32LE(0));
      const fields = req.op === "stats" ? { pid: process.pid, snapshotBytes: 1048576, served } : {};
      const reply = { id: req.id, ok: true, ...fields, generation };
      const body = Buffer.from(JSON.stringify(reply));
      const head = Buffer.alloc(4);
      head.writeUInt32LE(body.length);
      served++;
      conn.write(Buffer.concat([head, body]));
    }
  });
}).listen(path);
net.connect({ path })
  .on("connect", () => process.exit(1))
  .on("error", () => { fs.rmSync(path, { force: true }); serve(); });
`;

describe.runIf(linux)("lcb-verify's single-build publication", () => {
  const OLD_GEN = "a".repeat(64);
  const BUILT_GEN = "b".repeat(64);

  function snapshotHarness() {
    const harness = verificationCheckout({
      psql: `#!/bin/sh
sql="$*"
case "$sql" in
*"SELECT concat_ws('|', revision, published_revision, coalesce(generation, ''))"*"FROM search_publication WHERE id = 1"*) cat "$FAKE_PG/pub_row" ;;
*"UPDATE search_publication"*) [ ! -e "$FAKE_PG/update_fails" ] || exit 1; printf '%s' "$sql" | tr '\n' ' ' >>"$FAKE_PG/sql_updates"; printf '\n' >>"$FAKE_PG/sql_updates" ;;
*) echo 1 ;;
esac
`,
      npm: `#!/bin/sh
echo "$*" >>"$FAKE_PG/npm_calls"
if [ "$3" = searchd:snapshot ]; then
  printf '%s' '{"generation":"${BUILT_GEN}"}' >"$6"
  # An import during the build. Only what was there before the build may be recorded.
  echo "9|9|${"c".repeat(64)}" >"$FAKE_PG/pub_row"
fi
`,
      npx: "#!/bin/sh\nexit 1\n",
    });
    mkdirSync(harness.pg, { recursive: true });
    for (const file of ["card-database-tests.mjs", "call.mjs"]) {
      copyFileSync(
        new URL(`../src/tools/${file}`, import.meta.url),
        join(harness.checkout, "src/tools", file),
      );
    }
    const bin = join(harness.checkout, "searchd/target/release/lcb-search");
    mkdirSync(dirname(bin), { recursive: true });
    writeFileSync(bin, SNAPSHOT_DAEMON, { mode: 0o755 });
    const npmCalls = () =>
      existsSync(join(harness.pg, "npm_calls"))
        ? readFileSync(join(harness.pg, "npm_calls"), "utf8").trim().split("\n")
        : [];
    const sqlUpdates = () =>
      existsSync(join(harness.pg, "sql_updates"))
        ? readFileSync(join(harness.pg, "sql_updates"), "utf8").trim().split("\n")
        : [];
    return { harness, npmCalls, sqlUpdates };
  }

  it("leaves the first record to the publisher when its own fails", () => {
    const { harness, npmCalls, sqlUpdates } = snapshotHarness();
    writeFileSync(join(harness.pg, "pub_row"), `4|3|${OLD_GEN}\n`);
    writeFileSync(join(harness.pg, "update_fails"), "");
    try {
      const start = harness.verify("daemon", "start");
      expect(start.code, start.out).toBe(0);
      expect(sqlUpdates()).toEqual([]);
      expect(npmCalls().filter((line) => line.includes("run -s searchd:publish"))).toHaveLength(1);
    } finally {
      harness.verify("daemon", "stop");
      harness.cleanup();
    }
  });

  it.each([
    { state: "already published", row: `3|3|${OLD_GEN}\n`, was: OLD_GEN },
    { state: "waiting to be published", row: `4|3|${OLD_GEN}\n`, was: OLD_GEN },
    { state: "never published", row: "1|0|\n", was: "" },
  ])("builds and records its own snapshot when the copy's data was $state", ({ row, was }) => {
    const { harness, npmCalls, sqlUpdates } = snapshotHarness();
    writeFileSync(join(harness.pg, "pub_row"), row);
    const [revision, published] = row.split("|");
    try {
      const start = harness.verify("daemon", "start");
      expect(start.code, start.out).toBe(0);
      expect(start.out).toContain(`snapshot generation ${BUILT_GEN}`);
      expect(npmCalls().filter((line) => line.includes("run -s searchd:snapshot"))).toHaveLength(1);
      expect(npmCalls().filter((line) => line.includes("run -s searchd:publish"))).toHaveLength(1);
      expect(sqlUpdates()).toHaveLength(1);
      expect(sqlUpdates()[0]).toContain(
        `published_revision = ${revision}, generation = '${BUILT_GEN}'`,
      );
      expect(sqlUpdates()[0]).toMatch(
        new RegExp(
          `published_revision = ${published}\\s+AND generation IS NOT DISTINCT FROM NULLIF\\('${was}', ''\\)`,
        ),
      );
      expect(sqlUpdates()[0]).toContain("pg_try_advisory_xact_lock");
    } finally {
      harness.verify("daemon", "stop");
      harness.cleanup();
    }
  });
});
