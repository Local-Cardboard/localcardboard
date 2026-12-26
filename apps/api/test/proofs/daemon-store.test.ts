// What the search daemon's snapshot keeps of Postgres, checked with the real builder, stock
// update, daemon, Postgres and site code over a made-up card database: each section
// (searchd/src/builder, stock.rs, stock_update.rs), and what a request, a reply or a snapshot
// file can be (searchd/src/serve, check.rs, loaded.rs, db/search/daemon-connection.ts).
// LCB_PROOFS=full checks more of each.
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { crc32 } from "node:zlib";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { nameAsMatched, phraseCaseFolded } from "@/db/fold";
import { marketPrice, printingMarketPrice } from "@/db/prices";
import { cardPrinting, exactNamesOf, flavorNameOf } from "@/db/schema";
import { snapshotPlan } from "@/db/search/closed-sql";
import { closeSearchDaemons, SearchDaemon } from "@/db/search/daemon-client";
import { DaemonConnection, type Reply } from "@/db/search/daemon-connection";
import { dayOfIso, type Meta } from "@/db/search/daemon-ops";
import { RESULT_KEYS, search } from "@/db/search/engine";
import { extraPrinting } from "@/db/search/extras";
import { colourPlace } from "@/db/search/order";
import {
  defaultPrinting,
  representativeColumns,
  representativeOrder,
} from "@/db/search/representative";
import { frontStat, rarityPlace, universesBeyond } from "@/db/search/sql-helpers";
import { suggest } from "@/db/search/suggest";
import { countedShopOrder, loadShops } from "@/db/shops";
import { cardKey, isShown, printingImagesJson } from "@/db/shown-printings";
import { KEY_KIND } from "@/lib/search/suggest-keys";
import { KEY_BITS } from "@/lib/search/suggest-plan";
import { openTestDatabase, resetScryfall, resetShops, resetTags } from "../db";
import type { TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import {
  editedLine,
  importSnapshot,
  loadStock,
  markMissing,
  setIdOf,
  suggestCardLines,
  suggestSetLines,
  testArea,
  testShops,
  type TestStockLine,
} from "../search-fixtures";
import { SnapshotFile } from "./daemon-store-snapshot";
import { StandInPostgres, type Settings, type Target } from "./daemon-store-targets";

/** One way to write a part of a database address, and what it means if the builder takes it. */
interface Way {
  at?: string;
  query?: string;
  settings: Settings;
  takes?: string;
}

const FULL = process.env.LCB_PROOFS === "full";
vi.setConfig({ testTimeout: FULL ? 1_800_000 : 30_000 });
const gate = daemonTestGate("test/proofs/daemon-store.test.ts");

const MAX_FRAME = 16 << 20;
const DEAREST = "99999999.99";

let database: TestDatabase;
let daemon: RunningDaemon;
let folder: string;
let built: SnapshotFile;
let meta: Meta & { builtAtMs: number; stockAtMs: number; sets: { id: string[] } };
let sids: string[];

// Every printing the search tests use, or enough of them to fill every column.
function fixturePrintings(): string[] {
  const byId = new Map<string, string>();
  const files = readdirSync("test/fixtures/search").filter(
    (file) => file === "sets.jsonl" || !/sets?\.jsonl$|set-list|digital/.test(file),
  );
  const some = /^(printings|layouts|look|rules-types|sets|special-foils|stats|extras|text)\.jsonl$/;
  for (const file of FULL ? files : files.filter((name) => some.test(name))) {
    for (const line of readFileSync(`test/fixtures/search/${file}`, "utf8").trim().split("\n")) {
      byId.set((JSON.parse(line) as { id: string }).id, line);
    }
  }
  return [...byId.values()];
}

// One card's printings, each with another mix of what the site's orders read: the date (one
// not out yet), language, is:default, promo, kind of set, set code and collector number.
const ORDER_SETS = [
  { code: "lcba", set_type: "expansion", promos: [true, false] },
  { code: "lcbb", set_type: "promo", promos: [true, false] },
  // Every printing in this one is a promo, so it counts as a promo set for some orders.
  { code: "lcbc", set_type: "masterpiece", promos: [true] },
];

function orderPrintings(): string[] {
  const base = suggestCardLines.find((line) => line.includes('"name":"Counterspell"'))!;
  const lines: string[] = [];
  for (const { code, promos } of ORDER_SETS)
    for (const released_at of ["2001-02-03", "2020-05-06", "2999-01-01"])
      for (const lang of ["en", "ja"])
        for (const border_color of ["black", "borderless"])
          for (const promo of promos)
            for (const collector_number of ["9", "10", "10★"]) {
              const changes = { set: code, released_at, lang, border_color, promo };
              lines.push(editedLine(base, 0xa000 + lines.length, { ...changes, collector_number }));
            }
  return lines;
}

function orderSets(): string[] {
  const base = JSON.parse(suggestSetLines[0]!) as Record<string, unknown>;
  return ORDER_SETS.map(({ code, set_type }) =>
    JSON.stringify({ ...base, id: setIdOf(code), code, set_type, name: `Set ${code}` }),
  );
}

// The same card's printings outside paper, in two sets, so that no two of its counts match.
function digitalPrintings(): string[] {
  const base = suggestCardLines.find((line) => line.includes('"name":"Counterspell"'))!;
  return ["lcbd", "lcbd", "lcbe"].map((set, n) =>
    editedLine(base, 0xa800 + n, {
      set,
      digital: true,
      games: ["arena"],
      collector_number: `${n}`,
    }),
  );
}

// Lines in every finish, in two languages and conditions, with and without a price.
function stockLines(printings: string[], shops: string[], prices: (string | null)[]) {
  let next = 0;
  const lines: TestStockLine[] = [];
  printings.forEach((scryfallId, p) =>
    shops.forEach((shop, s) => {
      if ((p + s) % 3 === 0) return;
      for (const finish of ["nonfoil", "foil", "etched"] as const)
        for (const lang of ["en", "ja"])
          for (const condition of ["near_mint", "damaged"] as const) {
            if (next % 4 === 0 && lang === "ja") continue;
            const shopPrice = prices[next++ % prices.length]!;
            const inStock = next % 13 !== 0;
            lines.push({
              shop,
              scryfallId,
              finish,
              lang,
              condition,
              shopPrice,
              quantity: null,
              inStock,
            });
          }
    }),
  );
  return lines;
}

// None, two alike, and the least and most a price of each length can be.
const PRICES = [
  ...[null, "2.50", "2.50", "0.01", "0.09", "0.10", "0.99", DEAREST],
  ...Array.from({ length: 8 }, (_, k) => `1${"0".repeat(k)}.00`),
  ...Array.from({ length: 7 }, (_, k) => `${"9".repeat(k + 1)}.99`),
];
const SHOPS = testShops.map(({ slug }) => slug);

const buildArgs = (out: string) => {
  const plan = join(folder, "plan.json");
  return ["build", "--closed-sql", plan, "--out", out];
};

function build(out: string, ...extra: string[]) {
  const ran = spawnSync(gate.requireBinary(), [...buildArgs(out), ...extra], {
    encoding: "utf8",
  });
  expect(ran.stderr).toBe("");
  expect(ran.status).toBe(0);
}

function updateStock(path: string) {
  const ran = spawnSync(gate.requireBinary(), ["update-stock", "--snapshot", path], {
    encoding: "utf8",
  });
  expect(ran.stderr).toBe("");
  expect(ran.status).toBe(0);
}

const connection = () => new DaemonConnection(daemon.socket, () => {});
const rows = <T>(query: SQL) => database.rows<T>(query);
const planned = <T>(name: string) => rows<T>(sql.raw(snapshotPlan().queries[name]!));

const cents = (price: string | null) =>
  price === null ? -1n : BigInt(price.replace(/^(\d+)\.(\d\d)$/, "$1$2"));

describe.skipIf(gate.skip)("the daemon's snapshot", { shuffle: false }, () => {
  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "lcb-proof-store-"));
    writeFileSync(join(folder, "plan.json"), JSON.stringify(snapshotPlan()));
    database = await openTestDatabase();
    await resetShops(database);
    await loadShops(database.db, testShops);
    await resetTags(database);
    await resetScryfall(database);
    await importSnapshot(database, {
      sets: [...suggestSetLines, ...orderSets()],
      printings: [...fixturePrintings(), ...orderPrintings()],
      digitalPrintings: digitalPrintings(),
    });
    const some = await rows<{ sid: string }>(
      sql`SELECT scryfall_id AS sid FROM card_printing ORDER BY scryfall_id LIMIT 60`,
    );
    // Hidden cards and printings are in the snapshot too.
    await markMissing(
      database,
      some.slice(50).map(({ sid }) => sid),
    );
    await loadStock(database, stockLines(some.map(({ sid }) => sid).slice(0, 40), SHOPS, PRICES));
    await loadTags();
    daemon = await startSearchDaemon(gate.requireBinary(), "lcb-proof-daemon-");
    built = new SnapshotFile(daemon.snapshot);
    meta = built.json("meta_json") as typeof meta;
    sids = built.uuids("p.sid");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    try {
      await daemon?.stop();
      if (database) {
        await resetTags(database);
        await resetScryfall(database);
      }
    } finally {
      await closeDaemonDatabase(database);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  // Three tags, the first the parent of the others, on some cards and pictures.
  async function loadTags() {
    const [root, left, right] = [1, 2, 3].map((n) => syntheticId(0xb000 + n));
    for (const [id, slug, children] of [
      [root, "root tag", [left, right]],
      [left, "left tag", []],
      [right, "right tag", []],
    ] as const) {
      const childIds = `{${children.join(",")}}`;
      await rows(sql`INSERT INTO tag (id, kind, slug, label, aliases, parent_ids, child_ids)
        VALUES (${id}, 'function', ${slug}, ${slug}, ARRAY['root tag', 'also'], '{}', ${childIds})`);
    }
    await rows(sql`INSERT INTO tagging (tag_id, oracle_id)
      SELECT DISTINCT ${left}::uuid, oracle_id FROM card_printing
      WHERE oracle_id IS NOT NULL ORDER BY 2 LIMIT 60`);
    await rows(sql`INSERT INTO tagging (tag_id, illustration_id)
      SELECT DISTINCT ${right}::uuid, art FROM card_printing, unnest(illustration_ids) AS art
      WHERE art IS NOT NULL ORDER BY 2 LIMIT 60`);
  }

  describe("columns", () => {
    const TEXTS = [
      "name",
      "set_code",
      "collector_number",
      "lang",
      "rarity",
      "type_line",
      "front_flavor",
      "layout",
      "folded_keywords",
      "folded_artist",
      "border",
      "flavor_folded",
      "name_matched",
      "flavor_whole_matched",
      "name_phrase",
      "flavor_front_phrase",
      "folded_name",
    ];
    const TEXT_LISTS = [
      "f_oracle",
      "f_full",
      "f_tilde",
      "f_tilde_full",
      "f_flavor",
      "watermarks",
      "f_cost",
      "f_perm_cost",
      "games",
      "exact_names",
    ];
    const NUMBER_LISTS = ["face_colors", "f_mv", "f_pow", "f_tou", "f_loy"];
    const NUMBERS: Record<string, string> = {
      released: "released_day",
      spoiled: "spoiled_day",
      year: "year",
      edhrec: "edhrec",
      penny: "penny",
      rarity_place: "rarity_place",
      artist_count: "artist_count",
      color_identity: "color_identity",
      produced_mana: "produced_mana",
      colour_place: "colour_place",
    };
    const DECIMALS = ["mv1", "power", "toughness"];
    const FLAGS = ["oracle_null", "promo", "is_default", "ub", "flavor_present"];
    const COSTS = ["price", "price_nonfoil", "price_foil", "price_etched"];
    // Compared in tests of their own.
    const RANKS = ["name_rank", "setnum_rank", "artist_rank"];
    const ELSEWHERE = ["sid", "card", "own_set", "collector_value", "art_key", ...RANKS];

    // Postgres's numbers, with its Infinity, as the snapshot holds them.
    const number = (value: string | number | null) => (value === null ? NaN : Number(value));

    it("holds each printing's own value in every column kept by printing", async () => {
      const covered = [
        ...[...TEXTS, ...TEXT_LISTS, ...NUMBER_LISTS, ...Object.keys(NUMBERS)],
        ...[...DECIMALS, ...FLAGS, ...COSTS, ...ELSEWHERE],
      ].map((name) => `p.${name}`);
      const kept = built.names.filter((name) => /^p\.(?!illus_)/.test(name));
      expect(covered.toSorted()).toEqual(kept.toSorted());
      for (const name of built.names.filter((name) => /^(p\.(?!illus_)|rank\.)/.test(name)))
        expect([name, built.section(name).count]).toEqual([name, sids.length]);

      const strings = built.texts("str.off", "str.bytes");
      const text = (id: number) => (id < 0 ? null : strings[id]);
      const lists = (off: string, items: string) => {
        const ends = built.numbers(off);
        const held = built.numbers(items);
        return (id: number) =>
          id < 0 ? null : Array.from(held.subarray(ends[id]!, ends[id + 1]!) as Int32Array);
      };
      const textList = lists("tup.off", "tup.items");
      const numberList = lists("ntup.off", "ntup.items");
      const views = new Map(
        kept
          .map((name) => name.slice(2))
          .filter((name) => name !== "sid" && !COSTS.includes(name))
          .map((name) => [name, built.numbers(`p.${name}`)]),
      );
      const at = (name: string, i: number) => views.get(name)![i]!;
      const costs = new Map(COSTS.map((name) => [name, built.wide(`p.${name}`)]));
      const cardKeys = built.uuids("card.key");
      const words = built.section("bits.shown").count;

      const place = new Map(sids.map((sid, i) => [sid, i]));
      const flavor = flavorNameOf(cardPrinting);
      const day = (date: SQL) => sql`(${date} - DATE '1970-01-01')`;
      const elements = (json: SQL) =>
        sql`CASE WHEN jsonb_typeof(${json}) = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(${json})) END`;
      const stored = await rows<Record<string, unknown>>(sql`SELECT
        ${cardPrinting.scryfallId} AS sid,
        ${cardPrinting.oracleId} IS NULL AS oracle_null, ${cardKey} AS card, (${isShown}) IS TRUE AS shown,
        ${cardPrinting.name} AS name, ${printingImagesJson}::text AS printing_images,
        ${cardPrinting.setCode} AS set_code, ${cardPrinting.setId} AS set_id,
        ${cardPrinting.collectorNumber} AS collector_number,
        ${day(sql`${cardPrinting.releasedAt}`)} AS released_day,
        ${day(sql`COALESCE(${cardPrinting.previewedAt}, ${cardPrinting.releasedAt})`)} AS spoiled_day,
        extract(year FROM ${cardPrinting.releasedAt})::int AS year,
        ${cardPrinting.lang} AS lang, ${cardPrinting.promo} AS promo, ${cardPrinting.rarity} AS rarity,
        ${cardPrinting.edhrecRank} AS edhrec, ${cardPrinting.pennyRank} AS penny,
        (${rarityPlace(sql`${cardPrinting.rarity}`)})::int AS rarity_place,
        (${defaultPrinting}) IS TRUE AS is_default, (${universesBeyond}) AS ub,
        ${printingMarketPrice(cardPrinting)}::text AS price,
        ${marketPrice(cardPrinting, sql`'nonfoil'`)}::text AS price_nonfoil,
        ${marketPrice(cardPrinting, sql`'foil'`)}::text AS price_foil,
        ${marketPrice(cardPrinting, sql`'etched'`)}::text AS price_etched,
        ${cardPrinting.faceManaValue}[1]::text AS mv1,
        ${frontStat(cardPrinting.facePower)}::text AS power,
        ${frontStat(cardPrinting.faceToughness)}::text AS toughness,
        (${colourPlace})::int AS colour_place, ${RESULT_KEYS.art} AS art_key,
        (${extraPrinting}) IS TRUE AS extra, ${cardPrinting.typeLine} AS type_line,
        ${cardPrinting.faceOracleText} AS f_oracle, ${cardPrinting.faceFullOracleText} AS f_full,
        ${cardPrinting.faceTildeOracleText} AS f_tilde, ${cardPrinting.faceTildeFullOracleText} AS f_tilde_full,
        ${cardPrinting.faceFlavorText} AS f_flavor,
        coalesce(${cardPrinting.data}->'card_faces'->0->>'flavor_text', ${cardPrinting.data}->>'flavor_text') AS front_flavor,
        ${cardPrinting.layout} AS layout, ${cardPrinting.foldedKeywords} AS folded_keywords,
        ${cardPrinting.foldedArtist} AS folded_artist, ${cardPrinting.artistCount}::int AS artist_count,
        ${cardPrinting.watermarks} AS watermarks, ${cardPrinting.borderColor} AS border,
        ${cardPrinting.faceColors}::text[] AS face_colors,
        ${cardPrinting.colorIdentity}::int AS color_identity, ${cardPrinting.producedMana}::int AS produced_mana,
        ${cardPrinting.faceManaValue}::text[] AS f_mv, ${cardPrinting.facePower}::text[] AS f_pow,
        ${cardPrinting.faceToughness}::text[] AS f_tou, ${cardPrinting.faceLoyalty}::text[] AS f_loy,
        ${elements(sql`${cardPrinting.faceManaCost}`)} AS f_cost,
        ${elements(sql`${cardPrinting.permanentManaCost}`)} AS f_perm_cost,
        ${elements(sql`${cardPrinting.games}`)} AS games,
        ${exactNamesOf(cardPrinting)} AS exact_names,
        (${flavor.present}) AS flavor_present, ${flavor.folded} AS flavor_folded,
        ${nameAsMatched(sql`${cardPrinting.name}`)} AS name_matched,
        ${nameAsMatched(flavor.whole)} AS flavor_whole_matched,
        ${phraseCaseFolded(sql`${cardPrinting.name}`)} AS name_phrase,
        ${phraseCaseFolded(flavor.front)} AS flavor_front_phrase,
        ${cardPrinting.foldedName} AS folded_name
      FROM ${cardPrinting}`);
      expect(stored.length).toBe(sids.length);
      const artKeys = new Map<number, unknown>();
      let alsoTypes = 0;
      const row = built.texts("row.off", "row.json");
      const images = built.texts("image.off", "image.json");
      for (const r of stored) {
        const i = place.get(r.sid as string)!;
        const got: Record<string, unknown> = {};
        const want: Record<string, unknown> = {};
        for (const name of TEXTS) [got[name], want[name]] = [text(at(name, i)), r[name]];
        for (const name of TEXT_LISTS)
          [got[name], want[name]] = [textList(at(name, i))?.map(text) ?? null, r[name]];
        for (const name of NUMBER_LISTS) {
          const values = r[name] as (string | null)[] | null;
          [got[name], want[name]] = [numberList(at(name, i)), values?.map(number) ?? null];
        }
        for (const [name, from] of Object.entries(NUMBERS))
          [got[name], want[name]] = [at(name, i), r[from] ?? -1];
        for (const name of DECIMALS)
          [got[name], want[name]] = [at(name, i), number(r[name] as string | null)];
        for (const name of FLAGS)
          [got[name], want[name]] = [at(name, i), r[name] === null ? 2 : Number(r[name])];
        for (const name of COSTS)
          [got[name], want[name]] = [costs.get(name)![i], cents(r[name] as string | null)];
        const digits = (r.collector_number as string).replace(/\D/g, "");
        [got.value, want.value] = [at("collector_value", i), Number(digits)];
        [got.card, want.card] = [cardKeys[at("card", i)], r.card];
        // A printing whose set isn't held goes by no set.
        const ownSet = meta.sets.id.includes(r.set_id as string) ? r.set_id : null;
        [got.set, want.set] = [meta.sets.id[at("own_set", i)] ?? null, ownSet];
        [got.shown, want.shown] = [built.bit("bits.shown", words, 0, i), r.shown];
        [got.extra, want.extra] = [built.bit("bits.extra", words, 0, i), r.extra];
        const alsoA = (r.f_tilde as (string | null)[] | null)?.some((face) =>
          face?.includes("~ is also a"),
        );
        alsoTypes += Number(alsoA ?? false);
        [got.alsoA, want.alsoA] = [built.bit("bits.also_a", words, 0, i), alsoA ?? false];
        [got.images, want.images] = [JSON.parse(images[i]!), r.printing_images || null];
        got.row = JSON.parse(`${row[i]}0]`) as unknown;
        const day = new Date((r.released_day as number) * 86_400_000).toISOString().slice(0, 10);
        want.row = [r.card, r.oracle_null ? 0 : 1, r.name, r.sid, r.set_code, r.collector_number];
        (want.row as unknown[]).push(day, 0);
        const art = at("art_key", i);
        [got.art, want.art] = [artKeys.has(art) ? artKeys.get(art) : r.art_key, r.art_key];
        artKeys.set(art, r.art_key);
        expect({ sid: r.sid, ...got }).toEqual({ sid: r.sid, ...want });
      }
      expect(alsoTypes).toBeGreaterThan(1);
      artKeys.delete(-1);
      expect(new Set(artKeys.values()).size).toBe(artKeys.size);
    });

    it("holds each card name's and name word's own texts", async () => {
      const strings = built.texts("str.off", "str.bytes");
      const pick = (name: string) => Array.from(built.numbers(name), (id) => strings[id]!);
      const names = await planned<Record<string, unknown>>("cardNames");
      expect(names.length).toBeGreaterThan(100);
      for (const name of ["name", "face", "folded", "spaced", "name_matched"])
        expect(pick(`name.${name}`)).toEqual(names.map((row) => row[name]));
      const places = built.numbers("name.rank");
      expect(Array.from(places)).toEqual(names.map((row) => row.named_rank));
      const at = (section: string, rank: string) => {
        const ranks = built.numbers(rank);
        return pick(section).map((text, k) => `${text} ${ranks[k]}`);
      };
      expect(at("sug.stripped.text", "sug.stripped.rank").toSorted()).toEqual(
        names
          .filter((row) => row.the_stripped !== null)
          .map((row) => `${row.the_stripped as string} ${row.named_rank as number}`)
          .toSorted(),
      );
      expect(at("sug.acronym.text", "sug.acronym.rank").toSorted()).toEqual(
        names
          .flatMap((row) =>
            [...new Set(row.acronyms as string[])].map((a) => `${a} ${row.named_rank as number}`),
          )
          .toSorted(),
      );
      const vocabulary = await planned<{ word: string }>("nameWords");
      expect(pick("sug.word")).toEqual(vocabulary.map(({ word }) => word));
    });

    it("holds each tag's names, children, cards and pictures", async () => {
      const strings = built.texts("str.off", "str.bytes");
      const ids = built.uuids("tag.id");
      const group = (name: string, keys?: number[]) => {
        const off = built.numbers(`${name}_off`);
        const items = built.numbers(`${name}_items`);
        return Array.from({ length: off.length - 1 }, (_, k) =>
          Array.from(items.slice(off[k], off[k + 1]), (item) => [keys ? keys[k]! : k, item]),
        ).flat() as [number, number][];
      };
      const nameKeys = Array.from(built.numbers("tag.name_keys"));
      const cards = built.uuids("card.key");
      const pictureOf = await picturesByNumber();
      const got = [
        ...group("tag.name", nameKeys).map(([name, t]) => `${ids[t]} ${strings[name]}`),
        ...group("tag.child").map(([t, child]) => `${ids[t]} child ${ids[child]}`),
        ...group("tag.card").map(([t, card]) => `${ids[t]} card ${cards[card]}`),
        ...group("tag.illus").map(([t, art]) => `${ids[t]} art ${pictureOf.get(art)}`),
      ];
      const want = await rows<{ line: string }>(sql`
        SELECT DISTINCT id || ' ' || kind || '|' || unnest(squashed_names) AS line FROM tag
        UNION ALL SELECT id || ' child ' || unnest(child_ids) FROM tag
        UNION ALL SELECT tag_id || ' card ' || oracle_id FROM tagging WHERE oracle_id IS NOT NULL
        UNION ALL SELECT tag_id || ' art ' || illustration_id FROM tagging
          WHERE illustration_id IS NOT NULL`);
      for (const kind of ["child", "card", "art"])
        expect(want.filter(({ line }) => line.includes(` ${kind} `)).length).toBeGreaterThan(1);
      expect(got.toSorted()).toEqual(want.map(({ line }) => line).toSorted());
    });

    // Which picture each number stands for, checked to be one to one on the way.
    async function picturesByNumber() {
      const stored = await planned<{ sid: string; illus: (string | null)[] }>("printings");
      const place = new Map(sids.map((sid, i) => [sid, i]));
      const off = built.numbers("p.illus_off");
      const items = built.numbers("p.illus_items");
      const pictureOf = new Map<number, string>();
      const printingsOf = new Map<number, number[]>();
      for (const { sid, illus } of stored) {
        const i = place.get(sid)!;
        const numbers = Array.from(items.slice(off[i], off[i + 1]));
        const pictures = illus.filter((id): id is string => id !== null);
        expect(numbers.length).toBe(pictures.length);
        numbers.forEach((number, k) => {
          expect(pictureOf.get(number) ?? pictures[k]).toBe(pictures[k]);
          pictureOf.set(number, pictures[k]!);
          printingsOf.set(number, [...(printingsOf.get(number) ?? []), i]);
        });
      }
      expect(new Set(pictureOf.values()).size).toBe(pictureOf.size);
      const printOff = built.numbers("illus.print_off");
      const printItems = built.numbers("illus.print_items");
      for (const [number, printings] of printingsOf) {
        const held = Array.from(printItems.slice(printOff[number], printOff[number + 1]));
        expect(held).toEqual(printings.toSorted((a, b) => a - b));
      }
      return pictureOf;
    }

    it("answers each fixed-value word for each printing as Postgres does", async () => {
      const { terms } = snapshotPlan();
      expect((built.json("meta_json") as Meta).closedKeys).toEqual(terms.map(({ key }) => key));
      const words = built.section("bits.shown").count;
      const nullIndex = built.numbers("closed.null_index");
      const place = new Map(sids.map((sid, i) => [sid, i]));
      for (let first = 0; first < terms.length; first += 60) {
        const some = terms.slice(first, first + 60);
        const columns = some.map((term, k) => `(${term.sql}) AS c${k}`).join(", ");
        const answers = await rows<Record<string, boolean | null>>(
          sql`SELECT scryfall_id AS sid, ${sql.raw(columns)} FROM ${cardPrinting}`,
        );
        const wrong: string[] = [];
        for (const row of answers) {
          const i = place.get(row.sid as unknown as string)!;
          some.forEach((term, k) => {
            const unknown = nullIndex[first + k]!;
            const got = built.bit("closed.true", words, first + k, i)
              ? true
              : unknown >= 0 && built.bit("closed.null", words, unknown, i)
                ? null
                : false;
            if (got !== row[`c${k}`]) wrong.push(`${term.key} ${String(row.sid)}`);
          });
        }
        expect(wrong).toEqual([]);
      }
    });
  });

  it("is the same whatever number of connections and batch size built it", () => {
    // Everything but the times and the generation, which every build mints anew.
    const held = (file: SnapshotFile) => {
      const {
        generation: _g,
        builtAtMs: _b,
        stockAtMs: _s,
        ...rest
      } = file.json("meta_json") as {
        generation: string;
        builtAtMs: number;
        stockAtMs: number;
      };
      const sums = file.names
        .filter((name) => name !== "meta_json")
        .map((name) => [name, file.section(name).crc32, file.section(name).len]);
      return { rest, sums, counts: file.directory.counts };
    };
    const want = held(built);
    const ways = [
      ["--jobs", "1"],
      ["--jobs", "7", "--batch", "31"],
    ];
    if (FULL)
      for (const batch of [1, 2, 3, 5, 24, 431, 432, 433, 1000])
        ways.push(["--jobs", "3", "--batch", `${batch}`]);
    for (const way of ways) {
      const out = join(folder, "way.bin");
      build(out, ...way);
      expect(held(new SnapshotFile(out))).toEqual(want);
    }
  });

  it("dates today as Postgres does", async () => {
    const [server] = await rows<{ zone: string }>(sql`SELECT current_setting('TimeZone') AS zone`);
    expect(meta.timeZone).toBe(server!.zone);
    let format: Intl.DateTimeFormat | undefined;
    const site = new SearchDaemon(daemon.socket);
    try {
      const keep = async ({ dateFormat }: { dateFormat: Intl.DateTimeFormat }) => {
        format = dateFormat;
      };
      await site.withTables(performance.now() + 10_000, keep, false, meta.generation);
    } finally {
      site.close();
    }
    // Both sides of each midnight of four years, so past every change of the clocks in them.
    const midnights = await rows<{ ms: number; before: string; after: string }>(sql`
      SELECT (extract(epoch FROM midnight) * 1000)::float8 AS ms,
        (midnight - interval '1 ms')::date::text AS before, midnight::date::text AS after
      FROM (SELECT day::date::timestamptz AS midnight
        FROM generate_series('2025-01-01'::timestamp, '2028-12-31', '1 day') AS day) AS days`);
    expect(midnights.length).toBe(1461);
    for (const { ms, before, after } of midnights)
      expect([format!.format(ms - 1), format!.format(ms)]).toEqual([before, after]);
  });

  describe("counts and ranks", () => {
    it("gives every printing a rank and every shown card its counts", async () => {
      const place = new Map(sids.map((sid, i) => [sid, i]));
      const ranks = await planned<Record<string, string | null>>("printingRanks");
      expect(ranks.map(({ sid }) => sid!).toSorted()).toEqual(sids.toSorted());
      for (const name of ["name_rank", "setnum_rank", "artist_rank"]) {
        const held = built.numbers(`p.${name}`);
        const want = ranks.map((row) => (row[name] === null ? -1 : Number(row[name])));
        expect(ranks.map(({ sid }) => held[place.get(sid!)!])).toEqual(want);
      }

      const shown = await rows<{ card: string; shown: boolean }>(
        sql`SELECT ${cardKey} AS card, bool_or(${isShown}) AS shown FROM ${cardPrinting} GROUP BY 1`,
      );
      const prints = await planned<{ card: string; counts: number[] }>("printCounts");
      const drawn = await planned<{ card: string; illustrations: number }>("illustrationCounts");
      const countsOf = new Map(prints.map(({ card, counts }) => [card, counts]));
      const drawnOf = new Map(drawn.map(({ card, illustrations }) => [card, illustrations]));
      const cards = built.uuids("card.key");
      expect(shown.map(({ card }) => card).toSorted()).toEqual(cards.toSorted());
      expect(shown.filter((card) => !card.shown).length).toBeGreaterThan(0);
      expect(prints.some(({ counts }) => new Set(counts).size === 4)).toBe(true);
      const names = ["prints", "paper_prints", "sets", "paper_sets"];
      const held = names.map((name) => built.numbers(`card.${name}`));
      const pictures = built.numbers("card.illustrations");
      for (const { card, shown: isShownCard } of shown) {
        if (isShownCard)
          expect([card, countsOf.has(card), drawnOf.has(card)]).toEqual([card, true, true]);
        const k = cards.indexOf(card);
        expect(held.map((column) => column[k])).toEqual(countsOf.get(card) ?? [0, 0, 0, 0]);
        expect(pictures[k]).toBe(drawnOf.get(card) ?? 0);
      }
    });

    it("orders each card's printings as each of the site's orders does", async () => {
      const place = new Map(sids.map((sid, i) => [sid, i]));
      const [{ today }] = (await rows<{ today: number }>(
        sql`SELECT current_date - DATE '1970-01-01' AS today`,
      )) as [{ today: number }];
      const released = built.numbers("p.released");
      const default_ = built.numbers("p.is_default");
      const ub = built.numbers("p.ub");
      const tail = built.numbers("rank.tail");
      // As query::results::Pick::rank packs it: an unreleased printing goes after the rest.
      const best = (i: number) => (released[i]! > today ? 2 ** 24 : 0) + tail[i]!;
      const ranks: Record<string, (i: number) => number> = {
        best,
        oldest: (i) => built.numbers("rank.oldest")[i]!,
        newest: (i) => built.numbers("rank.newest")[i]!,
        promo: (i) => built.numbers("rank.promo")[i]!,
        atypical: (i) => built.numbers("rank.atypical")[i]!,
        default: (i) => (1 - default_[i]!) * 2 ** 25 + best(i),
        universesbeyond: (i) => (1 - ub[i]!) * 2 ** 25 + best(i),
      };
      for (const [preference, rank] of Object.entries(ranks)) {
        const ordered = await rows<{ sid: string; card: string }>(sql`
          SELECT scryfall_id AS sid, card FROM (
            SELECT scryfall_id, ${cardKey} AS card, false AS in_stock, NULL::numeric AS market_price,
              ${representativeColumns} FROM ${cardPrinting}) AS matching
          ORDER BY card, ${representativeOrder(preference)}, scryfall_id`);
        const places = ordered.map(({ sid, card }) => ({ card, i: place.get(sid)! }));
        const want = places.map(({ card, i }) => `${card} ${sids[i]}`);
        const got = places
          .toSorted((a, b) =>
            a.card === b.card ? rank(a.i) - rank(b.i) : a.card < b.card ? -1 : 1,
          )
          .map(({ card, i }) => `${card} ${sids[i]}`);
        expect([preference, got]).toEqual([preference, want]);
      }
      // All of a card's printings are together, in the default order.
      const cards = built.numbers("p.card");
      const runs = Array.from(cards).filter((card, i) => i === 0 || cards[i - 1] !== card);
      expect(new Set(runs).size).toBe(runs.length);
      for (let i = 1; i < sids.length; i++)
        if (cards[i] === cards[i - 1]) expect(tail[i]).toBeGreaterThan(tail[i - 1]!);
      for (const name of ["tail", "oldest", "newest", "promo", "atypical"]) {
        const held = Array.from(built.numbers(`rank.${name}`)).toSorted((a, b) => a - b);
        expect(held).toEqual(sids.map((_, k) => k));
      }
    });
  });

  describe("stock", () => {
    // What the snapshot holds, listing by listing, once each number is read as what it means.
    function listingsOf(file: SnapshotFile): string[] {
      const { shops } = file.json("meta_json") as { shops: { id: number[]; slug: string[] } };
      const ids = file.numbers("shop.id");
      expect(Array.from(ids)).toEqual(shops.id);
      expect(file.texts("shop.slug.off", "shop.slug.bytes")).toEqual(shops.slug);
      const printings = file.uuids("p.sid");
      const [printing, shop, finish, lang, rank, start, priced] = [
        "stock.printing",
        "stock.shop",
        "stock.finish",
        "stock.lang",
        "stock.price_rank",
        "stock.line_start",
        "priced.lines",
      ].map((name) => file.numbers(name)) as [
        Uint32Array,
        Uint32Array,
        Uint8Array,
        Uint32Array,
        Uint32Array,
        Uint32Array,
        Uint32Array,
      ];
      const langs = file.texts("stock.langs.off", "stock.langs.bytes");
      const price = file.wide("stock.price_cents");
      const texts = file.raw("stock.text");
      const lines: string[] = [];
      for (let p = 0; p < printings.length; p++) {
        for (let l = start[p]!; l < start[p + 1]!; l++) {
          expect(printing[l]).toBe(p);
          const amount = price[l]!;
          expect(rank[l]! < priced.length).toBe(amount >= 0n);
          if (amount >= 0n) expect(priced[rank[l]!]).toBe(l);
          // The text a reply holds for the listing, unless its price is too long for it.
          const text = texts.subarray(rank[l]! * 16, rank[l]! * 16 + 16);
          const written =
            amount < 0n ? "null" : `"${amount / 100n}.${`${amount % 100n}`.padStart(2, "0")}"`;
          const whole = `,${shop[l]},${written}`;
          expect(text[15]! < 16 ? text.toString("utf8", 0, text[15]) : whole).toBe(whole);
          lines.push(
            [printings[p], shops.slug[shop[l]!], finish[l], langs[lang[l]!], amount].join(" "),
          );
        }
      }
      expect(lines.length).toBe(printing.length);
      for (let k = 1; k < priced.length; k++)
        expect(price[priced[k]!]! >= price[priced[k - 1]!]!).toBe(true);
      return lines.toSorted();
    }

    async function listingsInPostgres(): Promise<string[]> {
      const lines = await rows<Record<string, string | number | null>>(sql`
        SELECT scryfall_id AS sid, shop.slug, finish, lang, shop_price::text AS price
        FROM stock_line JOIN shop ON shop.id = shop_id WHERE in_stock`);
      const bit = { nonfoil: 1, foil: 2, etched: 4 };
      return lines
        .map((line) =>
          [
            line.sid,
            line.slug,
            bit[line.finish as keyof typeof bit],
            line.lang,
            cents(line.price as string | null),
          ].join(" "),
        )
        .toSorted();
    }

    it("holds each listing once with its printing, shop, finish, language and price", async () => {
      const want = await listingsInPostgres();
      for (const price of PRICES)
        expect(want.some((line) => line.endsWith(` ${cents(price)}`))).toBe(true);
      expect(listingsOf(built)).toEqual(want);
    });

    it("is replaced whole by a stock update, which leaves the file a reader has open", async () => {
      const path = join(folder, "updated.bin");
      copyFileSync(daemon.snapshot, path);
      const open = openSync(path, "r");
      try {
        const digest = () => {
          const { size } = fstatSync(open);
          const bytes = Buffer.alloc(size);
          readSync(open, bytes, 0, size, 0);
          return createHash("sha256").update(bytes).digest("hex");
        };
        const before = digest();
        const some = built.uuids("p.sid").toSorted().slice(10, 45);
        await loadStock(database, stockLines(some, SHOPS.slice(1), [null, DEAREST, "7.05"]));
        updateStock(path);
        const updated = new SnapshotFile(path);
        expect(statSync(path).ino).not.toBe(fstatSync(open).ino);
        expect(listingsOf(updated)).toEqual(await listingsInPostgres());
        // The card part is the same bytes, and a full build of this stock gives the same file.
        const cardPart = (file: SnapshotFile) =>
          crc32(file.bytes.subarray(65_536, file.directory.card_end));
        expect(cardPart(updated)).toBe(cardPart(built));
        build(path);
        const sums = (file: SnapshotFile) =>
          file.names.filter((n) => n !== "meta_json").map((n) => [n, file.section(n).crc32]);
        expect(sums(updated)).toEqual(sums(new SnapshotFile(path)));
        expect(digest()).toBe(before);
      } finally {
        closeSync(open);
      }
    });
  });

  describe("name keys", () => {
    it("are found by the leading bits the site looks them up by", async () => {
      // searchd/src/suggest/index.rs's slot, worked out from the site's own table of bits.
      const tables: [string, string, string, number[]][] = [
        ["nameWordKeys", "word_ids", "sug.word_key", [1, 2, 3, 4, 5]],
        ["nameKeys", "row_ids", "sug.name_key", [7, 8, 9]],
      ];
      const places = built.numbers("name.rank");
      for (const [query, column, section, kinds] of tables) {
        const off = built.numbers(`${section}.off`);
        const items = built.numbers(`${section}.items`);
        const base = new Map<number, number>();
        let buckets = 0;
        for (const kind of kinds) {
          base.set(kind, buckets);
          buckets += 2 ** (KEY_BITS[kind as keyof typeof KEY_BITS]! - 16);
        }
        expect(off.length).toBe(buckets + 1);
        const want = new Set<string>();
        const seen = new Set<number>();
        for (const row of await planned<Record<string, string | number[]>>(query)) {
          const key = BigInt(row.k as string);
          const kind = Number(key >> 56n);
          if (kind === KEY_KIND.trigram) continue;
          seen.add(kind);
          const kept = Number(
            (key & 0xff_ffff_ffff_ffffn) >> BigInt(56 - KEY_BITS[kind as keyof typeof KEY_BITS]!),
          );
          for (const id of row[column] as number[]) {
            const held = query === "nameKeys" ? places[id]! : id;
            want.add(`${base.get(kind)! + Math.floor(kept / 65_536)} ${kept % 65_536} ${held}`);
          }
        }
        expect([...seen].toSorted()).toEqual(kinds);
        const got: string[] = [];
        for (let bucket = 0; bucket < buckets; bucket++)
          for (let k = off[bucket]!; k < off[bucket + 1]!; k++)
            got.push(`${bucket} ${items[k]! >>> 16} ${items[k]! & 0xffff}`);
        expect(got.toSorted()).toEqual([...want].toSorted());
      }
    });
  });

  describe("requests", () => {
    // What the daemon answers to one frame of `body` on a connection of its own.
    function raw(body: Buffer, length = body.length): Promise<Reply> {
      return new Promise((resolve, reject) => {
        const socket = connect({ path: `\0${daemon.socket.slice(1)}` });
        let held = Buffer.alloc(0);
        socket.on("error", reject);
        socket.on("data", (chunk: Buffer) => {
          held = Buffer.concat([held, chunk]);
          if (held.length < 4 || held.length < 4 + held.readUInt32LE(0)) return;
          socket.destroy();
          resolve(JSON.parse(held.toString("utf8", 4)) as Reply);
        });
        const head = Buffer.alloc(4);
        head.writeUInt32LE(length, 0);
        // One write, as the daemon may close the connection once it has read a length.
        socket.write(Buffer.concat([head, body]));
      });
    }

    it("are read at every depth the site sends, and no deeper", async () => {
      const nested = (levels: number) => {
        let value: unknown[] | undefined;
        for (let k = 1; k < levels; k++) value = value ? [value] : [];
        return { op: "ping", ...(value && { value }) };
      };
      const daemonConnection = connection();
      try {
        for (let levels = 1; levels <= 200; levels++) {
          const body = nested(levels);
          const sent = daemonConnection.call(body, 5_000).then(
            (reply) => reply.ok,
            (error: Error) => error.message,
          );
          const read = await raw(Buffer.from(JSON.stringify({ id: 1, ...body })));
          expect([levels, read.ok, read.id]).toEqual(
            levels <= 127 ? [levels, true, 1] : [levels, false, null],
          );
          expect([levels, await sent]).toEqual([
            levels,
            read.ok ? true : "the search daemon can't read a request nested over 127 levels",
          ]);
        }
      } finally {
        daemonConnection.close();
      }
    });

    it("are read up to 16 MiB, the most the site takes back", async () => {
      const sized = (bytes: number) => {
        const start = '{"id":7,"op":"ping","pad":"';
        return Buffer.from(`${start}${"x".repeat(bytes - start.length - 2)}"}`);
      };
      for (const bytes of [MAX_FRAME - 1, MAX_FRAME])
        expect(await raw(sized(bytes))).toMatchObject({ id: 7, ok: true });
      // Refused by its length alone, before its body comes.
      const over = await raw(Buffer.from("{"), MAX_FRAME + 1);
      expect(over).toMatchObject({ id: null, ok: false });
      expect(over.error).toMatch(/over the limit/);
    });

    it("each get one reply with their own id, however they are mixed", async () => {
      const bodies = [
        { op: "ping" },
        { op: "stats" },
        { op: "meta" },
        { op: "nothing" },
        { op: "regex_check", patterns: ["(", "a"] },
        { op: "tags", keys: ["function|root tag"] },
        { op: "distances", lat: 36, lng: -96 },
        { op: "search" },
        { gen: "old", op: "tags", keys: [] },
        {},
      ];
      const known = await Promise.all(bodies.map((body) => raw(Buffer.from(JSON.stringify(body)))));
      const steady = ({
        us: _us,
        uptimeMs: _u,
        served: _s,
        queueLen: _q,
        id: _id,
        ...rest
      }: Reply) => rest;
      const connections = Array.from({ length: 6 }, connection);
      try {
        await Promise.all(
          Array.from({ length: 200 }, async (_, n) => {
            const which = (n * 7) % bodies.length;
            const reply = await connections[n % connections.length]!.call(bodies[which]!, 10_000);
            expect(steady(reply)).toEqual(steady(known[which]!));
          }),
        );
      } finally {
        for (const each of connections) each.close();
      }
    });
  });

  it("is asked only with whole characters, whatever a player types", async () => {
    const atoms = [
      "a",
      "o:",
      "/",
      '"',
      "\\",
      "(",
      ")",
      "-",
      " ",
      "'",
      ":",
      ".",
      "[",
      "*",
      "{",
      "~",
    ];
    // Letters that change length in another case, a mark alone, and characters of two units.
    atoms.push("É", "ß", "İ", "ſ", "\u0301", "−", "ﬁ", "😀", "𝒜", "👩‍🚀", "name:/", "or", "art:");
    const pairs = atoms.flatMap((first) => atoms.map((second) => first + second));
    const texts = FULL
      ? [...atoms, ...pairs, ...pairs.flatMap((pair) => atoms.map((atom) => pair + atom))]
      : pairs.filter((_, n) => n % 13 === 0);
    const whole = (value: unknown): boolean =>
      typeof value === "string"
        ? // Half of a two-unit character. One with both halves is no surrogate here.
          !/\p{Surrogate}/u.test(value)
        : typeof value !== "object" || value === null || Object.values(value).every(whole);
    const sent: unknown[] = [];
    const call = DaemonConnection.prototype.call;
    const spy = vi.spyOn(DaemonConnection.prototype, "call").mockImplementation(function (
      this: DaemonConnection,
      body,
      waitMs,
    ) {
      sent.push(body);
      return call.call(this, body, waitMs);
    });
    vi.stubEnv("LCB_SEARCH_SOCKET", daemon.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    try {
      await verified(database, built.directory.generation);
      for (const text of texts) {
        await search(database.db, { text });
        await suggest(database.db, text);
      }
    } finally {
      closeSearchDaemons();
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
    expect(sent.length).toBeGreaterThan(texts.length);
    expect(sent.filter((body) => !whole(body))).toEqual([]);
  });

  describe("a damaged or replaced file", () => {
    let requests: Record<string, unknown>[];

    // The requests the site itself makes for these searches and suggestions.
    beforeAll(async () => {
      requests = [];
      const call = DaemonConnection.prototype.call;
      const spy = vi.spyOn(DaemonConnection.prototype, "call").mockImplementation(function (
        this: DaemonConnection,
        body,
        waitMs,
      ) {
        if (["search", "suggest", "tags", "distances"].includes(body.op as string))
          requests.push(body);
        return call.call(this, body, waitMs);
      });
      vi.stubEnv("LCB_SEARCH_SOCKET", daemon.socket);
      vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
      try {
        await verified(database, built.directory.generation);
        for (const text of [
          "mv>=0",
          "counterspell",
          "t:creature o:draw order:usd prefer:newest",
          "id<=ur mv>=2 pow>1 unique:prints include:extras order:released",
          "f:modern -r:common is:promo unique:art prefer:usd-low",
          "o:/draw .* card/ usd<100 shopprice>1 lang:ja finish:foil",
          "function:root-tag or art:left-tag or a:rebecca ft:the",
          "name:/^c.*l$/ -t:land devotion:{u}{u} order:cmc direction:desc",
        ])
          for (const area of [undefined, testArea])
            expect((await search(database.db, { text, area, includeUnstocked: true })).ok).toBe(
              true,
            );
        for (const text of ["cou", "counterspel", "lightnig bolt", "jtms", "the ", "a"])
          await suggest(database.db, text);
      } finally {
        closeSearchDaemons();
        spy.mockRestore();
        vi.unstubAllEnvs();
      }
      expect(requests.length).toBeGreaterThan(20);
      requests = requests.map(({ gen: _gen, ...body }) => ({ ...body, timeLimitMs: 2_000 }));
    });

    it("never stops a reload or a search with a panic", async () => {
      // Repeats, so a failure can be run again.
      let state = 0x2545f491;
      const below = (n: number) => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return Math.floor((state / 2 ** 32) * n);
      };
      const daemonConnection = connection();
      const names = built.names.filter((name) => built.section(name).len > 0);
      const edges = [0, 1, 0x7f, 0x80, 0xff];
      const broken = /isn't JSON|closed the connection/;
      const refusals = new Map<string, number>();
      let opened = 0;
      const tries = FULL ? 20_000 : names.length;
      try {
        for (let n = 0; n < tries; n++) {
          // Every section takes its turn. Offsets, items and texts all lie in their sections.
          const name = names[n % names.length]!;
          const kind = n % 5;
          const bytes = built.damaged((copy) => {
            const section = copy.section(name);
            const held = copy.raw(name);
            const size = section.len / section.count;
            if (kind === 0) held[below(held.length)] = edges[below(edges.length)]!;
            else if (kind === 1) held[below(held.length)]! ^= 1 << below(8);
            else if (kind === 2) held.copy(held, below(held.length), below(held.length));
            else if (kind === 3) {
              section.count -= 1;
              section.len -= size;
            } else {
              const [a, b] = [below(section.count) * size, below(section.count) * size];
              const kept = Buffer.from(held.subarray(a, a + size));
              held.copy(held, a, b, b + size);
              kept.copy(held, b);
            }
            return [name];
          });
          // A file of its own, as every writer makes: the daemon still maps the last one.
          const path = join(folder, `damaged-${n}.bin`);
          writeFileSync(path, bytes);
          const what = `try ${n}: ${name}, damage ${kind}`;
          const reply = await daemonConnection.call({ op: "reload", path }, 10_000).catch(() => {
            throw new Error(`no reply to a reload, ${what}`);
          });
          rmSync(path);
          if (!reply.ok) {
            expect(reply.error, what).toMatch(/^reload failed: /);
            refusals.set(name, (refusals.get(name) ?? 0) + 1);
            continue;
          }
          opened++;
          const asked = requests.filter((_, k) => FULL || k % 4 === n % 4);
          await Promise.all(
            asked.map(async (body) => {
              const answer = await daemonConnection.call(body, 10_000).catch((error: Error) => {
                // These hold JSON as text, which goes out as it is.
                const isText = /^(row|image)\.(off|json)$|^stock\.text$/.test(name);
                if (isText && broken.test(error.message)) return undefined;
                throw new Error(`${what}, ${JSON.stringify(body)}`, { cause: error });
              });
              if (answer?.error === "internal error")
                throw new Error(`a panic, ${what}, ${JSON.stringify(body)}`);
            }),
          );
        }
        // Both ways out were taken often enough to mean something.
        expect(opened).toBeGreaterThan(tries / 10);
        expect([...refusals.values()].reduce((a, b) => a + b, 0)).toBeGreaterThan(tries / 10);
      } finally {
        await daemonConnection.call({ op: "reload", path: daemon.snapshot }, 10_000);
        daemonConnection.close();
      }
    });

    it("gives each search one snapshot's answer while snapshots are swapped under it", async () => {
      const [first, second] = [daemon.snapshot, join(folder, "second.bin")];
      await loadStock(database, [
        { shop: SHOPS[1]!, scryfallId: [...sids].toSorted()[0]!, shopPrice: "3.21" },
      ]);
      build(second);
      const searching = Array.from({ length: 4 }, connection);
      const swapping = connection();
      const bodies = requests.slice(0, 12);
      const swapsWanted = FULL ? 2_000 : 10;
      const answersOn = async (path: string) => {
        const { generation } = await swapping.call({ op: "reload", path }, 10_000);
        const replies = await Promise.all(bodies.map((body) => searching[0]!.call(body, 10_000)));
        return [generation, replies.map(({ id: _id, us: _us, ...rest }) => rest)] as const;
      };
      try {
        const known = new Map([await answersOn(first), await answersOn(second)]);
        const generations = [...known.keys()];
        let swaps = 0;
        let stale = 0;
        const searches = searching.map(async (each) => {
          while (swaps < swapsWanted) {
            const asked = generations[swaps % 2]!;
            await Promise.all(
              bodies.map(async (body, k) => {
                const {
                  id: _id,
                  us: _us,
                  ...reply
                } = await each.call({ ...body, gen: asked }, 10_000);
                if (reply.error === "stale generation") stale++;
                else expect(reply).toEqual(known.get(asked)![k]);
              }),
            );
          }
        });
        while (swaps < swapsWanted) {
          const path = swaps % 2 ? second : first;
          expect((await swapping.call({ op: "reload", path }, 10_000)).ok).toBe(true);
          swaps++;
        }
        await Promise.all(searches);
        expect(stale).toBeGreaterThan(0);
      } finally {
        await swapping.call({ op: "reload", path: daemon.snapshot }, 10_000);
        for (const each of [...searching, swapping]) each.close();
      }
    });
  });

  it("orders shops at one distance as the daemon does if the database sorts by bytes", async () => {
    // Every slug of up to three of these characters, or five.
    const letters = ["a", "b", "z", "0", "9", "-"];
    let longest = [""];
    const slugs: string[] = [];
    for (let length = 1; length <= (FULL ? 5 : 3); length++) {
      longest = longest.flatMap((slug) => letters.map((letter) => slug + letter));
      slugs.push(...longest);
    }
    const [listed] = await rows<{ slugs: string[] }>(sql`
      SELECT array_agg(slug ORDER BY ${countedShopOrder}) AS slugs
      FROM (SELECT unnest(${`{${slugs.join(",")}}`}::text[]) COLLATE "C" AS slug,
        1 AS distance_miles) AS listed`);
    // The daemon's order. Slugs are ASCII, so JavaScript's code units are their bytes.
    expect(listed!.slugs).toEqual(slugs.toSorted());
  });

  it("reads a day number as the same date", async () => {
    // One 400-year turn of the calendar, or every day of the years 1 to 9999. The checksums
    // are those of the daemon's dates in searchd/src/json_out/exhaustive.rs.
    const [from, to, checksum] = FULL
      ? [-719_162, 2_932_896, 2_312_649_048]
      : [10_957, 157_053, 1_431_580_304];
    let sum = 0;
    for (let first = from; first <= to; first += 250_000) {
      const last = Math.min(to, first + 249_999);
      const [held] = await rows<{ dates: string }>(sql`
        SELECT string_agg((DATE '1970-01-01' + day)::text, '' ORDER BY day) AS dates
        FROM generate_series(${first}::int, ${last}::int) AS day`);
      const { dates } = held!;
      sum = crc32(dates, sum);
      for (let day = first; day <= last; day++) {
        const date = dates.slice(10 * (day - first), 10 * (day - first + 1));
        if (dayOfIso(date) !== day) throw new Error(`${date} is day ${day}`);
      }
    }
    expect(sum).toBe(checksum);
  });

  it("refuses the character that ends a text in the snapshot", async () => {
    // Drizzle wraps the refusal, so read Postgres's own code from its cause.
    const code = (query: SQL) =>
      rows(query).then(
        () => "accepted",
        (error: { cause?: { code?: string } }) => error.cause?.code,
      );
    expect(await code(sql`SELECT chr(0)`)).toBe("54000");
    expect(await code(sql`SELECT ${"a\0b"}::text`)).toBe("22021");
    expect(await code(sql`SELECT ${'{"name":"a\\u0000b"}'}::text::jsonb`)).toBe("22P05");
    expect(await code(sql`SELECT ${'{"name":"a\\u0001b"}'}::text::jsonb`)).toBe("accepted");
  });

  // Last, because it changes a printing and its listings.
  it("holds one moment of a database that changes while it's read", async () => {
    const rarities = ["common", "uncommon", "rare", "special", "mythic", "bonus"];
    const terms = snapshotPlan().terms.map(({ key }, k) => ({ key: key.split("|"), k }));
    const ofRarity = terms.filter(({ key }) => key[0] === "r" && key[1] === ":");
    expect(ofRarity.map(({ key }) => key[2])).toEqual(rarities);
    const place = built.numbers("stock.printing")[0]!;
    // Write n gives one printing a rarity and its listings a price of n cents, so the price
    // names the one rarity that every connection must have read.
    const written: number[] = [];
    const write = async (n: number) => {
      await rows(sql`WITH printings AS (
          UPDATE card_printing SET data = data || jsonb_build_object('rarity', ${rarities[n % 6]}::text)
          WHERE scryfall_id = ${sids[place]}
        ) UPDATE stock_line SET shop_price = ${n}::int / 100.0 WHERE scryfall_id = ${sids[place]}`);
      written[n] = Date.now();
    };
    let writing = true;
    await write(1);
    const writes = (async () => {
      for (let n = 2; writing || n < 3; n++) await write(n);
    })();
    const moments: { builtAtMs: number; stockAtMs: number; n: number }[] = [];
    try {
      for (let k = 0; k < (FULL ? 200 : 3); k++) {
        const out = join(folder, "moving.bin");
        const args = [...buildArgs(out), "--jobs", "7", "--batch", "6"];
        await promisify(execFile)(gate.requireBinary(), args);
        const file = new SnapshotFile(out);
        const [from, to] = file.numbers("stock.line_start").subarray(place, place + 2);
        const [n, ...others] = new Set(file.wide("stock.price_cents").subarray(from, to));
        expect(others).toEqual([]);
        // The first connection reads the column, and the others the stock and the words.
        const column = file.texts("str.off", "str.bytes")[file.numbers("p.rarity")[place]!];
        const words = Math.ceil(sids.length / 64);
        const held = ofRarity.filter(({ k: term }) => file.bit("closed.true", words, term, place));
        const rarity = rarities[Number(n) % 6];
        expect([column, held.map(({ key }) => key[2])]).toEqual([rarity, [rarity]]);
        moments.push({ n: Number(n), ...(file.json("meta_json") as typeof meta) });
      }
    } finally {
      writing = false;
      await writes;
    }
    expect(written.length).toBeGreaterThan(moments.length);
    for (const { n, builtAtMs, stockAtMs } of moments) {
      expect(stockAtMs).toBe(builtAtMs);
      // The next write came after the read, so the time isn't later than what it dates.
      expect(builtAtMs).toBeLessThanOrEqual(written[n + 1] ?? Infinity);
    }
  });
});

describe.skipIf(gate.skip)("the snapshot builder's database", () => {
  let postgres: StandInPostgres;

  beforeAll(async () => {
    postgres = new StandInPostgres(gate.requireBinary());
    await postgres.start();
  });

  afterAll(() => postgres.stop());

  // Each entry is one way to write a part, or to leave it out for the settings beside the
  // address to fill in, and says whether the builder takes it.
  it("is the site's and its imports', or it refuses an address that leaves a part to chance", async () => {
    const { port, folder: dir } = postgres;
    const own = userInfo().username;
    const local = `host=${dir}&port=${port}`;
    const elsewhere = { PGHOST: "/nowhere", PGPORT: "1" };
    const here = { PGPORT: `${port}` };
    const servers: Way[] = [
      { at: `127.0.0.1:${port}`, settings: elsewhere, takes: "tcp" },
      { at: `localhost:${port}`, settings: elsewhere, takes: "tcp" },
      { at: `${encodeURIComponent(dir)}:${port}`, settings: elsewhere, takes: "socket" },
      { query: local, settings: elsewhere, takes: "socket" },
      { at: "localhost", query: local, settings: elsewhere, takes: "socket" },
      // As lcb-verify.sh does.
      { settings: { ...here, PGHOST: dir }, takes: "socket" },
      { settings: { ...here, PGHOST: "127.0.0.1" }, takes: "tcp" },
      { query: `port=${port}`, settings: { PGHOST: dir, PGPORT: "1" }, takes: "socket" },
      { settings: here },
      { settings: { ...here, PGHOST: "" } },
      { settings: { ...here, PGHOST: `${dir}:${port}` } },
      { settings: { ...here, PGHOST: `127.0.0.1:1,127.0.0.1:${port}` } },
      { at: `:${port}`, settings: { ...here, PGHOST: dir } },
      // The site takes PGPORT here, and the imports the port after localhost.
      { at: "localhost:1", query: `host=${dir}`, settings: here },
      { at: `localhost:${port}`, query: `host=${dir}`, settings: here, takes: "socket" },
      { at: `${encodeURIComponent(dir)}:${port}`, query: "port=1", settings: {} },
    ];
    const someone = { PGUSERNAME: "someone", PGUSER: "someone", USER: "someone" };
    const users: Way[] = [
      { at: "ann@", settings: someone, takes: "ann" },
      { at: "a%6en:secret@", settings: someone, takes: "ann" },
      { query: "user=ann", settings: someone, takes: "ann" },
      { at: "ben@", query: "user=ann", settings: someone, takes: "ann" },
      { settings: { USER: own }, takes: own },
      { at: ":secret@", settings: { USER: own }, takes: own },
      { settings: { USER: own, PGUSER: "", PGUSERNAME: "" }, takes: own },
      { settings: { PGUSER: own }, takes: own },
      { settings: { USER: own, PGUSERNAME: own }, takes: own },
      { settings: {} },
      { settings: { USER: "someone" } },
      { settings: { USER: own, PGUSER: "someone" } },
      { settings: { USER: own, PGUSERNAME: "someone" } },
      { at: ":secret@", settings: { PGUSER: own, PGUSERNAME: "someone" } },
      // The imports take ann for the server.
      { at: "ann:12#secret@", settings: someone },
      { at: "ann:12%23secret@", settings: someone, takes: "ann" },
    ];
    const other = { PGDATABASE: "other" };
    const databases: Way[] = [
      { at: "/cards", settings: other, takes: "cards" },
      { at: "/ca%72ds", settings: other, takes: "cards" },
      { at: "/cards", query: "database=cards", settings: other, takes: "cards" },
      { at: "/other", query: "database=cards", settings: {} },
      { query: "database=cards", settings: {} },
      { settings: { PGDATABASE: "cards" } },
      { at: "/", settings: {} },
      { settings: {} },
    ];
    const ways = servers.flatMap((server) =>
      users.flatMap((user) => databases.map((database) => ({ server, user, database }))),
    );
    // Without LCB_PROOFS=full, at least two parts are written the first way.
    const firsts = [servers[0], users[0], databases[0]];
    const some = ways.filter(
      (way) => Object.values(way).filter((w) => firsts.includes(w)).length > 1,
    );
    for (const { server, user, database } of FULL ? ways : some) {
      const query = [server, user, database].flatMap((part) => part.query ?? []).join("&");
      const url = `postgresql://${user.at ?? ""}${server.at ?? ""}${database.at ?? ""}?${query}`;
      const settings = { ...server.settings, ...user.settings, ...database.settings };
      const { said, ...asked } = await postgres.targets(url, settings);
      if (server.takes && user.takes && database.takes) {
        const target = { server: server.takes, user: user.takes, database: database.takes };
        const all = { builder: target, site: target, imports: target };
        expect({ url, settings, ...asked }).toEqual({ url, settings, ...all });
        continue;
      }
      expect({ url, settings, asked: asked.builder }).toEqual({ url, settings, asked: undefined });
      const missing = [
        !server.takes && (server.at && server.query ? "names two ports" : "names no server"),
        !user.takes && "names no user",
        user.at?.includes("#") && "has a # before the database",
        !database.takes && "names no database",
        !database.takes && database.query && "has a database setting",
      ];
      expect(
        missing.some((part) => part && said.includes(part)),
        said,
      ).toBe(true);
      expect(said).toContain("postgresql://user@host:5432/database");
      expect(said).not.toContain("secret");
    }
  });

  it.each<[string, (port: number) => string, Target | undefined]>([
    [
      "the URL ends in a space, which the imports read as part of the name",
      (port) => `postgresql://ann@127.0.0.1:${port}/cards `,
      { server: "tcp", user: "ann", database: "cards" },
    ],
    [
      "the host setting is a list of no hosts, which neither can read",
      (port) => `postgresql://ann@127.0.0.1:${port}/cards?host=,`,
      undefined,
    ],
    [
      "the port isn't one, which neither can read",
      (port) => `postgresql://ann@127.0.0.1:${port}/cards?port=${port},${port}`,
      undefined,
    ],
  ])("is the site's when %s", async (_, given, target) => {
    const { builder, site } = await postgres.targets(given(postgres.port));
    expect({ builder, site }).toEqual({ builder: target, site: target });
  });
});
