import { readdirSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Db } from "@/db/query";
import { answerSearch } from "@/db/search/search-endpoint";
import { answerSetSymbol } from "@/db/set-symbol-endpoint";
import { answerShops } from "@/db/shops-endpoint";
import { RESPONSES, type Refusal } from "@/lib/contract";
import { answerDeck } from "@/lib/deck/deck-endpoint";
import { moneyFromCents } from "@/lib/money";
import { findPlaces } from "@/lib/photon";
import { answerPlaces } from "@/lib/places-endpoint";
import { refuse } from "@/lib/refusal";
import type { Answer } from "@/lib/request-log";
import { API_ROOT } from "@/tools/api-paths";
import { contractTypes } from "@/tools/contract-types";
import { placeLines } from "@/tools/place-file";
import { inContract } from "../contract-check";
import { runs } from "./runs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("an amount of money", () => {
  const LAST_EXACT = BigInt(Number.MAX_SAFE_INTEGER);
  const cents = fc.oneof(
    fc.constantFrom(0n, 1n, 9n, 10n, 99n, 100n, 101n, LAST_EXACT, LAST_EXACT + 1n, LAST_EXACT + 2n),
    fc.bigInt({ min: 0n, max: 10_000n }),
    fc.bigInt({ min: 0n, max: 10n ** 20n }),
  );

  it("is dollars and two digits of cents, exact at any size (#1017)", () => {
    fc.assert(
      fc.property(cents, (amount) => {
        const text = moneyFromCents(amount);
        expect(text).toMatch(/^(?:0|[1-9]\d*)\.\d{2}$/);
        expect(BigInt(text.replace(".", ""))).toBe(amount);
        if (amount <= LAST_EXACT) expect(moneyFromCents(Number(amount))).toBe(text);
      }),
      runs(500),
    );
  });
});

describe("a refusal", () => {
  type Route = keyof typeof RESPONSES;
  type Code = Refusal["refusal"];

  // The status rule in docs/api/README.md, written out apart from the code.
  const KINDS: Record<number, Code[]> = {
    // The server answered, and the player's own text can't be used as written.
    200: [
      "too-long",
      "nul-character",
      "empty",
      "all-ignored",
      "option-in-brackets",
      "unpaired-bracket",
      "too-slow",
      "unreadable-list",
      "unreadable-place",
      "unreadable-link",
    ],
    // The client must send something else.
    400: ["bad-request", "invalid-cursor"],
    404: ["not-found", "not-found-or-private", "private"],
    409: ["printing-unavailable", "already-submitted"],
    413: ["too-large"],
    // The server did not finish.
    502: ["mismatch", "shape", "upstream-too-large", "aborted", "trouble"],
    503: ["busy", "timed-out", "paused", "upstream-busy", "unconfigured", "unavailable"],
  };
  const STATUS = new Map(
    Object.entries(KINDS).flatMap(([status, codes]) =>
      codes.map((code) => [code, Number(status)] as const),
    ),
  );

  interface Shape {
    properties?: Record<string, { const?: string; enum?: string[] }>;
    required?: string[];
  }
  // Every refusal a reply's schema holds, with the names of its fields.
  function* refusalsIn(schema: unknown): Generator<{ code: Code; shape: Shape }> {
    if (typeof schema !== "object" || schema === null) return;
    const shape = schema as Shape;
    const { const: one, enum: several = [] } = shape.properties?.refusal ?? {};
    for (const code of one === undefined ? several : [one]) yield { code: code as Code, shape };
    for (const inner of Object.values(schema)) yield* refusalsIn(inner);
  }
  const everyRefusal = Object.entries(RESPONSES).flatMap(([route, replies]) =>
    Object.values<z.ZodType>(replies).flatMap((schema) =>
      [...refusalsIn(z.toJSONSchema(schema))].map((each) => ({ route: route as Route, ...each })),
    ),
  );

  const text = fc.string({ maxLength: 20 });
  const FIELDS: Record<string, fc.Arbitrary<unknown>> = {
    warnings: fc.array(
      fc.record({
        text,
        kind: fc.constantFrom("no-data", "unknown", "invalid", "no-such-shop"),
        reason: text,
        span: fc.record({ start: fc.nat(), end: fc.nat() }),
      }),
      { maxLength: 2 },
    ),
    retryAfterSeconds: fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 100_000 })),
    cardKey: fc.uuid(),
    name: text,
    requestedPrintingId: fc.uuid(),
    coverage: fc.record({
      status: fc.constantFrom("no-shops", "unknown", "partial", "all-reported"),
      countedShops: fc.nat(),
      shopsWithArrivals: fc.nat(),
    }),
    printings: fc.constant([]),
    nextCursor: fc.option(fc.uuid()),
  };
  const bodyFor = ({ code, shape }: { code: Code; shape: Shape }) => {
    const { ok: _ok, refusal: _refusal, ...others } = shape.properties!;
    const required = new Set(shape.required);
    return fc
      .record(
        Object.fromEntries(
          Object.keys(others).map((field) => [
            field,
            required.has(field)
              ? (FIELDS[field] ?? text)
              : fc.option(FIELDS[field]!, { nil: undefined }),
          ]),
        ),
      )
      .map((fields) => ({ refusal: code, ...fields }) as Parameters<typeof refuse>[0]);
  };

  async function read({ response }: Answer) {
    const { status, headers } = response;
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: false, message: expect.any(String) });
    expect(headers.get("Cache-Control")).toBe("no-store");
    const wait = body.retryAfterSeconds;
    expect(headers.get("Retry-After")).toBe(wait === undefined ? null : String(wait));
    return { status, body };
  }

  it("has its one status, body and headers on every route that sends it (#1017)", async () => {
    expect(new Set(everyRefusal.map(({ code }) => code))).toEqual(new Set(STATUS.keys()));
    for (const refusal of everyRefusal) {
      await fc.assert(
        fc.asyncProperty(bodyFor(refusal), async (sent) => {
          const { status, body } = await read(refuse(sent));
          expect(`${refusal.code} ${status}`).toBe(`${refusal.code} ${STATUS.get(refusal.code)}`);
          expect(body).toEqual({ ok: false, ...JSON.parse(JSON.stringify(sent)) });
          inContract(refusal.route, status, body);
        }),
        runs(5),
      );
    }
  });

  // Each request here is refused before anything is looked up.
  const unused = new Proxy({} as Db, {
    get: (_, name) => {
      throw new Error(`the refused request read ${String(name)} from the database`);
    },
  });
  const SITE = "https://localcardboard.test";
  const post = (body: BodyInit) => new Request(`${SITE}/api`, { method: "POST", body });
  const words = fc.stringMatching(/^[a-z]{1,8}( [a-z]{1,8}){0,2}$/);

  const badSearch = fc.oneof(
    fc.constantFrom("", " ", "\t").map((q) => ({ q, code: "empty" })),
    words.map((q) => ({ q: `${q}\0`, code: "nul-character" })),
    fc
      .integer({ min: 1_001, max: 3_000 })
      .map((long) => ({ q: "x".repeat(long), code: "too-long" })),
    fc
      .tuple(words, fc.constantFrom("(", ")", "(("))
      .map(([q, bracket]) => ({ q: `${bracket}${q}`, code: "unpaired-bracket" })),
    words.map((q) => ({ q: `${q} or (unique:art t:elf)`, code: "option-in-brackets" })),
    fc.constant({ q: "is:online", code: "all-ignored" }),
  );
  const searchWith = (params: Record<string, string>) =>
    answerSearch(unused, new Request(`${SITE}/api/search?${new URLSearchParams(params)}`));
  const badList = fc.oneof(
    words.map((line) => `1 ${line}\0`),
    fc.integer({ min: 1_001, max: 1_500 }).map((lines) => "1 Opt\n".repeat(lines)),
    fc.integer({ min: 1_001, max: 1_500 }).map((lines) => "not a card line\n".repeat(lines)),
  );
  const notObject = fc.constantFrom("", "{", "[]", "null", '"1 Opt"', '{"other":1}');
  const badArea = fc.constantFrom<Record<string, string>>(
    { place: "91,0", miles: "8" },
    { place: "Tulsa", miles: "8" },
    { place: "36,-95" },
    { miles: "8" },
    { place: "36,-95", miles: "0" },
  );

  interface Asked {
    route?: Route;
    code: string;
    ask: () => Promise<Answer>;
  }
  const requests: Record<string, fc.Arbitrary<Asked>> = {
    "a search nobody can run": badSearch.map(({ q, code }) => ({
      route: "GET /api/search",
      code,
      ask: () => searchWith({ q }),
    })),
    "a search with a bad page or area": fc
      .oneof(
        badArea,
        fc.constantFrom<Record<string, string>>(
          { page: "0" },
          { page: "x" },
          { page: "1e400" },
          { pageSize: "176" },
        ),
      )
      .map((params) => ({
        route: "GET /api/search",
        code: "bad-request",
        ask: () => searchWith({ q: "bolt", ...params }),
      })),
    "shops in a bad area": badArea.map((params) => ({
      route: "GET /api/shops",
      code: "bad-request",
      ask: () =>
        answerShops(
          unused,
          new Request(`${SITE}/api/shops?${new URLSearchParams(params)}`),
          new Date(0),
        ),
    })),
    "a place nobody can read": fc
      .oneof(
        // Up to five digits are the start of a ZIP code, with spaces around them too.
        fc.stringMatching(/^[ .,0-9]{6,20}$/).filter((q) => !/^ *[0-9]{1,5} *$/.test(q)),
        fc.constantFrom("", "x".repeat(101), "Tul\0sa"),
      )
      .map((q) => ({
        route: "POST /api/places",
        code: "unreadable-place",
        ask: () => answerPlaces(post(JSON.stringify({ q }))),
      })),
    "a place request with a bad body": notObject.map((body) => ({
      route: "POST /api/places",
      code: "bad-request",
      ask: () => answerPlaces(post(body)),
    })),
    "a place request that is too large": fc.integer({ min: 4_097, max: 9_000 }).map((bytes) => ({
      route: "POST /api/places",
      code: "too-large",
      ask: () => answerPlaces(post(" ".repeat(bytes))),
    })),
    "a deck list nobody can read": badList.map((list) => ({
      route: "POST /api/deck",
      code: "unreadable-list",
      ask: () => answerDeck(() => unused, post(JSON.stringify({ list }))),
    })),
    "a deck link that names no deck": words.map((link) => ({
      route: "POST /api/deck",
      code: "unreadable-link",
      ask: () => answerDeck(() => unused, post(JSON.stringify({ link }))),
    })),
    "a deck check with a bad body": notObject.map((body) => ({
      route: "POST /api/deck",
      code: "bad-request",
      ask: () => answerDeck(() => unused, post(body)),
    })),
    "a deck check that is too large": fc.integer({ min: 200_001, max: 201_000 }).map((bytes) => ({
      route: "POST /api/deck",
      code: "too-large",
      ask: () => answerDeck(() => unused, post(" ".repeat(bytes))),
    })),
    // This route sends pictures, so the contract leaves it out.
    "a set symbol with an unreadable name": fc
      .constantFrom("LEA.svg", "lea.png", "../lea.svg", ".svg", "lea")
      .map((file) => ({
        code: "not-found",
        ask: () => answerSetSymbol(unused, new Request(`${SITE}/api/set-symbols/x`), file),
      })),
  };

  it.each(Object.entries(requests))(
    "to %s has the status of its kind (#1017)",
    async (_, request) => {
      vi.stubEnv("LCB_SEARCH_SOCKET", "");
      vi.stubEnv("LCB_DECK_CLIENT_SOURCE", "");
      await fc.assert(
        fc.asyncProperty(request, async ({ route, code, ask }) => {
          const { status, body } = await read(await ask());
          expect(`${String(body.refusal)} ${status}`).toBe(`${code} ${STATUS.get(code as Code)}`);
          if (route) inContract(route, status, body);
        }),
        runs(20),
      );
    },
  );
});

describe("the place file and the lookup that reads it", () => {
  const STATES: Record<string, string> = {
    OK: "Oklahoma",
    AR: "Arkansas",
    TX: "Texas",
    FL: "Florida",
    GA: "Georgia",
    MN: "Minnesota",
    NC: "North Carolina",
    OH: "Ohio",
    TN: "Tennessee",
    UT: "Utah",
    WA: "Washington",
    DC: "District of Columbia",
  };
  const FAR = Object.keys(STATES).filter((state) => state !== "OK" && state !== "AR");
  const TULSA = { lat: 36.15, lng: -95.99 };

  const row = (columns: Record<number, string>) =>
    Array.from({ length: 19 }, (_, k) => columns[k] ?? "");
  interface Town {
    name: string;
    state: string;
    lat: number;
    lng: number;
    people: number;
  }
  const point = ({ name, state, lat, lng, people }: Town) =>
    row({
      1: name,
      4: String(lat),
      5: String(lng),
      6: "P",
      7: "PPL",
      8: "US",
      10: state,
      14: String(people),
    });
  const build = async (sources: Partial<Parameters<typeof placeLines>[0]>) => {
    const { lines } = await placeLines({
      points: [],
      zips: [],
      states: [
        ...Object.entries(STATES).map(([code, name]) => [`US.${code}`, name]),
        ["PR.001", "Adjuntas"],
      ],
      counties: [],
      censusPlaces: [],
      censusZips: [],
      censusCounties: [],
      ...sources,
    });
    return lines
      .map((line) => JSON.parse(line) as { type: string; content: [Place] })
      .filter(({ type }) => type === "Place")
      .map(({ content }) => content[0]);
  };
  interface Place {
    osm_value: string;
    importance: number;
    name: { name: string };
    address: { state: string; city?: string; county?: string };
    extra: { st: string };
    centroid: [number, number];
  }

  // Answers from a place file the way Photon does, as far as these laws need: a name that
  // starts with the text matches, and importance gives way to the distance from the point
  // asked for, if there is one.
  const servePhoton = (places: Place[]) =>
    vi.stubGlobal("fetch", async (url: URL) => {
      const asked = url.searchParams;
      const number = (name: string) => Number(asked.get(name) ?? Number.NaN);
      const [lat, lng, zoom] = [number("lat"), number("lon"), number("zoom")];
      const scale = Number(asked.get("location_bias_scale") ?? 0.2);
      const score = ({ importance, centroid }: Place) => {
        if (Number.isNaN(lat) || Number.isNaN(lng)) return importance;
        const km = Math.hypot(
          (centroid[1] - lat) * 111,
          (centroid[0] - lng) * 111 * Math.cos((lat * Math.PI) / 180),
        );
        const radius = 2 ** (18 - (Number.isNaN(zoom) ? 16 : zoom)) / 4;
        return scale * importance + (1 - scale) * 0.5 ** (km / radius);
      };
      const text = asked.get("q")!.toLowerCase();
      const features = places
        .filter(({ name }) => name.name.toLowerCase().startsWith(text))
        .toSorted((a, b) => score(b) - score(a))
        .slice(0, Number(asked.get("limit")))
        .map(({ osm_value, name, address, extra, centroid }) => ({
          geometry: { coordinates: centroid },
          properties: { osm_value, name: name.name, ...address, extra },
        }));
      return Response.json({ features });
    });
  const PHOTON = "http://127.0.0.1:2322";

  const townName = fc.stringMatching(/^[A-Z][a-z]{3,8}( (Hill|Falls|Creek))?$/);
  const people = fc.oneof(
    fc.integer({ min: 0, max: 7 }).map((power) => 10 ** power),
    fc.constant(0),
    fc.integer({ min: 0, max: 10_000_000 }),
  );

  it("puts a town with more people above one with fewer (LCB-353)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.tuple(townName, people), {
          minLength: 2,
          maxLength: 8,
          selector: ([name]) => name,
        }),
        async (sizes) => {
          const places = await build({
            points: sizes.map(([name, count]) =>
              point({ name, state: "OK", ...TULSA, people: count }),
            ),
          });
          const size = new Map(sizes);
          const listed = places.map((place) => ({
            importance: place.importance,
            people: size.get(place.name.name)!,
          }));
          expect(listed).toHaveLength(sizes.length);
          for (const more of listed) {
            for (const fewer of listed.filter((other) => other.people < more.people)) {
              expect(more.importance).toBeGreaterThanOrEqual(fewer.importance);
              if (more.people >= fewer.people * 1.1 + 1)
                expect(more.importance).toBeGreaterThan(fewer.importance);
            }
          }
        },
      ),
      runs(100),
    );
  });

  // Photon itself ranks the places, so a stand-in shows only that the lookup asks for places
  // near Tulsa and that the file holds what the ranking needs.
  const sharedName = fc.record({
    name: townName,
    typed: fc.oneof(fc.constant(Number.POSITIVE_INFINITY), fc.integer({ min: 2, max: 4 })),
    near: fc.record({
      state: fc.constant("OK"),
      lat: fc.double({ min: 35.6, max: 36.7, noNaN: true }),
      lng: fc.double({ min: -96.6, max: -95.4, noNaN: true }),
      people: fc.integer({ min: 0, max: 5_000 }),
    }),
    far: fc.shuffledSubarray(FAR, { minLength: 8 }).chain((states) =>
      fc.tuple(
        ...states.map((state) =>
          fc.record({
            state: fc.constant(state),
            lat: fc.oneof(
              fc.double({ min: 26, max: 29, noNaN: true }),
              fc.double({ min: 44, max: 48, noNaN: true }),
            ),
            lng: fc.double({ min: -120, max: -75, noNaN: true }),
            people: fc.integer({ min: 5_001, max: 1_000_000 }),
          }),
        ),
      ),
    ),
  });

  it("offers the town near Tulsa among eight places that share its name (LCB-353)", async () => {
    await fc.assert(
      fc.asyncProperty(sharedName, async ({ name, typed, near, far }) => {
        const places = await build({
          points: [...far, near].map((town) => point({ name, ...town })),
        });
        servePhoton(places);
        const offered = await findPlaces(PHOTON, name.slice(0, typed));
        expect(offered).toHaveLength(8);
        expect(offered).toContainEqual({
          name,
          state: "OK",
          kind: "city",
          city: null,
          county: null,
          lat: near.lat,
          lng: near.lng,
        });
      }),
      runs(100),
    );
  });

  const cityName = fc.oneof(
    townName,
    fc.constantFrom("St. Louis", "Coeur d'Alene", "Winston-Salem", "O'Fallon", "Fort Gibson"),
  );
  const zipRow = fc.record({
    code: fc.stringMatching(/^[0-9]{5}$/),
    city: cityName,
    // Military mail (AE, AP) and the other territories (GU, VI) have no shops.
    state: fc.oneof(
      fc.constantFrom(...Object.keys(STATES), "PR"),
      fc.constantFrom("AE", "AP", "GU", "VI"),
    ),
    county: fc.constantFrom("", "Tulsa"),
    middle: fc.option(fc.constant({ lat: 36.5, lng: -96.5 })),
  });
  const zips = fc.uniqueArray(zipRow, { minLength: 1, maxLength: 8, selector: ({ code }) => code });

  it("keeps the city and state of every ZIP code in a state (LCB-355)", async () => {
    await fc.assert(
      fc.asyncProperty(zips, fc.array(townName, { maxLength: 3 }), async (rows, towns) => {
        const places = await build({
          points: towns.map((name) => point({ name, state: "OK", ...TULSA, people: 10 })),
          zips: rows.map(({ code, city, state, county }) =>
            row({
              0: state === "PR" ? "PR" : "US",
              1: code,
              2: city,
              4: state === "PR" ? "001" : state,
              5: county,
              9: "36.1",
              10: "-95.9",
            }),
          ),
          censusZips: rows.flatMap(({ code, middle }) =>
            middle ? [row({ 0: code, 5: String(middle.lat), 6: String(middle.lng) })] : [],
          ),
        });
        servePhoton(places);
        for (const { code, city, state, county, middle } of rows) {
          const served = state in STATES || state === "PR";
          const found = served
            ? [
                {
                  name: code,
                  state,
                  kind: "zip",
                  city,
                  county: null,
                  ...(middle ?? { lat: 36.1, lng: -95.9 }),
                },
              ]
            : [];
          expect(await findPlaces(PHOTON, code), `${state} ${county}`).toEqual(found);
        }
        for (const name of towns) {
          const offered = await findPlaces(PHOTON, name);
          expect(offered.length).toBeGreaterThan(0);
          for (const place of offered)
            expect(place).toMatchObject({ kind: "city", state: "OK", city: null });
        }
      }),
      runs(100),
    );
  });
});

describe("the generated contract types", () => {
  const isPlainNumber = (name: string) => String(Number(name)) === name;
  const fieldName = fc
    .oneof(
      { arbitrary: fc.stringMatching(/^[A-Z][a-z]{1,6}(-[A-Z][a-z]{1,6}){1,2}$/), weight: 3 },
      { arbitrary: fc.stringMatching(/^[A-Za-z0-9_$ '"\\\n\u00e9-]{0,6}$/), weight: 3 },
      { arbitrary: fc.stringMatching(/^[a-zA-Z_][a-zA-Z0-9_]{0,6}$/), weight: 1 },
      {
        arbitrary: fc.constantFrom(
          "",
          "0",
          "1",
          "10",
          "a-b",
          "class",
          "static",
          "get",
          "#a",
          "é",
          "__proto__",
        ),
        weight: 1,
      },
    )
    // The generator writes a name such as 1a or 1e3 without quotes, so TypeScript can't read it
    // or reads another. No field of the contract starts with a digit.
    .filter((name) => !/^\d\w*$/.test(name) || isPlainNumber(name))
    // The check below reads the fields of a class, and a class keeps this name for itself.
    .filter((name) => name !== "constructor");
  const fields = fc.uniqueArray(
    fc.record({ name: fieldName, optional: fc.boolean(), nested: fc.boolean() }),
    { maxLength: 6, selector: ({ name }) => name },
  );

  let made = 0;
  // Generates the types of a contract whose only reply holds these objects, each inside the one
  // before it.
  function generated(objects: { name: string; optional: boolean; nested: boolean }[][]) {
    const id = `Generated${++made}n`;
    let inner: z.ZodType = z.string();
    const named = objects.toReversed().map((object, depth) => {
      const value = inner;
      const shape = object.map(({ name, optional, nested }) => {
        const type = nested ? value : z.string();
        return [name, optional ? type.optional() : type] as const;
      });
      inner = z.object(Object.fromEntries(shape)).meta({ id: `${id}${depth}` });
      return { id: `${id}${depth}`, schema: inner, object };
    });
    const routes: Record<string, Record<number, z.ZodType>> = RESPONSES;
    const real = { ...routes };
    try {
      for (const route of Object.keys(routes)) routes[route] = {};
      routes["GET /api/go"] = Object.fromEntries(named.map(({ schema }, k) => [200 + k, schema]));
      return { source: contractTypes(), named };
    } finally {
      Object.assign(routes, real);
      for (const { schema } of named) z.globalRegistry.remove(schema);
    }
  }

  // A class may hold the same fields as an interface, and unlike one it can be run.
  function declared(source: string, id: string) {
    const body = new RegExp(`^export interface ${id} (\\{\\n[^]*?\\n\\})$`, "m").exec(source)![1]!;
    const script = stripTypeScriptTypes(`(class ${body})`);
    const names = Object.getOwnPropertyNames(
      new (runInNewContext(script) as new () => Record<string, unknown>)(),
    );
    const lines = body.split("\n").slice(1, -1).filter(Boolean);
    expect(lines).toHaveLength(names.length);
    return names.map((name, line) => ({ name, optional: /\?: \w+;$/.test(lines[line]!) }));
  }

  it("declare exactly the fields of each object, whatever their names (#1167)", () => {
    const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : 1);
    fc.assert(
      fc.property(fc.array(fields, { minLength: 1, maxLength: 3 }), (objects) => {
        const { source, named } = generated(objects);
        for (const { id, object } of named) {
          expect(declared(source, id).toSorted(byName)).toEqual(
            object.map(({ name, optional }) => ({ name, optional })).toSorted(byName),
          );
        }
      }),
      runs(100),
    );
  });
});

describe("an app's Next.js settings", () => {
  const apps = join(API_ROOT, "..");
  const settings = readdirSync(apps).flatMap((app) =>
    readdirSync(join(apps, app))
      .filter((file) => /^next\.config\.[cm]?[jt]s$/.test(file))
      .map((file) => `${app}/${file}`),
  );

  it("stop the dev server writing agent rules into the app, in every app (#1146)", async () => {
    // The website's settings fill this in from a file on the computer when it is empty.
    vi.stubEnv("API_BASE_URL", "http://127.0.0.1:3000");
    expect(settings).toEqual(
      expect.arrayContaining([expect.stringMatching(/^api\//), expect.stringMatching(/^web\//)]),
    );
    for (const file of settings) {
      const { default: config } = (await import(pathToFileURL(join(apps, file)).href)) as {
        default: { agentRules?: unknown; experimental?: { agentUpgrade?: unknown } };
      };
      const { agentRules, experimental } = config;
      expect({ file, agentRules, agentUpgrade: experimental?.agentUpgrade }).toEqual({
        file,
        agentRules: false,
        agentUpgrade: false,
      });
    }
  });
});
