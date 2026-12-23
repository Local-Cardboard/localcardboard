// Which database a test run may use, and what it calls its own.
import fc from "fast-check";
import pg from "pg";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { API_ROOT } from "@/tools/api-paths";
import { commandWords } from "@/tools/call.mjs";
import { openTestDatabase } from "../db";
import {
  assertSafeTestDatabase,
  chooseTestDatabase,
  databaseName,
  localBaseDatabaseName,
  staleTestDatabases,
} from "../test-database";
import { maintenanceUrl, workerDatabaseUrl } from "../worker-databases";
import { runs } from "./runs";

afterEach(() => {
  vi.unstubAllEnvs();
});

const bytes = (text: string) => Buffer.byteLength(text);

// The database each client would open. Neither connects until it is asked something.
// postgres.js sends each option it doesn't know last, so a database option beats the path.
const readByPostgresJs = (url: string) => {
  const { connection, database } = postgres(url).options;
  return (connection as { database?: string }).database ?? database;
};
const readByNodePostgres = (url: string) => new pg.Client({ connectionString: url }).database;

// Each letter as itself, in capitals, or percent-encoded.
const spelled = (name: string) =>
  fc
    .array(fc.constantFrom("as is", "capital", "encoded"), {
      minLength: name.length,
      maxLength: name.length,
    })
    .map((ways) => {
      const letters = [...name].map((letter, i) =>
        ways[i] === "capital" ? letter.toUpperCase() : letter,
      );
      const written = letters.map((letter, i) =>
        ways[i] === "encoded" || !/[\w-]/.test(letter)
          ? [...Buffer.from(letter)]
              .map((byte) => `%${byte.toString(16).padStart(2, "0")}`)
              .join("")
          : letter,
      );
      return { name: letters.join(""), written: written.join("") };
    });

const REFUSED = ["localcardboard", "lcb_verify", "lcb_verify_demo", "lcb_verify_"];
const ALLOWED = [
  "localcardboard_test",
  "my_localcardboard",
  "lcb_verifying",
  "lcb_test_localcardboard",
  "lcb-verify",
  "ci",
  "é.日",
];
const databaseSpelling = fc
  .oneof(
    fc.constantFrom(...REFUSED),
    fc.constantFrom(...ALLOWED),
    fc.stringMatching(/^[a-z_]{1,9}$/),
  )
  .chain(spelled);

// The name in the path, or in the last of several database options, which postgres.js uses.
const databaseUrl = fc
  .record({
    names: fc.array(databaseSpelling, { minLength: 1, maxLength: 3 }),
    server: fc.constantFrom(
      "",
      "localhost",
      "dev:secret@localhost:5432",
      "%2Fvar%2Frun%2Fpostgresql",
    ),
    before: fc.constantFrom("", "host=/var/run/postgresql&", "application_name=a%20b&"),
    after: fc.constantFrom("", "&sslmode=disable", "&connect_timeout=5"),
  })
  .map(({ names, server, before, after }) => {
    const [path, ...options] = names;
    const databases = options.map(({ written }) => `&database=${written}`).join("");
    const query = `${before}x=1${databases}${after}`;
    return { name: names.at(-1)!.name, url: `postgresql://${server}/${path!.written}?${query}` };
  });

const isRefused = (name: string) => /^(localcardboard|lcb_verify(_.*)?)$/is.test(name);

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return "";
  } catch (error) {
    return String(error);
  }
}

describe("a DATABASE_URL", () => {
  // An address in another spelling, or naming a verify copy, passed the check, and tests
  // empty the tables they touch (#780).
  it("is refused, before anything connects, exactly when postgres.js would open the card database or a verify copy", async () => {
    const refusedRuns = { count: 0, total: 0 };
    await fc.assert(
      fc.asyncProperty(databaseUrl, async ({ name, url }) => {
        expect(readByPostgresJs(url)).toBe(name);
        const refused = isRefused(name) ? `never point DATABASE_URL at ${name}.` : "";
        refusedRuns.total++;
        if (refused) refusedRuns.count++;
        const tries: (() => Promise<unknown>)[] = [
          async () => assertSafeTestDatabase(url),
          async () => chooseTestDatabase({ DATABASE_URL: url }, "checkout", true),
        ];
        if (refused) {
          vi.stubEnv("DATABASE_URL", url);
          tries.push(() => openTestDatabase());
        }
        for (const attempt of tries) {
          if (refused) expect(await refusal(attempt)).toContain(refused);
          else expect(await refusal(attempt)).toBe("");
        }
        vi.unstubAllEnvs();
      }),
      {
        ...runs(200),
        examples: [
          [{ name: "localcardboard", url: "postgresql:///%6cocalcardboard" }],
          [{ name: "localcardboard", url: "postgresql:///mine?database=localcardboard" }],
          [{ name: "mine", url: "postgresql:///localcardboard?database=mine" }],
        ],
      },
    );
    expect(refusedRuns.count / refusedRuns.total).toBeGreaterThan(0.2);
  }, 120_000);

  // Quotes around the address hid it from the first check (#404, #412, #413).
  it("is read as the shell reads it, however a command line quotes it", () => {
    const single = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
    const quotings = [
      single,
      (text: string) => `"${text.replace(/[$`"\\]/g, "\\$&")}"`,
      (text: string) => `$'${text.replace(/[\\']/g, "\\$&").replaceAll("\n", "\\n")}'`,
      (text: string) =>
        [...text].map((c) => (/[\w=:/.]/.test(c) ? c : c === "\n" ? single(c) : `\\${c}`)).join(""),
    ];
    const quoted = (word: fc.Arbitrary<string[]>) =>
      fc
        .tuple(word, fc.array(fc.nat(quotings.length - 1), { minLength: 1, maxLength: 4 }))
        .map(([parts, ways]) => ({
          word: parts.join(""),
          written: parts.map((part, i) => quotings[ways[i % ways.length]!]!(part)).join("") || "''",
        }));
    const characters = fc.constantFrom(..."ab=/'\"\\$`#&;|()<>*? \t\n~{}!é日");
    const word = quoted(fc.array(fc.string({ unit: characters, maxLength: 5 }), { maxLength: 4 }));
    // Quoted whole, or from any letter on.
    const setting = fc.tuple(databaseUrl, fc.nat(60)).chain(([{ url }, at]) =>
      quoted(fc.constant([`DATABASE_URL=${url.slice(0, at)}`, url.slice(at)])).map((given) => ({
        ...given,
        url,
      })),
    );
    fc.assert(
      fc.property(
        setting,
        fc.array(word, { maxLength: 4 }),
        ({ word: first, written, url }, rest) => {
          const line = [written, "npm", "test", ...rest.map((one) => one.written)].join(" ");
          expect(commandWords(line), line).toEqual([
            [first, "npm", "test", ...rest.map((one) => one.word)],
          ]);
          expect(first).toBe(`DATABASE_URL=${url}`);
        },
      ),
      runs(300),
    );
  });
});

// Folders that share a last name, or differ only in case, marks, or past the 63rd byte.
const folder = fc
  .tuple(
    fc.constantFrom("/", "/home/dev", "/home/dev/.t3/worktrees", `/${"deep/".repeat(40)}`),
    fc.constantFrom(
      ...["localcardboard", "LocalCardboard", "lcb", "lcb_verify", "lcb-1", "lcb 1", "LCB.1"],
      ...["Résumé", "日本", "fix_w1", "very-long-worktree-name-".repeat(5)],
    ),
    fc.constantFrom("", "", "a", "b"),
  )
  .map(([parent, name, end]) => `${parent}/${name}${end}`.replaceAll(/\/+/g, "/"));

const settings = fc.record(
  {
    DATABASE_URL: fc.constantFrom("", "postgresql:///mine", "postgresql:///other?host=/tmp"),
    TEST_DATABASE: fc.constantFrom("", "pglite", "postgres"),
  },
  { requiredKeys: [] },
);

describe("the database a run picks", () => {
  // With no DATABASE_URL a run used PGlite even beside a Postgres, and skipped 14 tests (#493).
  it("is the given one, else PGlite only when asked for or with no socket, else a local one of its own", () => {
    fc.assert(
      fc.property(settings, folder, fc.boolean(), (env, root, socket) => {
        const choice = chooseTestDatabase(env, root, socket);
        if (env.DATABASE_URL) {
          expect(choice).toEqual({ kind: "given", url: env.DATABASE_URL });
        } else if (env.TEST_DATABASE === "pglite" || !socket) {
          expect(choice).toEqual({ kind: "pglite" });
        } else {
          const url = `postgresql:///${localBaseDatabaseName(root)}?host=/var/run/postgresql`;
          expect(choice).toEqual({ kind: "local", url });
          expect(() => assertSafeTestDatabase(url)).not.toThrow();
        }
      }),
      { ...runs(200), examples: [[{}, "/home/dev/localcardboard", true]] },
    );
  }, 120_000);

  // /a/lcb and /b/lcb both ran on lcb_test_lcb, and emptied each other's tables (#1096).
  it("has a name no other worktree has, with room for any worker, and the same from any folder inside", () => {
    fc.assert(
      fc.property(fc.uniqueArray(folder, { minLength: 2, maxLength: 12 }), (folders) => {
        const names = folders.map(localBaseDatabaseName);
        expect(new Set(names).size, names.join()).toBe(folders.length);
        for (const name of names) {
          expect(name).toMatch(/^lcb_test_[a-z0-9_]+$/);
          expect(bytes(`${name}_w99`)).toBeLessThanOrEqual(63);
        }
      }),
      { ...runs(200), examples: [[["/a/lcb", "/b/lcb"]]] },
    );
    const inside = [".", "test", "src/lib", "../..", "../../docs"].map((path) =>
      chooseTestDatabase({}, `${API_ROOT}/${path}`, true),
    );
    for (const choice of inside) expect(choice).toEqual(inside[0]);
  });
});

describe("a removed checkout's test databases", () => {
  // A killed run's stayed for good once its worktree was gone (LOC-133).
  it("are all found, and nothing else is, whatever other databases there are", () => {
    const workers = fc.subarray(["", "_w0", "_w1", "_w12"], { minLength: 1 });
    const others = fc.subarray([
      ...["postgres", "template1", "localcardboard", "localcardboard_test", "lcb_verify_gone"],
      ...["lcb_testing", "my_lcb_test_gone", "lcb_test_Gone", "lcb_test_gone-run", "lcb_test_"],
      `lcb_test_${"a".repeat(54)}`,
    ]);
    const found = { some: 0, total: 0 };
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.record({ root: folder, listed: fc.boolean(), workers }), {
          selector: ({ root }) => root,
          minLength: 1,
          maxLength: 6,
        }),
        others,
        fc.boolean(),
        fc.infiniteStream(fc.nat()),
        (checkouts, rest, runningIsListed, order) => {
          const [own] = checkouts;
          const listed = checkouts.filter((one) => one.listed && (one !== own || runningIsListed));
          const removed = checkouts.filter((one) => one !== own && !one.listed);
          const databasesOf = (some: typeof checkouts) =>
            some.flatMap(({ root, workers }) =>
              workers.map((worker) => localBaseDatabaseName(root) + worker),
            );
          const databases = [...databasesOf(checkouts), ...rest]
            .map((name) => ({ name, at: order.next().value }))
            .sort((a, b) => a.at - b.at)
            .map(({ name }) => name);
          const stale = staleTestDatabases(
            databases,
            listed.map(({ root }) => root),
            localBaseDatabaseName(own!.root),
          );
          expect(stale.toSorted()).toEqual(databasesOf(removed).toSorted());
          found.total++;
          if (stale.length > 0) found.some++;
        },
      ),
      runs(200),
    );
    expect(found.some / found.total).toBeGreaterThan(0.2);
  });
});

// Marks one of the two clients could read in another way, in a name of up to 63 bytes.
const RESERVED = [..."+#?/%&=@:;,$ .\"'"];
const baseName = fc.oneof(
  fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/),
  // Not "." alone, which a URL drops from its path.
  fc
    .tuple(fc.constantFrom("", "run"), fc.constantFrom(...RESERVED), fc.constantFrom("", "cards"))
    .map((parts) => parts.join(""))
    .filter((name) => name !== "."),
  // Around the 63 bytes Postgres keeps, in letters of one to four bytes.
  fc
    .tuple(fc.constantFrom("a", "é", "日", "🐉"), fc.integer({ min: 50, max: 66 }))
    .map(([letter, size]) => letter.repeat(Math.floor(size / bytes(letter)))),
);

const otherOption = fc.constantFrom(
  "host=/var/run/postgresql",
  "application_name=a%20b",
  "options=-c%20lcb.kept%3Da%2Bb",
  "connect_timeout=5",
);
const baseUrl = fc
  .record({
    name: baseName,
    asOption: fc.boolean(),
    key: fc.constantFrom("database", "%64atabase"),
    earlier: fc.array(fc.constantFrom("other", "third"), { maxLength: 2 }),
    options: fc.uniqueArray(otherOption, { maxLength: 3 }),
    at: fc.nat(3),
  })
  .map(({ name, asOption, key, earlier, options, at }) => {
    const written = encodeURIComponent(name);
    const named = asOption ? [...earlier, written].map((value) => `${key}=${value}`) : [];
    const query = [...options.slice(0, at), ...named, ...options.slice(at)].join("&");
    const path = asOption ? "other" : written;
    return { name, options, url: `postgresql:///${path}${query && `?${query}`}` };
  });

describe("a worker's database", () => {
  // With ?database= in the URL every worker used one database. A name cut at 63 bytes, or
  // one the two clients read in two ways, did the same (#855).
  it("is its own, is read alike by both Postgres clients, and keeps the URL's other options", () => {
    const seen = { given: 0, refused: 0 };
    fc.assert(
      fc.property(
        baseUrl,
        fc.uniqueArray(fc.nat(99), { minLength: 2, maxLength: 4 }),
        (base, ids) => {
          const names: string[] = [];
          for (const id of ids) {
            const name = `${base.name}_w${id}`;
            let url: string;
            try {
              url = workerDatabaseUrl(base.url, String(id));
            } catch (error) {
              // Only for a name that is too long, or that no spelling gives to both clients.
              const long = bytes(name) > 63;
              expect(String(error)).toMatch(long ? /63-byte limit/ : /Both PostgreSQL clients/);
              expect(long || /[^\w .'"é日🐉]/u.test(base.name), base.name).toBe(true);
              seen.refused++;
              continue;
            }
            seen.given++;
            expect(
              [databaseName(new URL(url)), readByPostgresJs(url), readByNodePostgres(url)],
              url,
            ).toEqual([name, name, name]);
            expect(url.split("?")[1] ?? "").toBe(base.options.join("&"));
            // Postgres keeps the first 63 bytes.
            names.push(Buffer.from(name).subarray(0, 63).toString("latin1"));
          }
          expect(new Set(names).size).toBe(names.length);
        },
      ),
      {
        ...runs(300),
        examples: [
          [{ name: "base", options: [], url: "postgresql:///other?database=base" }, [1, 2]],
          [{ name: "run+cards", options: [], url: "postgresql:///run%2Bcards" }, [1, 2]],
          [{ name: "a".repeat(62), options: [], url: `postgresql:///${"a".repeat(62)}` }, [1, 2]],
        ],
      },
    );
    expect(Math.min(seen.given, seen.refused) / (seen.given + seen.refused)).toBeGreaterThan(0.05);
  }, 120_000);

  it("is made from the maintenance database, with the URL's other options", () => {
    fc.assert(
      fc.property(baseUrl, ({ options, url }) => {
        const maintenance = maintenanceUrl(url);
        expect([readByPostgresJs(maintenance), readByNodePostgres(maintenance)]).toEqual([
          "postgres",
          "postgres",
        ]);
        expect(maintenance.split("?")[1] ?? "").toBe(options.join("&"));
      }),
      runs(100),
    );
  });
});
