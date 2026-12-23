import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { maxHeaderSize } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  escapesAsRead,
  foldAeLigature,
  marksAsRead,
  nameLettersAsRead,
  nameWordAsMatched,
  phraseAsMatched,
  phraseValueCaseFolded,
} from "@/db/fold";
import { isOnEarth, parseArea } from "@/db/geography";
import { goPath } from "@/db/go-endpoint";
import { clickPages } from "@/db/schema";
import { typesFoundBy, typesGiven, wholeTypes } from "@/db/search/sql-helpers";
import { foldName, markedWords, nameAsSpaced, squashTag } from "@/db/search/daemon-ops";
import { commandArgs, readArea } from "@/lib/command-args";
import { RESPONSES } from "@/lib/contract";
import { createHealth, type HealthEntry } from "@/lib/health/index";
import type { HttpClient } from "@/lib/http-client";
import { REFUSAL_STATUS, refuse } from "@/lib/refusal";
import { savingSearch } from "@/lib/scryfall/saved-answers";
import type { SearchOptions } from "@/lib/scryfall/search";
import { readSearch } from "@/lib/search/reader";
import { shopSlug } from "@/lib/shop-file";
import { fixtureTypeCatalogs } from "../scryfall-fixtures";
import { chooseTestDatabase } from "../test-database";

// Claim: two parts of the code that must say the same thing do. Each test names the two
// parts and its bounds, and LCB_PROOFS=full widens the larger ones. cross-engines.test.ts
// holds the claims that need a database or the daemon.

const full = process.env.LCB_PROOFS === "full";
const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

// The one value `pattern` finds in a source file.
function only(path: string, pattern: RegExp): string {
  const found = [...source(path).matchAll(new RegExp(pattern, "g"))].map(([, value]) => value);
  expect(found, `${pattern} in ${path}`).toHaveLength(1);
  return found[0]!;
}
const number = (path: string, pattern: RegExp) => Number(only(path, pattern).replaceAll("_", ""));

// Every text of up to `most` of these characters.
function texts(characters: string[], most: number): string[] {
  let last = [""];
  const all = [...last];
  for (let length = 1; length <= most; length++) {
    last = last.flatMap((text) => characters.map((character) => text + character));
    all.push(...last);
  }
  return all;
}

// card-database-tests.mjs guards `lcb-verify.sh run`, and knows only some of the ways to
// start the tests. test-database.ts guards the tests themselves.
describe("the tests on a verification copy's database", () => {
  it("refuse to start, whatever started them", () => {
    const folders = texts(["a", "0", "_"], 3).slice(1);
    const names = folders.map((folder) => `lcb_verify_${folder}-0123456789abcdef`);
    expect(source("src/tools/lcb-verify.sh")).toContain('DB="lcb_verify_$NAME"');
    for (const name of [...names, ...names.map((one) => one.toUpperCase()), "localcardboard"]) {
      for (const url of [`postgresql:///${name}`, `postgresql:///postgres?database=${name}`]) {
        for (const TEST_DATABASE of [undefined, "", "pglite"]) {
          for (const socketExists of [true, false]) {
            const env = { DATABASE_URL: url, TEST_DATABASE };
            expect(() => chooseTestDatabase(env, ".", socketExists), url).toThrow(
              "Tests reset the tables they touch",
            );
          }
        }
      }
    }
  });
});

// searchd/src/query/texts.rs keeps texts end to end with a NUL after each, so a needle
// with a NUL could match across two of them. The reader refuses a typed NUL (#551).
describe("the texts a search is sent to the daemon with", () => {
  const FOLDS: Record<string, (text: string) => string | string[] | null> = {
    marksAsRead,
    escapesAsRead,
    foldAeLigature,
    nameLettersAsRead,
    nameWordAsMatched,
    phraseAsMatched,
    phraseValueCaseFolded,
    foldName,
    nameAsSpaced,
    markedWords,
    squashTag,
    lowered: (text) => text.toLowerCase(),
  };

  it("hold no NUL, as no fold makes one from any other character", () => {
    expect(readSearch("bolt\0")).toMatchObject({ ok: false, reason: "nul-character" });
    const STEP = 1_000;
    let characters = 0;
    for (let start = 0; start <= 0x10ffff; start += STEP) {
      // A normal run takes every 32nd thousand past the alphabets with folds of their own.
      if (!full && start > 20_000 && (start / STEP) % 32 !== 0) continue;
      const codes = Array.from({ length: STEP }, (_, at) => start + at);
      const text = codes
        .filter((code) => code > 0 && code <= 0x10ffff)
        .map((code) => String.fromCodePoint(code))
        .join("");
      characters += codes.length;
      for (const [name, fold] of Object.entries(FOLDS)) {
        const folded = [fold(text) ?? ""].flat().join("");
        if (folded.includes("\0")) expect.unreachable(`${name} from U+${start.toString(16)}`);
      }
    }
    expect(characters).toBeGreaterThan(full ? 1_114_000 : 50_000);
  });
});

// type-patterns.json holds both patterns the site sends for t:, with TYPE as the only type.
// searchd/src/query/eval/site_requests.rs puts every type in its place and checks that the
// daemon reads the type back.
describe("the patterns the site sends for a card type", () => {
  it("are the ones the daemon's test reads, with the type in place", () => {
    const file = readFileSync("test/fixtures/type-patterns.json", "utf8");
    const { word, line, given } = JSON.parse(file) as Record<"word" | "line" | "given", string>;
    const catalogs = Object.values(fixtureTypeCatalogs).flatMap(({ data }) => data);
    const types = [...new Set(catalogs.map((type) => type.toLowerCase()))];
    expect(types.length).toBeGreaterThan(400);
    const lists = [...types.map((type) => [type]), typesFoundBy("urza"), types];
    expect(typesFoundBy("urza")).toHaveLength(3);
    for (const list of lists) {
      expect(typesFoundBy(list[0]!).slice(0, 1), list[0]).toEqual([list[0]]);
      // B.O.B. is the one type with a character that a pattern reads another way.
      const words = list.join("|").replaceAll(".", "\\.");
      expect(wholeTypes(list)).toBe(line.replace(word, () => words));
      expect(typesGiven(list)).toBe(given.replace(word, () => words));
    }
  });
});

// "Did you mean" and the fewest letters are written out in both languages.
describe("a limit both search engines hold", () => {
  const rust = (path: string, pattern: RegExp) => number(`searchd/src/${path}`, pattern);
  const names = "src/db/search/names.ts";

  it("is the same for 'did you mean'", () => {
    const lookup = number(names, /LOOKUP_WORD_SIMILARITY = ([\d.]+);/);
    expect(rust("query/search.rs", /least_of\(([\d.]+), tris\.len\(\)\)/)).toBe(lookup);
    expect(rust("query/search.rs", /word_similarity\(.*\)\) >= ([\d.]+)/)).toBe(lookup);
    const seconds = rust(
      "query/search.rs",
      /DYM_TIME_LIMIT: Duration = Duration::from_secs\((\d+)\)/,
    );
    expect(seconds * 1_000).toBe(number(names, /SUGGESTION_TIME_LIMIT_MS = ([\d_]+);/));
    // Both read this one from names.ts.
    expect(source("src/db/search/daemon-search.ts")).toMatch(
      /import \{[^}]*\bSUGGESTION_SIMILARITY\b[^}]*\} from "\.\/names"/,
    );
  });

  it("is the same for the fewest letters a suggestion needs", () => {
    const fewest = number("src/db/search/suggest.ts", /const FEWEST_LETTERS = (\d+);/);
    expect(fewest).toBe(2);
    expect(number("src/tools/suggest-bench.ts", /const FEWEST_LETTERS = (\d+);/)).toBe(fewest);
    expect(
      number(
        "src/lib/search/suggest-rank.ts",
        /if \(tf\.length < (\d+)\) return \{ syntax: false, names: \[\]/,
      ),
    ).toBe(fewest);
    expect(number("src/db/card-names.ts", /length\(other\.folded\) >= (\d+)/)).toBe(fewest);
    expect(rust("suggest.rs", /const FEWEST_LETTERS: usize = (\d+);/)).toBe(fewest);
    expect(rust("suggest/plan.rs", /typed_folded\.len\(\) >= (\d+)\s*\}/)).toBe(fewest);
  });
});

// contract.ts allows any parameters after the slug, and clicks.ts reads two of them.
describe("goPath", () => {
  it("builds the link the contract describes, for every short slug", () => {
    const shops = RESPONSES["GET /api/shops"][200];
    const described = new RegExp(z.toJSONSchema(shops).$defs!.GoPath!.pattern!);
    const printing = "00000000-0000-4000-8000-00000000000a";
    const characters = ["a", "z", "0", "9", "-"];
    const slugs = texts(characters, full ? 4 : 3).filter((slug) => shopSlug.test(slug));
    expect(slugs).toHaveLength(full ? 484 : 100);
    for (const slug of slugs) {
      for (const from of clickPages) {
        for (const shown of [undefined, printing]) {
          const link = goPath(slug, from, shown);
          expect(link).toMatch(described);
          const read = new URL(link, "http://localhost").searchParams;
          expect([read.get("shop"), read.get("from"), read.get("printing")]).toEqual([
            slug,
            from,
            shown ?? null,
          ]);
          expect(read.size).toBe(shown ? 3 : 2);
        }
      }
    }
  });
});

describe("a refusal", () => {
  it("is never kept by a browser or a proxy, whatever it refuses", () => {
    for (const refusal of Object.keys(REFUSAL_STATUS) as (keyof typeof REFUSAL_STATUS)[]) {
      const body = { refusal, message: "No." } as Parameters<typeof refuse>[0];
      expect(refuse(body).response.headers.get("Cache-Control"), refusal).toBe("no-store");
    }
  });
});

// The reader counts characters, and an address counts bytes.
describe("the address of a search", () => {
  it("fits in the 16 KB Node reads, whatever 1,000 characters it holds", () => {
    let longest = 0;
    for (let code = 0; code <= 0x10ffff; code += full || code < 0x10000 ? 1 : 257) {
      const bytes = new URLSearchParams({ q: String.fromCodePoint(code) }).toString().length - 2;
      longest = Math.max(longest, bytes);
    }
    expect(longest).toBe(12);

    const most = "\u{10ffff}".repeat(1_000);
    expect(readSearch(most).ok).toBe(true);
    expect(readSearch(`${most}a`)).toMatchObject({ ok: false, reason: "too-long" });
    const id = "00000000-0000-4000-8000-00000000000a";
    const place = {
      place: "-89.99999999999999,-179.99999999999997",
      miles: "1.7976931348623157e305",
    };
    const search = `/api/search?${new URLSearchParams({ q: most, ...place, page: "9007199254740991" })}`;
    // docs/api/cards.md sends the search again with the shop and its price.
    const offer = { printing: id, shop: "s".repeat(100), price: "99999999.99", pageSize: "48" };
    const check = `/api/cards/${id}?${new URLSearchParams({ q: most, ...place, ...offer, cursor: id })}`;
    expect(maxHeaderSize).toBe(16_384);
    // What is left is for the browser's own headers, which take under 2 KB without cookies.
    expect(maxHeaderSize - Math.max(search.length, check.length)).toBeGreaterThan(3_900);
  });
});

// photon.ts passes on whatever numbers Photon sends, and src/tools/places-index.ts doesn't
// check the rows it fills Photon with. So a place is only sure to work within these bounds.
describe("a place the contract describes", () => {
  it("is one a search accepts, at and just past each bound", () => {
    const places = RESPONSES["POST /api/places"][200];
    const step = [0, 1e-7, 2 ** -46, ...(full ? [Number.MIN_VALUE, 2 ** -45, 0.1, 1] : [])];
    const around = (bound: number) =>
      [-1, 1].flatMap((side) => step.flatMap((by) => [side * bound - by, side * bound + by]));
    const latitudes = [...around(90), ...around(0), NaN, Infinity, -Infinity];
    const longitudes = [...around(180), ...around(0), NaN, Infinity, -Infinity];
    let accepted = 0;
    for (const lat of latitudes) {
      for (const lng of longitudes) {
        const named = { name: "Tulsa", state: "OK", kind: "city", city: null, county: null };
        const described = places.safeParse({ ok: true, places: [{ ...named, lat, lng }] }).success;
        expect(isOnEarth({ lat, lng }), `${lat},${lng}`).toBe(described);
        const area = parseArea(`${lat},${lng}`, "10");
        expect("area" in area, `${lat},${lng}`).toBe(described);
        if (!("area" in area)) continue;
        accepted++;
        // Text and back gives the same number, so the search is around that very place.
        expect(area.area!.place.lat).toBe(lat + 0);
        expect(area.area!.place.lng).toBe(lng + 0);
      }
    }
    expect(accepted).toBeGreaterThan(full ? 500 : 100);
  });
});

// deploy/dev/search.sh publishes, waits, then reads the daemon's line from /api/health.
describe("the updater's look at the health answer", () => {
  const script = readFileSync("../../deploy/dev/search.sh", "utf8");
  const waited = Number(/SEARCH_HEALTH_WAIT:-(\d+)\}/.exec(script)![1]) * 1_000;

  it("reads the daemon's line by the name and statuses the health answer uses", () => {
    expect(script).toContain(`jq -er '.checks[] | select(.name == "daemon").status'`);
    expect(source("src/lib/health/daemon.ts")).toContain('name: "daemon" | "standby" = "daemon"');
    const compared = [...script.matchAll(/\$status == (\w+)/g)].map(([, status]) => status);
    expect(new Set(compared)).toEqual(new Set(["unused", "ok"]));
    const statuses = only("src/lib/health/index.ts", /status: ("ok" \| [^;]+);/);
    for (const status of compared) expect(statuses).toContain(`"${status}"`);
  });

  it("never sees an answer worked out before it published, to the millisecond", async () => {
    let clock = 0;
    let published = false;
    const entry = (): HealthEntry => ({ name: "daemon", status: published ? "ok" : "stale" });
    const check = { name: "daemon", unusedWhenPostgresDown: false, run: async () => [entry()] };
    const wait = () => new Promise<void>(() => {});
    // Someone else asked `before` ms ahead of the publication, and again at any time after.
    for (let before = 0; before <= waited + 1_000; before += full ? 1 : 97) {
      const health = createHealth({ checks: [check], now: () => clock, wait });
      published = false;
      clock = 0;
      await health();
      clock = before;
      published = true;
      clock += waited;
      expect((await health()).report.checks, `${before} ms`).toEqual([
        { name: "daemon", status: "ok" },
      ]);
    }
  });
});

// Only the daemon's own user may reload it (searchd/src/serve/peer.rs). Whoever publishes by
// hand must use that account too.
describe("the services", () => {
  const units = (folder: string) =>
    readdirSync(`../../deploy/${folder}`)
      .filter((file) => file.endsWith(".service"))
      .map((file) => [file, readFileSync(`../../deploy/${folder}/${file}`, "utf8")] as const);
  const values = (unit: string, key: string) =>
    [...unit.matchAll(new RegExp(`^${key}=(.*)$`, "gm"))].map(([, value]) => value);

  it("all run as the search daemon's user, and use the socket it opens", () => {
    const live = units("live");
    const sockets = live.flatMap(([file, unit]) => {
      expect(values(unit, "User"), file).toEqual(["lcb"]);
      return values(unit, "Environment=LCB_SEARCH_SOCKET").map((socket) => [file, socket]);
    });
    const socket = "/run/lcb/search.sock";
    expect(Object.fromEntries(sockets)).toEqual({
      "lcb-searchd.service": socket,
      "lcb-player-api.service": socket,
      "lcb-search-publish.service": socket,
    });
    // On the dev machine they are all one user's services.
    const dev = units("dev");
    expect(dev.length).toBeGreaterThan(1);
    for (const [file, unit] of dev) expect(values(unit, "User"), file).toEqual([]);
  });
});

describe("a saved Scryfall answer", () => {
  it("comes back only for a search with the same address", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lcb-cross-answers-"));
    try {
      // The stand-in answers each address with the address, so a mixed-up answer shows.
      let asked: string | undefined;
      const client = {
        getResponse: async (url: string) => {
          asked = url;
          const body = { object: "error", status: 404, details: url };
          return Response.json(body, { status: 404 });
        },
      } as unknown as HttpClient;
      const search = savingSearch(client, { dir, now: () => new Date("2026-11-04T12:00:00Z") });
      const more = ["bolt ", "Bolt", "bolt&unique=art"];
      const queries = ["bolt", "bolt&page=2", '","prints",true,2]', ...(full ? more : [])];
      const requests: [string, SearchOptions][] = queries.flatMap((query) =>
        ([undefined, "cards", "art", "prints"] as const).flatMap((unique) =>
          [undefined, false, true].flatMap((includeExtras) =>
            [undefined, 1, 2, 12].map((page): [string, SearchOptions] => [
              query,
              { unique, includeExtras, page },
            ]),
          ),
        ),
      );
      // Page 1 is the page Scryfall gives when none is named.
      const address = (url: string) => url.replace(/&page=1$/, "");
      for (const [query, options] of requests) await search(query, options);
      const own = new Map<string, string>();
      for (const [query, options] of requests) {
        asked = undefined;
        const fresh = savingSearch(client, { dir: undefined });
        await fresh(query, options);
        own.set(JSON.stringify([query, options]), address(asked!));
        asked = undefined;
        const { answer, savedAt } = await search(query, options);
        expect(asked).toBeUndefined();
        expect(savedAt).toBeDefined();
        expect(address(answer.details!)).toBe(own.get(JSON.stringify([query, options])));
      }
      expect(new Set(own.values()).size).toBe(queries.length * 4 * 2 * 3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("commandArgs", () => {
  const read = (args: string[]) =>
    parseArgs({
      args: commandArgs(args),
      allowPositionals: true,
      options: { place: { type: "string" }, miles: { type: "string" } },
    });

  it("keeps every search of up to five characters but a long option", () => {
    const typed = texts(["-", " ", "a", "=", ":", '"'], full ? 5 : 4).filter(
      (text) => !text.startsWith("--"),
    );
    expect(typed.length).toBeGreaterThan(full ? 9_000 : 1_500);
    for (const text of typed) {
      expect(
        read([text]).positionals.map((one) => one.trim()),
        text,
      ).toEqual([text.trim()]);
    }
  });

  it("keeps a place in every quarter of the world", () => {
    for (const lat of ["36.154", "-36.154", "0", "-0", "90", "-90", "-.5", "-1e-7"]) {
      for (const lng of ["95.9928", "-95.9928", "0", "-0", "180", "-180", "-.5", "-1e-7"]) {
        for (const comma of [",", ", ", " , "]) {
          const { place } = read(["--place", `${lat}${comma}${lng}`]).values;
          expect(readArea(place, "10")!.place, place).toEqual({
            lat: Number(lat),
            lng: Number(lng),
          });
        }
      }
    }
  });

  // Without this scryfall-search.ts would save an answer under " -is:digital".
  it("is trimmed by each command that reads a search from it", () => {
    const folders = ["src/db/search", "src/tools", "src/lib", "src/db"];
    const callers = folders
      .flatMap((folder) => readdirSync(folder).map((file) => join(folder, file)))
      .filter((path) => path.endsWith(".ts") && existsSync(path))
      .filter(
        (path) => /[^\w]commandArgs\(/.test(source(path)) && !path.endsWith("command-args.ts"),
      );
    expect(callers.toSorted()).toEqual([
      "src/db/search/command.ts",
      "src/db/search/suggest-command.ts",
      "src/tools/dev-assets-server.ts",
      "src/tools/scryfall-search.ts",
    ]);
    for (const path of callers) {
      const takesSearches = /allowPositionals: true/.test(source(path));
      expect(/positionals\.map\(\((\w+)\) => \1\.trim\(\)\)/.test(source(path)), path).toBe(
        takesSearches,
      );
    }
  });
});
