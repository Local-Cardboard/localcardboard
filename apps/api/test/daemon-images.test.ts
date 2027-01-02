import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeSearchDaemons } from "@/db/search/daemon-client";
import { hydrateImages, type CompactImages } from "@/db/search/daemon-search";
import { search } from "@/db/search/engine";
import { readShownPrinting, shownPrintingJson } from "@/db/shown-printings";
import type { TestDatabase } from "./db";
import { openTestDatabase, resetScryfall, resetShops } from "./db";
import { loadShops } from "@/db/shops";
import {
  closeDaemonDatabase,
  daemonTestGate,
  fromPostgres,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "./search-daemon-fixture";
import { importSnapshot, suggestCardLines, suggestSetLines, testShops } from "./search-fixtures";
import { editedLine } from "./search-fixtures";

const SID = "0fe54b2c-8b99-4837-a85c-5817b503c6b7";

const scryfallUrls = (side: "front" | "back", sid: string, ts: number | string) => ({
  thumb: `https://cards.scryfall.io/thumb/${side}/${sid[0]}/${sid[1]}/${sid}.webp?${ts}`,
  grid: `https://cards.scryfall.io/grid/${side}/${sid[0]}/${sid[1]}/${sid}.webp?${ts}`,
  display: `https://cards.scryfall.io/display/${side}/${sid[0]}/${sid[1]}/${sid}.webp?${ts}`,
});

describe("hydrateImages", () => {
  it("expands null to an empty list", () => {
    expect(hydrateImages(null, "Forest", SID)).toEqual([]);
  });

  it("expands a non-negative integer into a single-face template image", () => {
    expect(hydrateImages(1783902767, "Forest", SID)).toEqual([
      { face: 0, name: "Forest", urls: scryfallUrls("front", SID, 1783902767) },
    ]);
    // Timestamp 0 and split/adventure cards sharing one image keep the whole printing name.
    expect(hydrateImages(0, "Fire // Ice", SID)).toEqual([
      { face: 0, name: "Fire // Ice", urls: scryfallUrls("front", SID, 0) },
    ]);
  });

  it("expands a negative integer into a two-face DFC with split face names", () => {
    expect(hydrateImages(-1783909679, "Delver of Secrets // Insectile Aberration", SID)).toEqual([
      { face: 0, name: "Delver of Secrets", urls: scryfallUrls("front", SID, 1783909678) },
      { face: 1, name: "Insectile Aberration", urls: scryfallUrls("back", SID, 1783909678) },
    ]);
    // -1 encodes ts = 0.
    expect(hydrateImages(-1, "Front // Back", SID)).toEqual([
      { face: 0, name: "Front", urls: scryfallUrls("front", SID, 0) },
      { face: 1, name: "Back", urls: scryfallUrls("back", SID, 0) },
    ]);
  });

  it("expands compact template face tuples including omitted and custom face names", () => {
    expect(
      hydrateImages(
        [
          [0, 0, 1783909678, "Roaring Furnace // Steaming Sauna"],
          [1, 1, 1783909999, "Roaring Furnace // Steaming Sauna"],
        ],
        "Roaring Furnace // Steaming Sauna // Roaring Furnace // Steaming Sauna",
        SID,
      ),
    ).toEqual([
      {
        face: 0,
        name: "Roaring Furnace // Steaming Sauna",
        urls: scryfallUrls("front", SID, 1783909678),
      },
      {
        face: 1,
        name: "Roaring Furnace // Steaming Sauna",
        urls: scryfallUrls("back", SID, 1783909999),
      },
    ]);

    expect(hydrateImages([[0, 1, 42]], "BackOnly", SID)).toEqual([
      { face: 0, name: "BackOnly", urls: scryfallUrls("back", SID, 42) },
    ]);
  });

  it("preserves valid non-template Scryfall fallback URLs and filters unshown ones", () => {
    const validNonTemplate = {
      face: 0,
      name: "Custom",
      urls: {
        thumb: "https://cards.scryfall.io/thumb/custom.webp",
        grid: "https://cards.scryfall.io/grid/custom.webp",
        display: "https://cards.scryfall.io/display/custom.webp",
      },
    };
    const nonScryfall = {
      face: 1,
      name: "Blocked",
      urls: {
        thumb: "https://example.com/thumb.webp",
        grid: "https://example.com/grid.webp",
        display: "https://example.com/display.webp",
      },
    };
    const missingThumb = {
      face: 2,
      name: "MissingThumb",
      urls: {
        thumb: null,
        grid: "https://cards.scryfall.io/grid/x.webp",
        display: "https://cards.scryfall.io/display/x.webp",
      },
    };
    const numericUrl = {
      face: 3,
      name: "NumericUrl",
      urls: {
        thumb: 123,
        grid: "https://cards.scryfall.io/grid/y.webp",
        display: "https://cards.scryfall.io/display/y.webp",
      },
    };
    expect(
      hydrateImages(
        [validNonTemplate, nonScryfall, missingThumb, numericUrl, [4, 1, 99, "Tail"]],
        "Mixed",
        SID,
      ),
    ).toEqual([validNonTemplate, { face: 4, name: "Tail", urls: scryfallUrls("back", SID, 99) }]);
  });

  it("parses legacy JSON-encoded image strings for MESSAGES 3 and LCBNAT07 snapshots", () => {
    const valid = { face: 0, name: "Forest", urls: scryfallUrls("front", SID, 1783902767) };
    const blocked = {
      face: 1,
      name: "Blocked",
      urls: {
        thumb: "https://example.com/thumb.webp",
        grid: "https://example.com/grid.webp",
        display: "https://example.com/display.webp",
      },
    };
    const encoded = JSON.stringify([valid, blocked]);
    expect(hydrateImages(encoded, "Forest", SID, true)).toEqual([valid]);
    expect(hydrateImages(encoded, "Forest", SID, false)).toEqual([valid]);
    expect(hydrateImages(null, "Forest", SID, true)).toEqual([]);
  });

  it("rejects malformed image descriptors and compact descriptors under MESSAGES 3", () => {
    for (const bad of ["not-valid", "{}", 1.5, Number.NaN, true, {}, [[0, 2, 123]], [[0, 0, -5]]]) {
      expect(() => hydrateImages(bad as unknown as CompactImages, "Forest", SID)).toThrow(
        /malformed printing images/,
      );
    }
    expect(() => hydrateImages(1783902767, "Forest", SID, true)).toThrow(
      /malformed printing images/,
    );
    expect(() => hydrateImages([[0, 0, 1783902767]], "Forest", SID, true)).toThrow(
      /malformed printing images/,
    );
  });
});

const gate = daemonTestGate("test/daemon-images.test.ts");

describe.skipIf(gate.skip)("daemon compact image round-trip parity with Postgres", () => {
  let database: TestDatabase;
  let daemon: RunningDaemon;
  let testCards: { label: string; id: string }[];

  beforeAll(async () => {
    const base = suggestCardLines.find((entry) => entry.includes('"name":"Lightning Bolt"'))!;
    const makeId = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
    const makeUris = (side: "front" | "back", id: string, ts: string) => ({
      thumb: `https://cards.scryfall.io/thumb/${side}/${id[0]}/${id[1]}/${id}.webp?${ts}`,
      grid: `https://cards.scryfall.io/grid/${side}/${id[0]}/${id[1]}/${id}.webp?${ts}`,
      display: `https://cards.scryfall.io/display/${side}/${id[0]}/${id[1]}/${id}.webp?${ts}`,
    });

    const singleId = makeId(0x9001);
    const dfcSameId = makeId(0x9002);
    const dfcDiffTsId = makeId(0x9003);
    const splitId = makeId(0x9004);
    const missingId = makeId(0x9005);
    const nonTemplateId = makeId(0x9006);
    const nonScryfallId = makeId(0x9007);
    const missingThumbId = makeId(0x9008);

    const lines = [
      editedLine(base, 0x9001, {
        id: singleId,
        oracle_id: singleId,
        name: "ImgTest Single",
        image_uris: makeUris("front", singleId, "1783902767"),
        card_faces: undefined,
      }),
      editedLine(base, 0x9002, {
        id: dfcSameId,
        oracle_id: dfcSameId,
        name: "ImgTest Front // ImgTest Back",
        layout: "transform",
        image_uris: undefined,
        oracle_text: undefined,
        card_faces: [
          {
            name: "ImgTest Front",
            mana_cost: "{R}",
            type_line: "Creature — Human",
            oracle_text: "Front text.",
            image_uris: makeUris("front", dfcSameId, "1783909678"),
          },
          {
            name: "ImgTest Back",
            mana_cost: "",
            type_line: "Creature — Insect",
            oracle_text: "Back text.",
            image_uris: makeUris("back", dfcSameId, "1783909678"),
          },
        ],
      }),
      editedLine(base, 0x9003, {
        id: dfcDiffTsId,
        oracle_id: dfcDiffTsId,
        name: "ImgTest DiffA // ImgTest DiffB",
        layout: "transform",
        image_uris: undefined,
        oracle_text: undefined,
        card_faces: [
          {
            name: "ImgTest DiffA",
            mana_cost: "{R}",
            type_line: "Creature — Human",
            oracle_text: "DiffA text.",
            image_uris: makeUris("front", dfcDiffTsId, "1783909678"),
          },
          {
            name: "ImgTest DiffB",
            mana_cost: "",
            type_line: "Creature — Insect",
            oracle_text: "DiffB text.",
            image_uris: makeUris("back", dfcDiffTsId, "1783909999"),
          },
        ],
      }),
      editedLine(base, 0x9004, {
        id: splitId,
        oracle_id: splitId,
        name: "ImgTest Fire // ImgTest Ice",
        layout: "split",
        image_uris: makeUris("front", splitId, "1783901111"),
        oracle_text: undefined,
        card_faces: [
          {
            name: "ImgTest Fire",
            mana_cost: "{1}{R}",
            type_line: "Instant",
            oracle_text: "Fire text.",
          },
          {
            name: "ImgTest Ice",
            mana_cost: "{1}{U}",
            type_line: "Instant",
            oracle_text: "Ice text.",
          },
        ],
      }),
      editedLine(base, 0x9005, {
        id: missingId,
        oracle_id: missingId,
        name: "ImgTest Missing",
        image_uris: undefined,
        card_faces: undefined,
      }),
      editedLine(base, 0x9006, {
        id: nonTemplateId,
        oracle_id: nonTemplateId,
        name: "ImgTest NonTemplate",
        image_uris: {
          thumb: "https://cards.scryfall.io/thumb/custom/a.webp",
          grid: "https://cards.scryfall.io/grid/custom/a.webp",
          display: "https://cards.scryfall.io/display/custom/a.webp",
        },
        card_faces: undefined,
      }),
      editedLine(base, 0x9007, {
        id: nonScryfallId,
        oracle_id: nonScryfallId,
        name: "ImgTest NonScryfall",
        image_uris: {
          thumb: "https://other.example/thumb.webp",
          grid: "https://other.example/grid.webp",
          display: "https://other.example/display.webp",
        },
        card_faces: undefined,
      }),
      editedLine(base, 0x9008, {
        id: missingThumbId,
        oracle_id: missingThumbId,
        name: "ImgTest MissingThumb",
        image_uris: makeUris("front", missingThumbId, "1783902767"),
        card_faces: undefined,
      }),
    ];

    testCards = [
      { label: "single-face template", id: singleId },
      { label: "DFC shared timestamp", id: dfcSameId },
      { label: "DFC different timestamps", id: dfcDiffTsId },
      { label: "split shared image", id: splitId },
      { label: "missing image", id: missingId },
      { label: "non-template Scryfall URL", id: nonTemplateId },
      { label: "non-Scryfall URL filtered out", id: nonScryfallId },
      { label: "missing thumb filtered out", id: missingThumbId },
    ];

    database = await openTestDatabase();
    await resetShops(database);
    await loadShops(database.db, testShops);
    await resetScryfall(database);
    await importSnapshot(database, {
      sets: suggestSetLines,
      printings: lines,
    });
    // Strip thumb after import so we exercise fallback handling of partial image_uris.
    await database.db.execute(
      sql`UPDATE card_printing SET data = data #- '{image_uris,thumb}' WHERE scryfall_id = ${missingThumbId}::uuid`,
    );
    daemon = await startSearchDaemon(gate.requireBinary(), "lcb-compact-img-");
    await verified(database, daemon.checkedGeneration());
  }, 60_000);

  afterAll(async () => {
    closeSearchDaemons();
    vi.unstubAllEnvs();
    try {
      await daemon?.stop();
      if (database) await resetScryfall(database);
    } finally {
      await closeDaemonDatabase(database);
    }
  });

  it("produces byte-identical images JSON to Postgres search and shownPrintingJson across all shapes", async () => {
    vi.stubEnv("LCB_SEARCH_SOCKET", daemon.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
    const req = { text: "ImgTest", includeUnstocked: true, pageSize: 20 };
    const daemonRes = await search(database.db, req);
    const pgRes = await fromPostgres(() => search(database.db, req));

    expect(daemonRes.ok).toBe(true);
    expect(pgRes.ok).toBe(true);
    if (!daemonRes.ok || !pgRes.ok) return;

    expect(JSON.stringify(daemonRes.cards)).toBe(JSON.stringify(pgRes.cards));
    expect(daemonRes.cards).toHaveLength(testCards.length);

    const byId = new Map(daemonRes.cards.map((card) => [card.printing.scryfallId, card]));
    for (const { label, id } of testCards) {
      const card = byId.get(id);
      expect(card, label).toBeDefined();
      const [row] = await database.rows<{ json: string }>(
        sql`SELECT ${shownPrintingJson(sql`${id}::uuid`)} AS json`,
      );
      const shown = readShownPrinting(row!.json);
      expect(JSON.stringify(card!.printing.images), label).toBe(
        JSON.stringify(shown.printing.images),
      );
    }

    // Spot-check that filtered/missing shapes indeed yield empty images and valid shapes yield non-empty.
    expect(byId.get(testCards[0]!.id)!.printing.images).toHaveLength(1);
    expect(byId.get(testCards[1]!.id)!.printing.images).toHaveLength(2);
    expect(byId.get(testCards[2]!.id)!.printing.images).toHaveLength(2);
    expect(byId.get(testCards[3]!.id)!.printing.images).toHaveLength(1);
    expect(byId.get(testCards[4]!.id)!.printing.images).toEqual([]);
    expect(byId.get(testCards[5]!.id)!.printing.images).toHaveLength(1);
    expect(byId.get(testCards[6]!.id)!.printing.images).toEqual([]);
    expect(byId.get(testCards[7]!.id)!.printing.images).toEqual([]);
  });
});
