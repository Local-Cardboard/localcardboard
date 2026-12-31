// No test, and no command a test runs, reaches Scryfall, MTGJSON, TCGplayer or Moxfield. Nothing here
// can reach them either: where the refusal is under test, a pretend lookup lies beneath it.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Socket } from "node:net";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isScryfall } from "@/lib/http-client/scryfall-pace";
import { REFUSAL, refusalFor, SCRYFALL_ROOTS } from "../refuse-scryfall-lookups";
import { runs } from "./runs";

afterEach(() => {
  vi.restoreAllMocks();
});

const SERVICES = [
  { domain: "scryfall.com", service: "Scryfall" },
  { domain: "scryfall.io", service: "Scryfall" },
  { domain: "mtgjson.com", service: "MTGJSON" },
  { domain: "tcgplayer.com", service: "TCGplayer" },
  { domain: "moxfield.com", service: "Moxfield" },
];

interface Host {
  written: string;
  service: string | undefined;
}

// With full-width dots, a URL can't be read if a name in its host only looks encoded.
const label = fc
  .stringMatching(/^[a-z0-9]([a-z0-9-]{0,6}[a-z0-9])?$/)
  .filter((name) => !name.startsWith("xn--"));
const refused = fc
  .tuple(fc.array(label, { maxLength: 2 }), fc.constantFrom(...SERVICES))
  .map(([labels, { domain, service }]) => ({ written: [...labels, domain].join("."), service }));
// Under .invalid or .example, or named like a service, none of which is one.
const other = fc
  .oneof(
    label.map((name) => `${name}.invalid`),
    fc.constantFrom("localhost", "invalid", "com", "io"),
    fc
      .tuple(label, fc.constantFrom(...SERVICES))
      .chain(([name, { domain }]) =>
        fc.constantFrom(
          `not${domain}`,
          `${name}-${domain}`,
          `${domain}.example`,
          `${domain}.${name}.invalid`,
          domain.replace(/\w+$/, "invalid"),
          domain.replace(".", "-"),
        ),
      ),
  )
  .map((written) => ({ written, service: undefined }));
const host: fc.Arbitrary<Host> = fc
  .tuple(
    fc.oneof(refused, other),
    fc.array(fc.boolean(), { minLength: 7, maxLength: 7 }),
    fc.constantFrom("", "", ".", ".."),
  )
  .map(([{ written, service }, capitals, dots]) => ({
    written: [...written].map((c, i) => (capitals[i % 7] ? c.toUpperCase() : c)).join("") + dots,
    service,
  }));

describe("a request from a test", () => {
  const address = fc
    .record({
      host,
      scheme: fc.constantFrom("http", "https", "HTTPS"),
      user: fc.constantFrom("", "me@", "scryfall.com:pass@"),
      port: fc.constantFrom("", ":9", ":443"),
      path: fc.constantFrom("", "/", "/sets?q=scryfall.com", "/api/v5/Meta.json#moxfield.com"),
      // A URL reads an encoded letter or a full-width dot in a host as the plain one.
      letters: fc.constantFrom("plain", "encoded", "full-width dots"),
    })
    .map(({ host: { written, service }, scheme, user, port, path, letters }) => {
      const spelled =
        letters === "encoded"
          ? written.replace(/^\w/, (c) => `%${c.charCodeAt(0).toString(16)}`)
          : letters === "plain"
            ? written
            : written.replaceAll(".", "。");
      return { url: `${scheme}://${user}${spelled}${port}${path}`, service };
    });

  it("keeps the preload's Scryfall host list in sync with scryfall-pace.ts", () => {
    const source = readFileSync(
      new URL("../../src/lib/http-client/scryfall-pace.ts", import.meta.url),
      "utf8",
    );
    const match = /const SCRYFALL_ROOTS = \[([^\]]+)\];/.exec(source);
    expect(match).not.toBeNull();
    const paceRoots = [...match![1]!.matchAll(/"([^"]+)"/g)].map(([, root]) => root);
    expect(SCRYFALL_ROOTS).toEqual(paceRoots);
  });

  // Only Scryfall was refused. A test that forgot its fake network could still ask MTGJSON
  // (#904), and later Moxfield (LCB-58).
  it("is refused exactly when its host is one of theirs, however the address is written", () => {
    const some = { refused: 0, allowed: 0 };
    fc.assert(
      fc.property(address, ({ url, service }) => {
        const refusal = refusalFor(url);
        expect(refusal === REFUSAL, url).toBe(URL.canParse(url) && isScryfall(url));
        if (service)
          expect(refusal ?? "let through", url).toContain(`no test sends to ${service} `);
        else expect(refusal, url).toBeUndefined();
        some[service ? "refused" : "allowed"]++;
      }),
      {
        ...runs(500),
        examples: SERVICES.flatMap(({ domain, service }): [{ url: string; service: string }][] => [
          [{ url: `https://${domain}/`, service }],
          [{ url: `https://API.${domain}./x`, service }],
        ]),
      },
    );
    expect(Math.min(some.refused, some.allowed)).toBeGreaterThan(50);
    fc.assert(
      fc.property(
        fc.oneof(
          fc.ipV4(),
          fc.ipV6().map((ip) => `[${ip}]`),
        ),
        (ip) => {
          expect(refusalFor(`http://${ip}/scryfall.com`)).toBeUndefined();
        },
      ),
      runs(50),
    );
  });

  it("reports a blocked service without copying the path or query to stderr", async () => {
    const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const connect = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
      throw new Error("tried to connect");
    });
    await expect(fetch("https://api.scryfall.com/private-copy?q=private-search")).rejects.toThrow(
      REFUSAL,
    );
    expect(connect).not.toHaveBeenCalled();
    expect(said.mock.calls).toEqual([[`refuse-scryfall: ${REFUSAL}\n`]]);
  });

  it("fails in fetch before a socket opens, given as text, a URL or a Request", async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const connect = vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
      throw new Error("tried to connect");
    });
    const theirs = address.filter(({ url, service }) => Boolean(service) && !url.includes("@"));
    await fc.assert(
      fc.asyncProperty(theirs, fc.constantFrom(0, 1, 2), async ({ url, service }, form) => {
        const input = [url, new URL(url), new Request(url)][form]!;
        await expect(fetch(input)).rejects.toThrow(`no test sends to ${service} `);
      }),
      runs(60),
    );
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("a Node command a test runs", () => {
  // The pretend lookup goes in first, so the refusal wraps it as it would Node's own.
  const pretend = `data:text/javascript,${encodeURIComponent(`
    import dns from "node:dns";
    import { syncBuiltinESMExports } from "node:module";
    const looked = (host) => Object.assign(new Error("looked up " + host), { code: "ENOTFOUND" });
    dns.lookup = (host, options, done) => process.nextTick(done ?? options, looked(host));
    dns.promises.lookup = async (host) => { throw looked(host); };
    syncBuiltinESMExports();
  `)}`;
  // Every way Node's own modules open a connection by name.
  const script = `
    import dns, { lookup } from "node:dns";
    import { get as httpGet } from "node:http";
    import { connect as http2Connect } from "node:http2";
    import { get as httpsGet } from "node:https";
    import { connect } from "node:net";
    import { connect as tlsConnect } from "node:tls";
    import { promisify } from "node:util";
    const failed = (emitter) => new Promise((done) => emitter.on("error", done));
    const ways = {
      fetch: (host) => fetch("http://" + host + ":2/").catch((error) => error.cause),
      http: (host) => failed(httpGet("http://" + host + ":2/")),
      https: (host) => failed(httpsGet("https://" + host + ":2/")),
      net: (host) => failed(connect(2, host)),
      tls: (host) => failed(tlsConnect({ host, port: 2, servername: "x" })),
      http2: (host) => failed(http2Connect("https://" + host + ":2")),
      lookup: (host) => promisify(lookup)(host).catch((error) => error),
      promises: (host) => dns.promises.lookup(host).catch((error) => error),
    };
    const hosts = JSON.parse(process.argv[1]);
    const tried = hosts.flatMap((host) => Object.entries(ways).map(async ([way, open]) => {
      const { code, message } = await open(host);
      return { host, way, code, message };
    }));
    console.log(JSON.stringify(await Promise.all(tried)));
  `;

  // A script with a fetch of its own, or one using Node's network modules, went past the
  // refusal in fetch and the HTTP client (LOC-189, LOC-203).
  it("can't look up one of their hosts in any way Node has, and looks up every other as before", () => {
    const options = `--import=${pretend} ${process.env.NODE_OPTIONS ?? ""}`;
    fc.assert(
      fc.property(fc.array(host, { minLength: 15, maxLength: 25 }), (hosts) => {
        const run = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            script,
            JSON.stringify(hosts.map(({ written }) => written)),
          ],
          { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: options }, timeout: 20_000 },
        );
        expect(run.status, run.stderr).toBe(0);
        const tried = JSON.parse(run.stdout) as Record<
          "host" | "way" | "code" | "message",
          string
        >[];
        expect(tried).toHaveLength(hosts.length * 8);
        for (const { host: written, way, code, message } of tried) {
          const { service } = hosts.find((one) => one.written === written)!;
          expect(code, `${way} ${written}: ${message}`).toBe("ENOTFOUND");
          if (service) expect(message, way).toContain(`no test sends to ${service} `);
          // An address in a URL has its capitals lowered first.
          else expect(message.toLowerCase(), way).toBe(`looked up ${written.toLowerCase()}`);
        }
      }),
      {
        ...runs(2),
        examples: [
          [SERVICES.map(({ domain, service }) => ({ written: `api.${domain}`, service }))],
        ],
      },
    );
  }, 120_000);
});
