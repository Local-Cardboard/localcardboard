// What the import readers and the HTTP client promise, checked on the real code for every
// value of a finite domain. LCB_PROOFS=full runs the whole of each domain, and a normal
// run a part of it. Each test names its bounds. It stands for gzipLines (src/lib/gzip-lines.ts),
// readPrintings (src/lib/scryfall/printings.ts), unstorableText (src/lib/parse.ts),
// readPrices (src/lib/mtgjson/csv.ts), safetyBrake (src/lib/safety-brake.ts) and
// createHttpClient (src/lib/http-client/index.ts).
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { gzipLines } from "@/lib/gzip-lines";
import { createHttpClient } from "@/lib/http-client";
import { MtgjsonTally, readPrices } from "@/lib/mtgjson/csv";
import { isStorableText, unstorableText } from "@/lib/parse";
import { BRAKE_LIMITS, safetyBrake } from "@/lib/safety-brake";
import { PrintingTally, processPrintingLine, readPrintings } from "@/lib/scryfall/printings";
import { FIXTURE_DATE, priceLines, priceRow } from "../mtgjson-fixtures";
import { syntheticId, syntheticPrinting } from "../scryfall-fixtures";

const full = process.env.LCB_PROOFS === "full";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "lcb-proofs-imports-"));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

let files = 0;
async function gzipped(text: string): Promise<string> {
  const path = join(folder, `${files++}.gz`);
  await writeFile(path, gzipSync(text, { level: 1 }));
  return path;
}

async function all<T>(items: AsyncIterable<T>): Promise<T[]> {
  const list: T[] = [];
  for await (const item of items) list.push(item);
  return list;
}

// Every list of `length` entries of `of`, or of each length up to it.
function* tuples<T>(of: readonly T[], length: number): Generator<T[]> {
  if (length === 0) return yield [];
  for (const start of tuples(of, length - 1)) for (const each of of) yield [...start, each];
}
function* tuplesUpTo<T>(of: readonly T[], longest: number, shortest = 0): Generator<T[]> {
  for (let length = shortest; length <= longest; length++) yield* tuples(of, length);
}

describe("reading a gzipped file line by line", () => {
  // JSON writes a control character, a quote and a backslash as escapes, and UTF-8 has no
  // half of a surrogate pair. U+2028 and U+2029 still cut a record
  // (test/counterexamples/imports.test.ts).
  it("hands over whole each record that holds any other character a JSON string holds raw", async () => {
    const step = full ? 1 : 16;
    const records: string[] = [];
    for (let code = 0x20; code <= 0x10ffff; code += code < 0x3000 ? 1 : step) {
      const raw = String.fromCodePoint(code);
      if (/["\\\p{Surrogate}\u2028\u2029]/u.test(raw)) continue;
      records.push(`{"name":"${raw}"}`);
    }
    if (full) expect(records).toHaveLength(0x110000 - 0x20 - 2 - 2048 - 2);

    const read = gzipLines(await gzipped(`${records.join("\n")}\n`));
    const wrong: string[] = [];
    let at = 0;
    for await (const text of read) {
      if (text !== records[at]) wrong.push(`${at}: ${JSON.stringify(text)}`);
      if (wrong.length > 5) break;
      at++;
    }
    expect(wrong).toEqual([]);
    expect(at).toBe(records.length);
  }, 60_000);
});

describe("a printing ID on several lines of the card file", () => {
  const id = syntheticId(1);
  const paper = (changes: object) => syntheticPrinting(1, { keywords: ["Flying"], ...changes });
  // Each kind of line one ID can have, and what the import would store of it. The first two
  // differ only in a price, which it doesn't store.
  const kinds = {
    paper: { text: paper({}), stores: "paper" },
    otherPrice: { text: paper({ prices: { usd: "9.99" } }), stores: "paper" },
    otherPaper: { text: paper({ artist: "Someone else" }), stores: "other paper" },
    digital: { text: paper({ games: ["arena"] }), stores: "digital" },
    otherDigital: {
      text: paper({ games: ["arena"], keywords: ["Haste"] }),
      stores: "other digital",
    },
    odd: { text: paper({ set: "" }), stores: null },
  };
  type Kind = keyof typeof kinds;

  async function readLines(order: readonly Kind[]) {
    const tally = new PrintingTally();
    const text = order.map((kind) => kinds[kind].text).join("\n");
    const path = await gzipped(`${text}\n`);
    const staged = await all(readPrintings(path, tally));
    await rm(path);
    const skipped = tally.oddRecords.some((odd) => odd.id === id);
    return {
      // db/scryfall.ts keeps the stored row of each ID an odd record names.
      applied: skipped ? null : (staged[0]?.json ?? tally.digitalPrintings[0]?.id ?? "nothing"),
      kept: tally.kept,
      digital: [tally.digitalSkipped, tally.digitalPrintings.length],
      sets: tally.setCodes.size,
      keywords: [...tally.paperKeywords, ...tally.digitalKeywords],
    };
  }

  // Bounds: every order of 1 to 4 lines over the six kinds (1,554), or up to 2 in a normal run
  // (42). A fifth line adds nothing new: a reading tells apart only the first line, whether
  // one is odd and whether one stores something else.
  it("is applied when all its lines store the same, and else leaves the stored row and every count alone", async () => {
    let read = 0;
    for (const order of tuplesUpTo(Object.keys(kinds) as Kind[], full ? 4 : 2, 1)) {
      const { applied, ...counts } = await readLines(order);
      const stores = new Set(order.map((kind) => kinds[kind].stores));
      const [only] = stores;
      const what = order.join(", ");
      if (stores.size > 1 || !only) {
        expect(applied, what).toBeNull();
        expect(counts, what).toEqual({ kept: 0, digital: [0, 0], sets: 0, keywords: [] });
      } else if (only.endsWith("paper")) {
        expect(applied, what).toBe(jsonOf(kinds[order[0]!].text));
        expect(counts, what).toEqual({ kept: 1, digital: [0, 0], sets: 1, keywords: ["Flying"] });
      } else {
        const keyword = only === "digital" ? "Flying" : "Haste";
        expect(applied, what).toBe(id);
        expect(counts, what).toEqual({ kept: 0, digital: [1, 1], sets: 0, keywords: [keyword] });
      }
      read++;
    }
    expect(read).toBe(full ? 1554 : 42);
  }, 60_000);

  function jsonOf(text: string): string {
    const result = processPrintingLine(text, 1);
    if (result.kind !== "printing") throw new Error(`a line that is ${result.kind}`);
    return result.printing.json;
  }
});

describe("a printing with more than two faces", () => {
  // The stat columns read the first two faces only (statNumber in src/db/schema.ts), so a stat
  // on a third would be stored and never found. Bounds: each stat on each later face.
  it("is odd when a face past the second has a stat", () => {
    const { flavor_text: _, ...plain } = JSON.parse(syntheticPrinting(1)) as object & {
      flavor_text: string;
    };
    const kindOf = (count: number, at: number, changes: object) => {
      const card_faces = Array.from({ length: count }, (_, n) => ({
        ...{ name: `Face ${n}`, oracle_text: "Draw a card." },
        ...(n === at && changes),
      }));
      return processPrintingLine(JSON.stringify({ ...plain, card_faces }), 1).kind;
    };
    for (const stat of ["power", "toughness", "loyalty"]) {
      for (let count = 1; count <= 5; count++) {
        for (let at = 0; at < count; at++) {
          const what = `${stat} on face ${at + 1} of ${count}`;
          expect(kindOf(count, at, { [stat]: "1" }), what).toBe(at < 2 ? "printing" : "odd");
          expect(kindOf(count, at, { [stat]: null }), what).toBe("printing");
        }
      }
    }
  });
});

describe("text Postgres can't store", () => {
  // The search over the JSON text only tells apart these ten: a backslash, the characters of
  // an escape, a quote, U+0000, each half of a surrogate pair and one more escaped character.
  // The next test tries every other character in place of the last three.
  const characters = ["\\", "u", "0", "d", "8", '"', "\0", "\ud83c", "\udccf", "\n"];

  // Bounds: every string of up to 6 of them (1,111,111), or 4 in a normal run, as a value,
  // as a key and inside a list.
  it("is found in a JSON value exactly when one of its keys or strings holds some", () => {
    const wrong: string[] = [];
    let tried = 0;
    for (const each of tuplesUpTo(characters, full ? 6 : 4)) {
      const text = each.join("");
      const storable = isStorableText(text);
      for (const value of [text, { [text]: 1 }, { a: ["u0000", text] }]) {
        if ((unstorableText(value) === undefined) !== storable) wrong.push(JSON.stringify(value));
      }
      tried++;
    }
    expect(wrong).toEqual([]);
    expect(tried).toBe(full ? 1_111_111 : 11_111);
  }, 120_000);

  // Bounds: each of the 65,536 UTF-16 code units, alone and after a backslash.
  it("is U+0000 or any half of a surrogate pair, and nothing else", () => {
    const wrong: string[] = [];
    for (let unit = 0; unit <= 0xffff; unit++) {
      const character = String.fromCharCode(unit);
      const storable = unit > 0 && (unit < 0xd800 || unit > 0xdfff);
      const found = [character, `\\${character}`].map((text) => [
        isStorableText(text),
        unstorableText({ text }) === undefined,
      ]);
      if (found.flat().some((each) => each !== storable)) wrong.push(unit.toString(16));
    }
    expect(wrong).toEqual([]);
  });
});

describe("a market price read from MTGJSON's file", () => {
  // The exact rule on whole numbers: a price in thousandths of a dollar, half a cent up.
  const cents = (thousandths: number) => Math.floor((thousandths + 5) / 10);
  const stored = (thousandths: number) => {
    const rounded = cents(thousandths);
    if (rounded < 1 || rounded > 10_000_000) return undefined;
    const padded = String(rounded).padStart(3, "0");
    return `${padded.slice(0, -2)}.${padded.slice(-2)}`;
  };

  async function read(prices: readonly string[]): Promise<Map<number, string>> {
    const rows = prices.map((price) => priceRow({ uuid: syntheticId(1), price }));
    const text = [priceLines[0], ...rows].join("\n");
    const path = await gzipped(`${text}\n`);
    const tally = new MtgjsonTally();
    // A price outside the range is odd, and 10 odd records are a run's most.
    tally.odd.add = () => {};
    const read = await all(readPrices(path, FIXTURE_DATE, tally));
    await rm(path);
    return new Map(read.map((row) => [row.line - 2, row.price]));
  }

  async function check(prices: { text: string; thousandths: number }[]) {
    const found = await read(prices.map(({ text }) => text));
    const wrong = prices.flatMap(({ text, thousandths }, at) => {
      const want = stored(thousandths);
      return found.get(at) === want ? [] : [`${text} as ${found.get(at)}, not ${want}`];
    });
    expect(wrong.slice(0, 5)).toEqual([]);
  }

  const threeDecimals = (thousandths: number) =>
    `${Math.floor(thousandths / 1000)}.${String(thousandths % 1000).padStart(3, "0")}`;

  // Bounds: every price of three decimals from $0.000 to $9.999, around each power of ten and
  // around the most we believe. LCB_PROOFS=full reads all 100,002,000 up to $100,001.999.
  // Whole dollars and decimals add up on their own, so a fourth decimal can't matter: the
  // next test covers it.
  it("is its decimal rounded half up to the cent, from $0.01 to $100,000", async () => {
    const near = [10, 100, 1000, 10_000, 100_000].flatMap((dollars) =>
      Array.from({ length: 200 }, (_, i) => dollars * 1000 - 100 + i),
    );
    const low = Array.from({ length: 10_000 }, (_, i) => i);
    await check(
      [...low, ...near].map((thousandths) => ({ text: threeDecimals(thousandths), thousandths })),
    );
  });

  it("does not depend on a fourth decimal or on how many zeros it ends with", async () => {
    const prices = Array.from({ length: 200 }, (_, i) => i).flatMap((thousandths) =>
      ["0", "9", "0000000000000002", "9999999999999999"].map((more) => ({
        text: `${threeDecimals(thousandths)}${more}`,
        thousandths,
      })),
    );
    const short = Array.from({ length: 100 }, (_, i) => [
      { text: `7.${String(i).padStart(2, "0")}`, thousandths: 7000 + i * 10 },
      { text: `${i}.${i % 10}`, thousandths: i * 1000 + (i % 10) * 100 },
      { text: `${i}`, thousandths: i * 1000 },
    ]).flat();
    await check([...prices, ...short]);
  });

  // It takes minutes. LCB_PROOF_SHARD=2/4 reads the second quarter, so the quarters can run
  // side by side.
  it.runIf(full)(
    "is that at every price of three decimals up to $100,001.999",
    async () => {
      const [shard, shards] = (process.env.LCB_PROOF_SHARD ?? "1/1").split("/").map(Number);
      const dollars = 100_002;
      const from = Math.floor((dollars * (shard! - 1)) / shards!);
      const to = Math.floor((dollars * shard!) / shards!);
      for (let start = from; start < to; start += 100) {
        const length = (Math.min(start + 100, to) - start) * 1000;
        await check(
          Array.from({ length }, (_, i) => ({
            text: threeDecimals(start * 1000 + i),
            thousandths: start * 1000 + i,
          })),
        );
      }
    },
    600_000,
  );
});

describe("the safety brake", () => {
  // For each number stored, only the most that may go and one more can tell a wrong
  // comparison apart. Bounds: up to 2,000,000 stored, or 20,000 in a normal run, for each
  // limit. smt/imports.py proves it for every number up to 2^45.
  it("trips when more than the limit's exact share would go, and never at that share", () => {
    const wrong: string[] = [];
    const most = full ? 2_000_000 : 20_000;
    for (const [source, limit] of Object.entries(BRAKE_LIMITS)) {
      const parts = Math.round(1 / limit.share);
      const atLeast = "atLeast" in limit ? limit.atLeast : 0;
      for (let outOf = 0; outOf <= most; outOf++) {
        const allowed = Math.floor(outOf / parts);
        for (const wouldGo of [allowed, allowed + 1]) {
          const shares = [{ what: "printings", wouldGo, outOf }];
          const tripped = safetyBrake([{ limit, shares }], { allowMissing: true }).length === 1;
          if (tripped !== (wouldGo * parts > outOf && wouldGo >= atLeast)) {
            wrong.push(`${source}: ${wouldGo} of ${outOf}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe("a client told 429", () => {
  const api = "https://api.scryfall.com/sets";
  const file = "https://data.scryfall.io/file.gz";
  const elsewhere = "https://mtgjson.com/api/v5/Meta.json";
  const answers = {
    ok: () => new Response("body"),
    "404": () => new Response("no", { status: 404 }),
    "429": () => new Response("slow down", { status: 429 }),
    "429 for 45 s": () => new Response("", { status: 429, headers: { "retry-after": "45" } }),
    "429 for 90 s": () => new Response("", { status: 429, headers: { "retry-after": "90" } }),
    "500": () => new Response("oops", { status: 500 }),
    "no answer": () => {
      throw new Error("connection reset");
    },
    "a hop to Scryfall": () => new Response("", { status: 302, headers: { location: api } }),
    "a hop elsewhere": () => new Response("", { status: 302, headers: { location: elsewhere } }),
  };
  type Answer = keyof typeof answers;

  // One job: two requests at once, then a download, then one to another host.
  async function job(script: readonly Answer[]) {
    const given: string[] = [];
    const client = createHttpClient({
      fetch: async () => {
        const answer = script[given.length] ?? "ok";
        given.push(answer);
        return answers[answer]();
      },
      sleep: async () => {},
    });
    await Promise.allSettled([client.getJson(api), client.getText(api)]);
    await Promise.allSettled([client.download(file, join(folder, "download"), { bytes: 4 })]);
    await Promise.allSettled([client.getText(elsewhere)]);
    return given;
  }

  // Bounds: every way the first 5 answers can go (59,049), or the first 2 in a normal run,
  // the rest being good ones. Requests to hosts that aren't Scryfall's go one at a time, as
  // the importers send them.
  it("gets at most one more, and sends nothing after it", async () => {
    const wrong: string[] = [];
    let jobs = 0;
    for (const script of tuples(Object.keys(answers) as Answer[], full ? 5 : 2)) {
      const given = await job(script);
      const limited = given.flatMap((answer, at) => (answer.startsWith("429") ? [at] : []));
      const second = limited[1];
      const askedTooLong = given.indexOf("429 for 90 s");
      const last = Math.min(second ?? Infinity, askedTooLong < 0 ? Infinity : askedTooLong);
      if (last !== Infinity && given.length !== last + 1) wrong.push(script.join(", "));
      jobs++;
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(jobs).toBe(9 ** (full ? 5 : 2));
  }, 300_000);
});

describe("Retry-After", () => {
  const DAY = 86_400_000;
  const names = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const longNames = [
    ...["Sunday", "Monday", "Tuesday", "Wednesday"],
    ...["Thursday", "Friday", "Saturday"],
  ];
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const two = (value: number) => String(value).padStart(2, "0");

  // The three forms of RFC 9110 section 5.6.7, written out from a time's own fields.
  function written(time: Date) {
    const day = time.getUTCDate();
    const month = months[time.getUTCMonth()]!;
    const year = time.getUTCFullYear();
    const clock = [time.getUTCHours(), time.getUTCMinutes(), time.getUTCSeconds()]
      .map(two)
      .join(":");
    const weekday = time.getUTCDay();
    return {
      fixed: `${names[weekday]}, ${two(day)} ${month} ${year} ${clock} GMT`,
      twoDigitYear: `${longNames[weekday]}, ${two(day)}-${month}-${two(year % 100)} ${clock} GMT`,
      asctime: `${names[weekday]} ${month} ${String(day).padStart(2)} ${clock} ${year}`,
    };
  }

  // How long the client waits after a 503 carrying each header, at `now`, or undefined when
  // it falls back to its own wait of 1 second. One maxRetries for each header.
  async function waits(headers: readonly string[], now: number): Promise<(number | undefined)[]> {
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const waited: (number | undefined)[] = [];
      for (const header of headers) {
        let asked = 0;
        const client = createHttpClient({
          maxRetries: 1,
          fetch: async () =>
            asked++ === 0
              ? new Response(null, { status: 503, headers: { "retry-after": header } })
              : new Response("ok"),
          sleep: async (ms) => void waited.push(ms === OWN_WAIT ? undefined : ms),
        });
        try {
          await client.getText("https://example.com/");
        } catch (error) {
          const seconds = /asked to wait (\d+) seconds/.exec(String(error))?.[1];
          waited.push(Number(seconds) * 1000);
        }
      }
      return waited;
    } finally {
      clock.mockRestore();
    }
  }
  // No header below asks for exactly the client's own first wait.
  const OWN_WAIT = 1000;

  // Bounds: in each form, every day from 1900 to 2199 a moment after it began, seen from 30
  // seconds earlier. A normal run takes every 397th day.
  it("is waited out exactly, as a date in any of the three forms", async () => {
    const wrong: string[] = [];
    let read = 0;
    const last = Date.UTC(2200, 0, 1);
    for (let day = Date.UTC(1900, 0, 1); day < last; day += full ? DAY : 397 * DAY) {
      const until = day + 37_000;
      const forms = Object.values(written(new Date(until)));
      const waited = await waits(forms, until - 30_000);
      waited.forEach((ms, at) => {
        if (ms !== 30_000) wrong.push(`${forms[at]}: ${ms}`);
      });
      read += forms.length;
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    if (full) expect(read).toBe(3 * 109_573);
  }, 300_000);

  // Bounds: each second of a day, and the leap second. A normal run takes every 601st.
  it("reads every time of day", async () => {
    const midnight = Date.UTC(2026, 11, 23);
    const wrong: string[] = [];
    for (let second = 0; second < 86_400; second += full ? 1 : 601) {
      const until = midnight + second * 1000;
      const [ms] = await waits([written(new Date(until)).fixed], until - 7000);
      if (ms !== 7000) wrong.push(`${second}: ${ms}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    const leap = "Sat, 31 Dec 2016 23:59:60 GMT";
    expect(await waits([leap], Date.UTC(2017, 0, 1) - 5000)).toEqual([5000]);
  }, 120_000);

  // Bounds: each two-digit year, seen from each year from 1970 to 2150 on five days, Feb 29
  // among them. Every date has its weekday right for the year RFC 9110 says it means. A normal
  // run looks from three of the years.
  it("takes a two-digit year for the latest one that isn't more than 50 years ahead", async () => {
    const wrong: string[] = [];
    for (let year = 1970; year <= 2150; year += full ? 1 : 90) {
      for (const [month, day] of [
        [0, 1],
        [1, 28],
        [1, 29],
        [5, 15],
        [11, 31],
      ] as const) {
        const now = new Date(Date.UTC(year, month, day, 12));
        if (now.getUTCDate() !== day) continue;
        for (let ahead = -49; ahead <= 50; ahead++) {
          // The same moment `ahead` years on, where it exists.
          const until = new Date(Date.UTC(year + ahead, month, day, 12));
          if (until.getUTCDate() !== day || until.getUTCFullYear() < 1900) continue;
          const [ms] = await waits([written(until).twoDigitYear], now.getTime());
          const want = Math.max(until.getTime() - now.getTime(), 0);
          if (ms !== want) wrong.push(`${until.toISOString()} from ${now.toISOString()}: ${ms}`);
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 120_000);

  // Bounds: every day-of-month from 0 to 32 with every month and weekday, in 2027 and the
  // leap year 2028. Only the one weekday each real date has is read. A normal run takes
  // February and a month that doesn't exist.
  it("is left to the client's own wait when the date doesn't exist or its weekday is wrong", async () => {
    const wrong: string[] = [];
    for (const year of [2027, 2028]) {
      for (const [month, name] of [...months, "Foo", "jan"].entries()) {
        if (!full && name !== "Feb" && name !== "Foo") continue;
        for (let day = 0; day <= 32; day++) {
          const at = new Date(Date.UTC(year, month, day));
          const real = month < 12 && at.getUTCMonth() === month && at.getUTCDate() === day;
          for (const [weekday, short] of names.entries()) {
            const [ms] = await waits(
              [`${short}, ${two(day)} ${name} ${year} 00:00:00 GMT`],
              at.getTime() - 9000,
            );
            const want = real && at.getUTCDay() === weekday ? 9000 : undefined;
            if (ms !== want) wrong.push(`${short} ${day} ${name} ${year}: ${ms}`);
          }
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 120_000);

  it("is waited out when given in seconds, and ignored when it is neither", async () => {
    expect(await waits(["0", "2", "007", "60", "61", "86400"], 0)).toEqual([
      0, 2000, 7000, 60_000, 61_000, 86_400_000,
    ]);
    const malformed = ["-1", "1.5", "+5", "5 s", "soon", "0x10", "2026-12-23T00:00:00Z"];
    expect(await waits(malformed, 0)).toEqual(malformed.map(() => undefined));
  });
});
