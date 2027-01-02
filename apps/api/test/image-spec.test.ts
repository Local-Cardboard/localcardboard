import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readCardPage } from "@/db/card-page";
import {
  printingThumbnailSql,
  resolveImageSpecUrl,
  snapshotImageColumnsSql,
} from "@/db/image-spec";
import { cardPrinting, cardPrintingImage } from "@/db/schema";
import { printingImagesJson, readShownPrinting, shownPrintingJson } from "@/db/shown-printings";
import { openTestDatabase, resetScryfall, type TestDatabase } from "./db";
import { fixtureSetList, syntheticId, syntheticPrinting } from "./scryfall-fixtures";
import {
  criteriaLines,
  editedLine,
  idIn,
  loadPrintings,
  loadSets,
  searchLine,
} from "./search-fixtures";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});

beforeEach(async () => {
  await resetScryfall(database);
});

afterAll(() => database.close());

const HOST = "https://cards.scryfall.io";
const urlFor = (
  size: "thumb" | "grid" | "display",
  side: "front" | "back",
  id: string,
  ts: string,
) => `${HOST}/${size}/${side}/${id[0]}/${id[1]}/${id}.webp?${ts}`;
const urisFor = (side: "front" | "back", id: string, ts: string) => ({
  thumb: urlFor("thumb", side, id, ts),
  grid: urlFor("grid", side, id, ts),
  display: urlFor("display", side, id, ts),
});

describe("card_printing_image and zero-TOAST image decoders", () => {
  it("syncs standard single-face, DFC (same/different ts), empty, and NULL fallback cases with exact parity", async () => {
    const bolt = searchLine("Lightning Bolt", "m11");
    const fireAndIce = searchLine("Fire // Ice");
    const delverLine = criteriaLines.find(
      (line) =>
        (JSON.parse(line) as { name: string }).name === "Delver of Secrets // Insectile Aberration",
    )!;
    const [delverFront, delverBack] = (
      JSON.parse(delverLine) as { card_faces: Record<string, unknown>[] }
    ).card_faces;

    const idSingle = syntheticId(10);
    const idSplit = syntheticId(11);
    const idDfcSame = syntheticId(12);
    const idDfcDiff = syntheticId(13);
    const idNoImg = syntheticId(14);
    const idOffHost = syntheticId(15);
    const idDiffSizeTs = syntheticId(16);
    const idFrontOnly = syntheticId(17);
    const idMultiSep = syntheticId(18);
    const idFaceTrailingSlash = syntheticId(19);

    await loadPrintings(database, [
      // Standard single-face
      editedLine(bolt, 10, { image_uris: urisFor("front", idSingle, "1783941805") }),
      // Split card with card-level image_uris AND card_faces
      editedLine(fireAndIce, 11, { image_uris: urisFor("front", idSplit, "1783941806") }),
      // Standard DFC with identical front/back timestamps
      editedLine(delverLine, 12, {
        card_faces: [
          { ...delverFront, image_uris: urisFor("front", idDfcSame, "1783941807") },
          { ...delverBack, image_uris: urisFor("back", idDfcSame, "1783941807") },
        ],
      }),
      // Standard DFC with distinct front/back timestamps
      editedLine(delverLine, 13, {
        card_faces: [
          { ...delverFront, image_uris: urisFor("front", idDfcDiff, "1783941808") },
          { ...delverBack, image_uris: urisFor("back", idDfcDiff, "1799999999") },
        ],
      }),
      // No images at all
      syntheticPrinting(14, { image_uris: null }),
      // Non-Scryfall URL fallback
      syntheticPrinting(15, {
        image_uris: {
          thumb: "http://localhost:3011/thumb.webp?1",
          grid: "http://localhost:3011/grid.webp?1",
          display: "http://localhost:3011/display.webp?1",
        },
      }),
      // Mismatched display timestamp fallback
      editedLine(bolt, 16, {
        image_uris: {
          ...urisFor("front", idDiffSizeTs, "1783941809"),
          display: urlFor("display", "front", idDiffSizeTs, "1799999998"),
        },
      }),
      // DFC with only front face image_uris fallback (e.g. Clue // Clue art series)
      editedLine(delverLine, 17, {
        card_faces: [
          { ...delverFront, image_uris: urisFor("front", idFrontOnly, "1783941810") },
          { ...delverBack, image_uris: null },
        ],
      }),
      // Reversible DFC with extra " // " in face names fallback
      editedLine(delverLine, 18, {
        name: "Roaring Furnace // Steaming Sauna // Roaring Furnace // Steaming Sauna",
        card_faces: [
          {
            ...delverFront,
            name: "Roaring Furnace // Steaming Sauna",
            image_uris: urisFor("front", idMultiSep, "1783941811"),
          },
          {
            ...delverBack,
            name: "Roaring Furnace // Steaming Sauna",
            image_uris: urisFor("back", idMultiSep, "1783941811"),
          },
        ],
      }),
      // Adversarial DFC where face0 ends with " //" so split_part(name, ' // ', 1) wouldn't round-trip
      editedLine(delverLine, 19, {
        name: "Foo // // Bar",
        card_faces: [
          {
            ...delverFront,
            name: "Foo //",
            image_uris: urisFor("front", idFaceTrailingSlash, "1783941812"),
          },
          {
            ...delverBack,
            name: "Bar",
            image_uris: urisFor("back", idFaceTrailingSlash, "1783941812"),
          },
        ],
      }),
    ]);

    const specs = await database.rows<{ id: string; spec: string | null }>(
      sql`SELECT ${cardPrintingImage.scryfallId}::text AS id, ${cardPrintingImage.imageSpec} AS spec
          FROM ${cardPrintingImage} ORDER BY 1`,
    );
    expect(Object.fromEntries(specs.map((r) => [r.id, r.spec]))).toEqual({
      [idSingle]: "c:1783941805",
      [idSplit]: "c:1783941806",
      [idDfcSame]: "d:1783941807",
      [idDfcDiff]: "d:1783941808|1799999999",
      [idNoImg]: "",
      [idOffHost]: null,
      [idDiffSizeTs]: null,
      [idFrontOnly]: null,
      [idMultiSep]: null,
      [idFaceTrailingSlash]: null,
    });

    // Verify 0 diffs across ALL 10 rows for thumbnail, printingImagesJson, and snapshot columns
    const { imgIsCard, imgOrFaces } = snapshotImageColumnsSql({
      scryfallId: cardPrinting.scryfallId,
      name: cardPrinting.name,
      imageSpec: cardPrintingImage.imageSpec,
      imageUris: sql`${cardPrinting.data}->'image_uris'`,
      cardFaces: sql`${cardPrinting.data}->'card_faces'`,
    });
    const thumbSql = printingThumbnailSql({
      scryfallId: cardPrinting.scryfallId,
      imageSpec: cardPrintingImage.imageSpec,
      data: cardPrinting.data,
    });
    const checkParity = () =>
      database.rows<{
        id: string;
        spec: string | null;
        new_thumb: string | null;
        old_thumb: string | null;
        new_images: string | null;
        old_images: string | null;
        new_img_is_card: boolean;
        old_img_is_card: boolean;
        new_img_or_faces: string | null;
      }>(sql`
        SELECT
          ${cardPrinting.scryfallId}::text AS id,
          ${cardPrintingImage.imageSpec} AS spec,
          ${thumbSql} AS new_thumb,
          COALESCE(${cardPrinting.data} #>> '{image_uris,thumb}', ${cardPrinting.data} #>> '{card_faces,0,image_uris,thumb}') AS old_thumb,
          ${printingImagesJson}::text AS new_images,
          (
            SELECT json_agg(json_build_object(
              'face', position - 1,
              'name', COALESCE(NULLIF(part->>'name', ''), ${cardPrinting.name}),
              'urls', json_build_object('thumb', uris->'thumb', 'grid', uris->'grid', 'display', uris->'display')
            ) ORDER BY position)
            FROM jsonb_array_elements(CASE
              WHEN ${cardPrinting.data} #>> '{image_uris,grid}' IS NOT NULL
                THEN jsonb_build_array(jsonb_build_object('image_uris', ${cardPrinting.data}->'image_uris'))
              ELSE NULLIF(${cardPrinting.data}->'card_faces', 'null'::jsonb)
            END) WITH ORDINALITY AS pictures(part, position)
            CROSS JOIN LATERAL (SELECT part->'image_uris' AS uris OFFSET 0) links
            WHERE uris->>'grid' IS NOT NULL
          )::text AS old_images,
          ${imgIsCard} AS new_img_is_card,
          (${cardPrinting.data} #>> '{image_uris,grid}' IS NOT NULL) AS old_img_is_card,
          ${imgOrFaces} AS new_img_or_faces
        FROM ${cardPrinting}
        LEFT JOIN ${cardPrintingImage} ON ${cardPrintingImage.scryfallId} = ${cardPrinting.scryfallId}
        ORDER BY 1
      `);

    for (const row of await checkParity()) {
      expect(row.new_thumb, `thumb mismatch for ${row.id}`).toBe(row.old_thumb);
      expect(row.new_images, `images JSON mismatch for ${row.id}`).toBe(row.old_images);
      expect(row.new_img_is_card, `img_is_card mismatch for ${row.id}`).toBe(row.old_img_is_card);

      if (row.spec !== null) {
        const expectedImages = row.old_images
          ? (JSON.parse(row.old_images) as Array<{
              face: number;
              urls: Record<"thumb" | "grid" | "display", string>;
            }>)
          : [];
        for (const size of ["thumb", "grid", "display"] as const) {
          for (const face of [0, 1, 2]) {
            const want = expectedImages.find((img) => img.face === face)?.urls[size] ?? null;
            expect(
              resolveImageSpecUrl(row.id, row.spec, face, size),
              `resolveImageSpecUrl(${row.id}, face=${face}, size=${size})`,
            ).toBe(want);
          }
        }
      }
    }

    // Verify shownPrintingJson and readCardPage with populated side table
    const [shownDiff] = await database.rows<{ shown: string }>(
      sql`SELECT ${shownPrintingJson(sql`${idDfcDiff}::uuid`)} AS shown`,
    );
    expect(readShownPrinting(shownDiff!.shown).printing.images).toEqual([
      { face: 0, name: "Delver of Secrets", urls: urisFor("front", idDfcDiff, "1783941808") },
      { face: 1, name: "Insectile Aberration", urls: urisFor("back", idDfcDiff, "1799999999") },
    ]);

    const pageWithSideTable = await readCardPage(
      database.db,
      { printingId: idDfcDiff },
      { cursor: null, pageSize: 48, now: new Date("2027-01-01T12:00:00Z") },
    );
    expect(pageWithSideTable.ok).toBe(true);

    // Graceful fallback when card_printing_image is empty (e.g., before online backfill completes)
    await database.rows(sql`DELETE FROM ${cardPrintingImage}`);
    for (const row of await checkParity()) {
      expect(row.spec).toBeNull();
      expect(row.new_thumb, `fallback thumb mismatch for ${row.id}`).toBe(row.old_thumb);
      expect(row.new_images, `fallback images mismatch for ${row.id}`).toBe(row.old_images);
      expect(row.new_img_is_card, `fallback img_is_card mismatch for ${row.id}`).toBe(
        row.old_img_is_card,
      );
    }
    const [shownEmpty] = await database.rows<{ shown: string }>(
      sql`SELECT ${shownPrintingJson(sql`${idDfcDiff}::uuid`)} AS shown`,
    );
    expect(readShownPrinting(shownEmpty!.shown).printing.images).toEqual([
      { face: 0, name: "Delver of Secrets", urls: urisFor("front", idDfcDiff, "1783941808") },
      { face: 1, name: "Insectile Aberration", urls: urisFor("back", idDfcDiff, "1799999999") },
    ]);
    const pageWithoutSideTable = await readCardPage(
      database.db,
      { printingId: idDfcDiff },
      { cursor: null, pageSize: 48, now: new Date("2027-01-01T12:00:00Z") },
    );
    expect(pageWithoutSideTable).toEqual(pageWithSideTable);

    // Updating card_printing.data keeps card_printing_image synced via trigger (even if row was missing)
    const updatedUris = JSON.stringify(urisFor("front", idSingle, "1900000001"));
    await database.rows(sql`
      UPDATE ${cardPrinting}
      SET data = jsonb_set(data, '{image_uris}', ${updatedUris}::text::jsonb)
      WHERE ${cardPrinting.scryfallId} = ${idSingle}::uuid
    `);
    const [synced] = await database.rows<{ spec: string | null }>(
      sql`SELECT ${cardPrintingImage.imageSpec} AS spec FROM ${cardPrintingImage}
          WHERE ${cardPrintingImage.scryfallId} = ${idSingle}::uuid`,
    );
    expect(synced?.spec).toBe("c:1900000001");

    const delverId = idIn(criteriaLines, "Delver of Secrets // Insectile Aberration");
    expect(delverId).toBeTruthy();
  });

  it("creates card_set_masterpiece_idx and hardens sync_card_printing_image as SECURITY DEFINER", async () => {
    const [indexRow] = await database.rows<{ indexdef: string }>(sql`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'card_set' AND indexname = 'card_set_masterpiece_idx'
    `);
    expect(indexRow?.indexdef).toContain("WHERE (set_type = 'masterpiece'::text)");

    const [triggerFn] = await database.rows<{
      prosecdef: boolean;
      proconfig: string[] | null;
      public_can_execute: boolean;
    }>(sql`
      SELECT prosecdef, proconfig,
        has_function_privilege('public', oid, 'EXECUTE') AS public_can_execute
      FROM pg_proc
      WHERE oid = 'public.sync_card_printing_image()'::regprocedure
    `);
    expect(triggerFn).toEqual({
      prosecdef: true,
      proconfig: ["search_path=pg_catalog, public"],
      public_can_execute: false,
    });

    const [specFn] = await database.rows<{ proconfig: string[] | null }>(sql`
      SELECT proconfig FROM pg_proc
      WHERE oid = 'public.printing_image_spec(jsonb)'::regprocedure
    `);
    expect(specFn).toEqual({ proconfig: ["search_path=pg_catalog, public"] });
  });

  it("preserves printing set_name parity when card_set is renamed or data.set_name is missing, before and after backfill", async () => {
    const bolt = searchLine("Lightning Bolt", "m11");
    const m11 = fixtureSetList.data.find((set) => set.code === "m11")!;
    const setId = syntheticId(300);
    const idRenamed = syntheticId(301);
    const idMissingSetName = syntheticId(302);

    // card_set has been renamed independently of the stored printings.
    await loadSets(database, [
      JSON.stringify({
        ...m11,
        id: setId,
        code: "m11",
        name: "Renamed Core Set 2011",
      }),
    ]);

    await loadPrintings(database, [
      editedLine(bolt, 301, {
        set_id: setId,
        set_name: "Magic 2011",
        collector_number: "149",
        image_uris: urisFor("front", idRenamed, "1783941901"),
      }),
      editedLine(bolt, 302, {
        set_id: setId,
        set_name: "Magic 2011",
        collector_number: "150",
        image_uris: urisFor("front", idMissingSetName, "1783941902"),
      }),
    ]);

    // Remove set_name from printing 302's stored JSON to simulate an absent/null printing set_name.
    await database.rows(sql`
      UPDATE ${cardPrinting}
      SET data = data - 'set_name'
      WHERE ${cardPrinting.scryfallId} = ${idMissingSetName}::uuid
    `);

    const sideRows = await database.rows<{ id: string; set_name: string | null }>(
      sql`SELECT ${cardPrintingImage.scryfallId}::text AS id, ${cardPrintingImage.setName} AS set_name
          FROM ${cardPrintingImage} ORDER BY 1`,
    );
    expect(Object.fromEntries(sideRows.map((r) => [r.id, r.set_name]))).toEqual({
      [idRenamed]: "Magic 2011",
      [idMissingSetName]: null,
    });

    const now = new Date("2027-01-01T12:00:00Z");
    const pageAfterBackfill = await readCardPage(
      database.db,
      { printingId: idRenamed },
      { cursor: null, pageSize: 48, now },
    );
    expect(pageAfterBackfill.ok).toBe(true);
    if (!pageAfterBackfill.ok) throw new Error("expected ok card page");
    expect(pageAfterBackfill.printing.setName).toBe("Magic 2011");
    expect(
      Object.fromEntries(pageAfterBackfill.printings.map((p) => [p.scryfallId, p.setName])),
    ).toEqual({
      [idRenamed]: "Magic 2011",
      [idMissingSetName]: null,
    });

    // Empty card_printing_image (pre-backfill fallback) must produce identical results.
    await database.rows(sql`DELETE FROM ${cardPrintingImage}`);
    const pageBeforeBackfill = await readCardPage(
      database.db,
      { printingId: idRenamed },
      { cursor: null, pageSize: 48, now },
    );
    expect(pageBeforeBackfill).toEqual(pageAfterBackfill);

    // Trigger also syncs set_name updates on card_printing.data.
    const nextSetName = JSON.stringify("Magic 2011 Core Set");
    await database.rows(sql`
      UPDATE ${cardPrinting}
      SET data = jsonb_set(data, '{set_name}', ${nextSetName}::text::jsonb)
      WHERE ${cardPrinting.scryfallId} = ${idRenamed}::uuid
    `);
    const [updatedSide] = await database.rows<{ set_name: string | null }>(
      sql`SELECT ${cardPrintingImage.setName} AS set_name FROM ${cardPrintingImage}
          WHERE ${cardPrintingImage.scryfallId} = ${idRenamed}::uuid`,
    );
    expect(updatedSide?.set_name).toBe("Magic 2011 Core Set");

    const pageAfterRename = await readCardPage(
      database.db,
      { printingId: idRenamed },
      { cursor: null, pageSize: 48, now },
    );
    expect(pageAfterRename.ok).toBe(true);
    if (!pageAfterRename.ok) throw new Error("expected ok card page");
    expect(pageAfterRename.printing.setName).toBe("Magic 2011 Core Set");
    expect(pageAfterRename.printings.find((p) => p.scryfallId === idRenamed)?.setName).toBe(
      "Magic 2011 Core Set",
    );
  });
});
