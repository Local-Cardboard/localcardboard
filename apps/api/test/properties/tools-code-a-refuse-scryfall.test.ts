import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createHttpClient, type HttpClient } from "@/lib/http-client";
import { scryfallPace } from "@/lib/http-client/scryfall-pace";
import { scryfallTransport } from "@/lib/http-client/scryfall-transport";
import { API_ROOT } from "@/tools/api-paths";
import { onLinux } from "../linux-only";
import { runs } from "./runs";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lcb-refuse-scryfall-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const mixedCase = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((upper) => [...text].map((c, i) => (upper[i] ? c.toUpperCase() : c)).join(""));

const label = fc.stringMatching(/^[a-z0-9]{1,8}$/);
const rest = fc
  .tuple(fc.constantFrom("", ":8443", ":1"), fc.webPath())
  .map((parts) => parts.join(""));
const scryfallUrl = fc
  .record({
    scheme: fc.constantFrom("https://", "http://"),
    subdomains: fc
      .array(label, { maxLength: 2 })
      .map((labels) => labels.map((l) => `${l}.`).join("")),
    root: fc.constantFrom("scryfall.com", "scryfall.io").chain(mixedCase),
    dots: fc.constantFrom("", ".", ".."),
    rest,
  })
  .map((parts) => ({ url: Object.values(parts).join(""), scryfall: true }));
const otherUrl = fc
  .tuple(
    fc.constantFrom(
      "https://notscryfall.com",
      "https://scryfall.com.example",
      "https://scryfall.io@files.example",
      "http://scryfall.org",
      "http://files.example/https://api.scryfall.com",
    ),
    fc.webPath(),
  )
  .map((parts) => ({ url: parts.join(""), scryfall: false }));

describe("an HTTP client with no fake network in a test", () => {
  const BODY = "{}";
  const calls: Record<string, (client: HttpClient, url: string) => Promise<unknown>> = {
    getJson: (client, url) => client.getJson(url),
    getText: (client, url) => client.getText(url),
    getResponse: (client, url) => client.getResponse(url, "application/json", [400, 404]),
    getBytes: (client, url) => client.getBytes(url, "*/*"),
    download: (client, url) =>
      client.download(url, join(folder, "downloaded"), { bytes: BODY.length }),
  };
  const METHODS = ["getJson", "getText", "getResponse", "getBytes", "download"];

  // LOC-171: a test that forgot its fake network sent real requests to Scryfall.
  it("refuses every Scryfall address before it opens, waits or takes a turn, by a redirect too, and no other (LOC-171)", async () => {
    const method = fc.constantFrom(...METHODS);
    const chain = fc
      .tuple(
        fc.array(otherUrl, { maxLength: 3 }),
        fc.oneof({ arbitrary: scryfallUrl, weight: 3 }, { arbitrary: otherUrl, weight: 1 }),
      )
      .map(([hops, last]) => [...hops, last]);
    let hits = 0;
    expect(Object.keys(createHttpClient()).sort()).toEqual([...METHODS].sort());
    await fc.assert(
      fc.asyncProperty(method, chain, async (method, hops) => {
        const did: string[] = [];
        vi.spyOn(scryfallPace, "send").mockImplementation(
          (request) => (did.push("turn"), request()),
        );
        vi.spyOn(scryfallTransport, "open").mockImplementation(async () => {
          did.push("open");
          return async () => new Response(BODY);
        });
        const fetched: string[] = [];
        vi.stubGlobal("fetch", async (url: string) => {
          const next = hops[fetched.push(url)];
          return next
            ? new Response(null, { status: 302, headers: { location: next.url } })
            : new Response(BODY);
        });
        const client = createHttpClient({ sleep: async () => void did.push("sleep") });

        const answer = calls[method]!(client, hops[0]!.url);
        const at = hops.findIndex(({ scryfall }) => scryfall);
        if (at === -1) await answer;
        else {
          hits += 1;
          await expect(answer).rejects.toThrow(
            "Not sent: a test reaches Scryfall only through a fake network or a stand-in server",
          );
        }
        expect(did).toEqual([]);
        expect(fetched).toHaveLength(at === -1 ? hops.length : at);
      }),
      {
        ...runs(150),
        examples: METHODS.map((each) => [
          each,
          [{ url: "https://api.scryfall.com/cards/random", scryfall: true }],
        ]),
      },
    );
    expect(hits).toBeGreaterThan(75);
  });
});

const readsProc = onLinux(
  "properties/tools-code-a-refuse-scryfall.test.ts",
  "processes under a test",
);

describe.runIf(readsProc)("a command a test starts through others", () => {
  // Starts the next process with only a PATH and the first setting left, and stays its parent.
  const LINK = `setting=$1; shift
if [ $# -eq 0 ]; then env -i PATH="$PATH" "$setting" node "$LEAF" "$TEST"
else env -i PATH="$PATH" LEAF="$LEAF" TEST="$TEST" "$setting" sh "$0" "$@"; fi
:
`;
  // Says whether the client would refuse Scryfall here. TEST is the test's process where this
  // one must first be free of it, or nothing.
  const LEAF = `import { refusesScryfall } from ${JSON.stringify(pathToFileURL(join(API_ROOT, "src/lib/http-client/scryfall-refusal.ts")).href)};
console.log(refusesScryfall());
`;
  // The refusal reads its parents as it loads, so this waits first for the process that
  // started the chain to be gone.
  const WAIT = `import { readFileSync } from "node:fs";
const parentOf = (pid) => {
  try {
    return Number(/^PPid:\\s*(\\d+)$/m.exec(readFileSync("/proc/" + pid + "/status", "latin1"))[1]);
  } catch {
    return 0;
  }
};
const under = (top) => {
  for (let pid = process.ppid; pid > 0; pid = parentOf(pid)) if (pid === top) return true;
  return false;
};
const test = Number(process.argv[2]);
while (test && under(test)) await new Promise((resolve) => setTimeout(resolve, 2));
await import("./leaf.mjs");
`;

  beforeAll(async () => {
    await writeFile(join(folder, "link.sh"), LINK);
    await writeFile(join(folder, "leaf.mjs"), LEAF);
    await writeFile(join(folder, "wait.mjs"), WAIT);
  });

  // What the last process of the chain answers. A free chain is left by the shell that
  // started it, so no process above it was started by the test.
  function answerOf({ settings, free }: { settings: string[]; free: boolean }): Promise<string> {
    const start = `sh "$0" "$@"${free ? " &" : ""}`;
    const env = {
      PATH: process.env.PATH,
      LEAF: join(folder, "wait.mjs"),
      TEST: free ? String(process.pid) : "0",
    } as unknown as NodeJS.ProcessEnv;
    return new Promise((resolve, reject) => {
      const args = ["-c", start, join(folder, "link.sh"), ...settings];
      execFile("sh", args, { env, timeout: 20_000 }, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve(stdout.trim() || stderr);
      });
    });
  }

  const REFUSED = "REFUSE_SCRYFALL=1";
  const setting = fc.oneof(
    { arbitrary: fc.constant(REFUSED), weight: 1 },
    {
      arbitrary: fc.constantFrom(
        "REFUSE_SCRYFALL=",
        "REFUSE_SCRYFALL_X=1",
        "X_REFUSE_SCRYFALL=1",
        "A=1",
      ),
      weight: 4,
    },
  );
  const chain = fc.record({
    settings: fc.array(setting, { minLength: 1, maxLength: 5 }),
    free: fc.boolean(),
  });

  // LOC-189: a command started with a clean environment had no refusal and could send.
  it("refuses Scryfall however many lie between and whatever they pass on, and one under no test doesn't (LOC-189)", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(chain, { minLength: 5, maxLength: 5 }), async (chains) => {
        expect(await Promise.all(chains.map(answerOf))).toEqual(
          chains.map(({ settings, free }) => String(!free || settings.includes(REFUSED))),
        );
      }),
      {
        ...runs(4),
        examples: [
          [
            [
              { settings: ["A=1"], free: false },
              { settings: ["A=1", "REFUSE_SCRYFALL=", "A=1", "A=1"], free: false },
              { settings: ["A=1", "REFUSE_SCRYFALL="], free: true },
              { settings: [REFUSED, "A=1", "A=1"], free: true },
              { settings: ["A=1", REFUSED], free: true },
            ],
          ],
        ],
      },
    );
  }, 60_000);
});
