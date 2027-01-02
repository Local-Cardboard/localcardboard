import { sql, type SQL, type SQLWrapper } from "drizzle-orm";

const SCRYFALL_IMAGE_HOST = "https://cards.scryfall.io";

type ImageSize = "thumb" | "grid" | "display";

interface ImagePrinting {
  scryfallId: SQLWrapper;
  name: SQLWrapper;
  imageSpec: SQLWrapper;
  data: SQLWrapper;
}

function imageTailSql(scryfallId: SQLWrapper): SQL {
  return sql`'/' || substr(${scryfallId}::text, 1, 1) || '/' || substr(${scryfallId}::text, 2, 1) || '/' || ${scryfallId}::text || '.webp?'`;
}

function imageUrlSql(
  size: ImageSize,
  side: "front" | "back",
  scryfallId: SQLWrapper,
  ts: SQL,
): SQL {
  return sql`${sql.raw(`'${SCRYFALL_IMAGE_HOST}/${size}/${side}'`)} || ${imageTailSql(scryfallId)} || ${ts}`;
}

function frontTokenSql(imageSpec: SQLWrapper): SQL {
  return sql`split_part(substr(${imageSpec}, 3), '|', 1)`;
}

function backTokenSql(imageSpec: SQLWrapper): SQL {
  return sql`COALESCE(NULLIF(split_part(substr(${imageSpec}, 3), '|', 2), ''), split_part(substr(${imageSpec}, 3), '|', 1))`;
}

// Thumbnail URL for a printing, using in-row image_spec and falling back to data only when NULL.
export function printingThumbnailSql(
  printing: Pick<ImagePrinting, "scryfallId" | "imageSpec"> &
    ({ data: SQLWrapper; fallback?: undefined } | { fallback: SQL; data?: undefined }),
): SQL {
  const { scryfallId, imageSpec } = printing;
  const frontTs = frontTokenSql(imageSpec);
  const thumbUrl = imageUrlSql("thumb", "front", scryfallId, frontTs);
  const fallback =
    printing.fallback ??
    sql`COALESCE(${printing.data!} #>> '{image_uris,thumb}', ${printing.data!} #>> '{card_faces,0,image_uris,thumb}')`;
  return sql`CASE
    WHEN ${imageSpec} = '' THEN NULL
    WHEN ${imageSpec} IS NOT NULL THEN ${thumbUrl}
    ELSE ${fallback}
  END`;
}

// CardImage[] JSON matching shown-printings.ts, avoiding TOAST detoasting when image_spec is populated.
export function printingImagesJsonOf(printing: ImagePrinting): SQL {
  const { scryfallId, name, imageSpec, data } = printing;
  const cardTs = sql`substr(${imageSpec}, 3)`;
  const frontTs = frontTokenSql(imageSpec);
  const backTs = backTokenSql(imageSpec);
  return sql`(CASE
    WHEN ${imageSpec} = '' THEN NULL
    WHEN starts_with(${imageSpec}, 'c:') THEN
      json_build_array(json_build_object(
        'face', 0,
        'name', ${name},
        'urls', json_build_object(
          'thumb', ${imageUrlSql("thumb", "front", scryfallId, cardTs)},
          'grid', ${imageUrlSql("grid", "front", scryfallId, cardTs)},
          'display', ${imageUrlSql("display", "front", scryfallId, cardTs)}
        )
      ))
    WHEN starts_with(${imageSpec}, 'd:') THEN
      json_build_array(
        json_build_object(
          'face', 0,
          'name', split_part(${name}, ' // ', 1),
          'urls', json_build_object(
            'thumb', ${imageUrlSql("thumb", "front", scryfallId, frontTs)},
            'grid', ${imageUrlSql("grid", "front", scryfallId, frontTs)},
            'display', ${imageUrlSql("display", "front", scryfallId, frontTs)}
          )
        ),
        json_build_object(
          'face', 1,
          'name', split_part(${name}, ' // ', 2),
          'urls', json_build_object(
            'thumb', ${imageUrlSql("thumb", "back", scryfallId, backTs)},
            'grid', ${imageUrlSql("grid", "back", scryfallId, backTs)},
            'display', ${imageUrlSql("display", "back", scryfallId, backTs)}
          )
        )
      )
    ELSE (
      SELECT CASE
        WHEN images.image_uris->>'grid' IS NOT NULL
          THEN json_build_array(json_build_object(
            'face', 0,
            'name', ${name},
            'urls', json_build_object(
              'thumb', images.image_uris->'thumb',
              'grid', images.image_uris->'grid',
              'display', images.image_uris->'display'
            )
          ))
        ELSE (
          SELECT json_agg(json_build_object(
            'face', position - 1,
            'name', COALESCE(NULLIF(part->>'name', ''), ${name}),
            'urls', json_build_object('thumb', uris->'thumb', 'grid', uris->'grid', 'display', uris->'display')
          ) ORDER BY position)
          FROM jsonb_array_elements(NULLIF(images.card_faces, 'null'::jsonb)) WITH ORDINALITY AS pictures(part, position)
          CROSS JOIN LATERAL (SELECT part->'image_uris' AS uris OFFSET 0) links
          WHERE uris->>'grid' IS NOT NULL
        )
      END
      FROM jsonb_to_record(${data}) AS images(image_uris jsonb, card_faces jsonb)
    )
  END)`;
}

// Snapshot columns (`img_is_card`, `img_or_faces`) for lcb-search build without TOAST detoasting.
// Accepts pre-extracted fallback `imageUris` and `cardFaces` (from conditional single-detoast
// `jsonb_to_record`) so fallback rows detoast `data` at most once.
export function snapshotImageColumnsSql(printing: {
  scryfallId: SQLWrapper;
  name: SQLWrapper;
  imageSpec: SQLWrapper;
  imageUris: SQL;
  cardFaces: SQL;
}): {
  imgIsCard: SQL;
  imgOrFaces: SQL;
} {
  const { scryfallId, name, imageSpec, imageUris, cardFaces } = printing;
  const cardTs = sql`substr(${imageSpec}, 3)`;
  const frontTs = frontTokenSql(imageSpec);
  const backTs = backTokenSql(imageSpec);
  const cardThumb = imageUrlSql("thumb", "front", scryfallId, cardTs);
  const cardGrid = imageUrlSql("grid", "front", scryfallId, cardTs);
  const cardDisplay = imageUrlSql("display", "front", scryfallId, cardTs);
  const frontThumb = imageUrlSql("thumb", "front", scryfallId, frontTs);
  const frontGrid = imageUrlSql("grid", "front", scryfallId, frontTs);
  const frontDisplay = imageUrlSql("display", "front", scryfallId, frontTs);
  const backThumb = imageUrlSql("thumb", "back", scryfallId, backTs);
  const backGrid = imageUrlSql("grid", "back", scryfallId, backTs);
  const backDisplay = imageUrlSql("display", "back", scryfallId, backTs);
  const imgIsCard = sql`CASE
    WHEN ${imageSpec} IS NOT NULL THEN starts_with(${imageSpec}, 'c:')
    ELSE (${imageUris}->>'grid' IS NOT NULL)
  END`;
  const imgOrFaces = sql`CASE
    WHEN ${imageSpec} = '' THEN NULL::text
    WHEN starts_with(${imageSpec}, 'c:') THEN
      '{"thumb":"' || ${cardThumb}
      || '","grid":"' || ${cardGrid}
      || '","display":"' || ${cardDisplay} || '"}'
    WHEN starts_with(${imageSpec}, 'd:') THEN
      json_build_array(
        json_build_object(
          'name', split_part(${name}, ' // ', 1),
          'image_uris', json_build_object(
            'thumb', ${frontThumb},
            'grid', ${frontGrid},
            'display', ${frontDisplay}
          )
        ),
        json_build_object(
          'name', split_part(${name}, ' // ', 2),
          'image_uris', json_build_object(
            'thumb', ${backThumb},
            'grid', ${backGrid},
            'display', ${backDisplay}
          )
        )
      )::text
    ELSE (CASE WHEN ${imageUris}->>'grid' IS NOT NULL
      THEN ${imageUris}
      ELSE NULLIF(${cardFaces}, 'null'::jsonb)
    END)::text
  END`;
  return { imgIsCard, imgOrFaces };
}

// Decode a single face+size image URL from an in-row image_spec without reading data.
export function resolveImageSpecUrl(
  scryfallId: string,
  imageSpec: string,
  face: number,
  size: ImageSize,
): string | null {
  if (imageSpec === "") return null;
  const tail = `/${scryfallId[0]}/${scryfallId[1]}/${scryfallId}.webp?`;
  if (imageSpec.startsWith("c:")) {
    return face === 0 ? `${SCRYFALL_IMAGE_HOST}/${size}/front${tail}${imageSpec.slice(2)}` : null;
  }
  if (imageSpec.startsWith("d:")) {
    const rest = imageSpec.slice(2);
    const bar = rest.indexOf("|");
    const ts0 = bar === -1 ? rest : rest.slice(0, bar);
    const ts1 = bar === -1 ? rest : rest.slice(bar + 1);
    if (face === 0) return `${SCRYFALL_IMAGE_HOST}/${size}/front${tail}${ts0}`;
    if (face === 1) return `${SCRYFALL_IMAGE_HOST}/${size}/back${tail}${ts1}`;
    return null;
  }
  return null;
}
