import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { developmentDatabaseProblem } from "@/db/search/dev-stock";
import { API_ROOT, apiBin } from "@/tools/api-paths";
import { runs } from "./runs";

// The commands themselves, each started as `npm run` starts it. Their DATABASE_URL names a
// stand-in for Postgres that counts who connects and hangs up, so no command here can read or
// write a database.

const connected = { socket: 0, tcp: 0 };
let onConnection = () => {};
let folder: string;
let port: number;
const servers: Server[] = [];

async function countConnections(to: keyof typeof connected, at: number | string) {
  const server = createServer((socket) => {
    connected[to] += 1;
    onConnection();
    socket.on("error", () => {});
    socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if (typeof at === "string") server.listen(at, resolve);
    else server.listen(at, "127.0.0.1", resolve);
  });
  return server;
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lcb-command-lines-"));
  port = ((await countConnections("tcp", 0)).address() as AddressInfo).port;
  await countConnections("socket", join(folder, `.s.PGSQL.${port}`));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  await rm(folder, { recursive: true, force: true });
});

interface Ran {
  status: number;
  stdout: string;
  stderr: string;
}

function run(file: string, args: string[], env: Record<string, string>): Promise<Ran> {
  return new Promise((resolve) => {
    const options = { cwd: API_ROOT, env: { ...process.env, ...env }, timeout: 20_000 };
    execFile(apiBin("tsx"), [file, ...args], options, (error, stdout, stderr) => {
      resolve({ status: error ? Number(error.code ?? -1) : 0, stdout, stderr });
    });
  });
}

const socketUrl = () => `postgresql:///lcb_nobody?host=${encodeURIComponent(folder)}&port=${port}`;

interface Command {
  name: string;
  file: string;
  texts: string[];
  switches: string[];
  searches: boolean;
}

// Each command's flags: those that take a value, and those that don't.
const COMMANDS: Command[] = [
  {
    name: "search",
    file: "src/db/search/command.ts",
    texts: ["page", "place", "miles", "hide"],
    switches: ["each", "every-word", "ids"],
    searches: true,
  },
  {
    name: "side-by-side",
    file: "src/tools/side-by-side.ts",
    texts: ["only", "concurrency"],
    switches: ["ours", "ask-again"],
    searches: false,
  },
  {
    name: "scryfall:search",
    file: "src/tools/scryfall-search.ts",
    texts: ["names", "unique"],
    switches: ["extras", "printings", "ids", "all-games", "ask-again"],
    searches: true,
  },
  {
    name: "dev-stock",
    file: "src/db/search/dev-stock.ts",
    texts: [],
    switches: [],
    searches: false,
  },
];

// An argument list the command's flags don't allow, with what its error must name.
function refusedList({ texts, switches, searches }: Command) {
  const known = [...texts, ...switches];
  const fine = fc.oneof(
    ...(switches.length ? [fc.constantFrom(...switches).map((name) => [`--${name}`])] : []),
    ...(texts.length ? [fc.constantFrom(...texts).map((name) => [`--${name}`, "1"])] : []),
    ...(searches ? [fc.constantFrom("bolt", "t:goblin", "-is:digital").map((text) => [text])] : []),
    fc.constant([] as string[]),
  );
  const unknown = fc
    .oneof(fc.constantFrom("help", "nope", "force"), fc.stringMatching(/^[a-z]{2,9}$/))
    .filter((name) => !known.includes(name) && !known.some((each) => name === `no-${each}`))
    .map((name) => ({ args: [`--${name}`], names: `--${name}`, last: false }));
  const wrong = fc.oneof(
    { arbitrary: unknown, weight: 3 },
    ...(switches.length
      ? [
          fc
            .constantFrom(...switches)
            .map((name) => ({ args: [`--${name}=1`], names: `--${name}`, last: false })),
        ]
      : []),
    ...(texts.length
      ? [
          fc
            .constantFrom(...texts)
            .map((name) => ({ args: [`--${name}`], names: `--${name}`, last: true })),
        ]
      : []),
    ...(searches
      ? []
      : [
          fc
            .constantFrom("bolt", "test-downtown", "")
            .map((text) => ({ args: [text], names: `'${text}'`, last: false })),
          fc.constantFrom("-h", "-f").map((flag) => ({ args: [flag], names: flag, last: false })),
        ]),
  );
  return fc
    .tuple(fc.array(fine, { maxLength: 2 }), wrong, fc.array(fine, { maxLength: 2 }))
    .map(([before, { args, names, last }, after]) => ({
      args: [...before.flat(), ...args, ...(last ? [] : after.flat())],
      names,
    }));
}

describe("a command given arguments it doesn't take", () => {
  // LOC-56: a wrong flag printed a Node stack trace, and dev-stock ignored its arguments and
  // rewrote the made-up stock, on --help too.
  it("says so in one line and exits with 1, printing nothing else and connecting to nothing (LOC-56)", async () => {
    const lists = fc.tuple(...COMMANDS.map(refusedList));
    await fc.assert(
      fc.asyncProperty(lists, async (each) => {
        connected.socket = 0;
        const ran = await Promise.all(
          COMMANDS.map(({ file }, i) => run(file, each[i]!.args, { DATABASE_URL: socketUrl() })),
        );
        for (const [i, { status, stdout, stderr }] of ran.entries()) {
          const { name } = COMMANDS[i]!;
          const said = stderr.replace(/\n$/, "");
          expect({ name, status, stdout, lines: said.split("\n").length, said }).toEqual({
            name,
            status: 1,
            stdout: "",
            lines: 1,
            said: expect.stringContaining(each[i]!.names) as string,
          });
          expect(said.startsWith(`${name}: `), said).toBe(true);
        }
        expect(connected.socket).toBe(0);
      }),
      {
        ...runs(2),
        examples: [
          [
            [
              { args: ["--nope", "bolt"], names: "--nope" },
              { args: ["--ours=yes"], names: "--ours" },
              { args: ["bolt", "--names"], names: "--names" },
              { args: ["--help"], names: "--help" },
            ],
          ],
        ],
      },
    );
  }, 60_000);
});

describe("npm run dev-stock", () => {
  // How the address can name where Postgres is, and what PGHOST adds. Each part names the
  // stand-in's socket folder or its TCP address.
  type Place = "socket" | "tcp" | "nowhere";
  const place = fc.constantFrom<Place>("socket", "tcp", "nowhere");
  const parts = fc.record({
    authority: place,
    query: fc.array(
      place.filter((each) => each !== "nowhere"),
      { maxLength: 2 },
    ),
    pghost: place,
    portIn: fc.constantFrom("query", "environment"),
  });
  type Parts = typeof parts extends fc.Arbitrary<infer T> ? T : never;

  function addressOf({ authority, query, pghost, portIn }: Parts) {
    const at = { socket: encodeURIComponent(folder), tcp: "127.0.0.1", nowhere: "" };
    const params = [
      ...query.map((each) => `host=${at[each]}`),
      ...(portIn === "query" ? [`port=${port}`] : []),
      "application_name=stock",
    ];
    return {
      url: `postgresql://${at[authority]}/lcb_nobody?${params.join("&")}`,
      env: {
        PGHOST: pghost === "socket" ? folder : at[pghost],
        PGPORT: portIn === "environment" ? String(port) : "",
      },
    };
  }

  // #486: the loader read the address itself, so it refused a socket named in ?host= and
  // could let a TCP address through.
  it("allows an address exactly when the driver opens a local socket for it (#486)", async () => {
    const reached = { socket: 0, tcp: 0 };
    await fc.assert(
      fc.asyncProperty(parts, async (each) => {
        const { url, env } = addressOf(each);
        vi.stubEnv("PGHOST", env.PGHOST || undefined);
        vi.stubEnv("PGPORT", env.PGPORT || undefined);
        Object.assign(connected, { socket: 0, tcp: 0 });
        const client = postgres(url, { max: 1, connect_timeout: 2 });
        const problem = developmentDatabaseProblem(client.options.path);
        // The driver tries a dropped connection again for a while, so the first one settles it.
        const first = new Promise<void>((resolve) => (onConnection = resolve));
        const query = client`SELECT 1`.catch(() => {});
        await Promise.race([first, query]);
        await client.end({ timeout: 0 });
        await query;

        expect(connected.socket > 0).not.toBe(connected.tcp > 0);
        const by = connected.socket > 0 ? "socket" : "tcp";
        reached[by] += 1;
        expect({ by, problem }).toEqual({
          by,
          problem:
            by === "socket"
              ? null
              : "made-up stock goes only into a database on this machine's local socket",
        });
      }),
      runs(60),
    );
    expect(Math.min(reached.socket, reached.tcp)).toBeGreaterThan(5);
  });

  it("connects to nothing when its driver would use TCP, whatever PGHOST and the address name (#486)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(parts, { minLength: 3, maxLength: 3 }), async (several) => {
        const opened = [];
        for (const each of several) {
          const { url, env } = addressOf(each);
          vi.stubEnv("PGHOST", env.PGHOST || undefined);
          vi.stubEnv("PGPORT", env.PGPORT || undefined);
          const client = postgres(url);
          opened.push({ url, env, local: Boolean(client.options.path) });
          await client.end({ timeout: 0 });
        }
        vi.unstubAllEnvs();
        Object.assign(connected, { socket: 0, tcp: 0 });
        const ran = await Promise.all(
          opened.map(({ url, env }) =>
            run("src/db/search/dev-stock.ts", [], { ...env, DATABASE_URL: url }),
          ),
        );
        for (const [i, { status, stdout, stderr }] of ran.entries()) {
          expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
          expect(stderr.includes("goes only into a database on this machine's local socket")).toBe(
            !opened[i]!.local,
          );
        }
        expect(connected.tcp).toBe(0);
        expect(connected.socket > 0).toBe(opened.some(({ local }) => local));
      }),
      {
        ...runs(1),
        examples: [
          [
            [
              { authority: "nowhere", query: ["socket"], pghost: "nowhere", portIn: "query" },
              { authority: "nowhere", query: ["tcp"], pghost: "socket", portIn: "query" },
              { authority: "tcp", query: [], pghost: "socket", portIn: "environment" },
            ],
          ],
        ],
      },
    );
  }, 60_000);
});
