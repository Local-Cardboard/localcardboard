import { sql } from "drizzle-orm";
import type { OddRecord } from "@/lib/odd-records";
import { BRAKE_LIMITS, letThroughCounts, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import type { TagKind } from "@/lib/scryfall/shapes";
import { TAG_FILES, type TagRead, type TagTally } from "@/lib/scryfall/tags";
import { count, countChanged, rows, type Db } from "./query";
import type { Stager, StagingTable } from "./staging";

export const TAG_STAGING = {
  tags: {
    name: "scryfall_tag_staging",
    columns: { id: "uuid", data: "jsonb" },
    primaryKey: "id",
  },
  taggings: {
    name: "scryfall_tagging_staging",
    columns: { tag_id: "uuid", tagged: "uuid" },
  },
} as const satisfies Record<string, StagingTable>;

/**
 * Stages a tag file's taggings directly into `scryfall_tagging_staging` without JSONB
 * pack/unpack, and stages each tag's metadata (without taggings) into `scryfall_tag_staging`.
 */
export async function stageTags(
  stage: Stager,
  tags: AsyncIterable<TagRead> | Iterable<TagRead>,
): Promise<void> {
  const tagRows: [string, string][] = [];
  async function* taggingRows(): AsyncGenerator<[string, string]> {
    for await (const tag of tags) {
      const { taggings, ...meta } = tag;
      tagRows.push([tag.id, JSON.stringify(meta)]);
      for (let i = 0; i < taggings.length; i++) {
        yield [tag.id, taggings[i]!];
      }
    }
  }
  await stage(TAG_STAGING.taggings, taggingRows());
  await stage(TAG_STAGING.tags, tagRows);
}

async function tagsStoredAsOtherKind(
  db: Db,
  kind: TagKind,
): Promise<{ id: string; kind: TagKind }[]> {
  const staging = sql.identifier(TAG_STAGING.tags.name);
  return rows<{ id: string; kind: TagKind }>(
    db,
    sql`SELECT s.id, t.kind FROM ${staging} s JOIN tag t ON t.id = s.id
        WHERE t.kind <> ${kind} ORDER BY s.id`,
  );
}

async function keepSkippedTags(
  db: Db,
  kind: TagKind,
  oddRecords: readonly OddRecord[],
): Promise<void> {
  const ids = [...new Set(oddRecords.flatMap((odd) => (odd.id ? [odd.id] : [])))];
  if (ids.length === 0) return;
  const staging = sql.identifier(TAG_STAGING.tags.name);
  const taggingStaging = sql.identifier(TAG_STAGING.taggings.name);
  const taggedColumn = sql.identifier(TAG_FILES[kind].taggedColumn);
  const skipped = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  await db.execute(sql`DELETE FROM ${staging} WHERE id IN (${skipped})`);
  await db.execute(sql`DELETE FROM ${taggingStaging} WHERE tag_id IN (${skipped})`);
  await db.execute(sql`
    INSERT INTO ${staging} (id, data)
    SELECT t.id, jsonb_build_object(
             'id', t.id, 'kind', t.kind, 'slug', t.slug, 'label', t.label,
             'aliases', to_jsonb(t.aliases), 'description', t.description,
             'parentIds', to_jsonb(t.parent_ids), 'childIds', to_jsonb(t.child_ids))
    FROM tag t
    WHERE t.kind = ${kind} AND t.id IN (${skipped})`);
  await db.execute(sql`
    INSERT INTO ${taggingStaging} (tag_id, tagged)
    SELECT g.tag_id, g.${taggedColumn}
    FROM tagging g
    JOIN tag t ON t.id = g.tag_id
    WHERE t.kind = ${kind} AND t.id IN (${skipped}) AND g.${taggedColumn} IS NOT NULL`);
}

export type TagCounts = ReturnType<TagTally["summary"]> & {
  tagsAdded: number;
  tagsChanged: number;
  tagsRemoved: number;
  taggingsAdded: number;
  taggingsRemoved: number;
  brakeOverridden?: BrakeShare[];
};

export interface ApplyTagsOptions {
  kind: TagKind;
  allowMissing: boolean;
  tally: TagTally;
}

export async function applyTags(tx: Db, options: ApplyTagsOptions): Promise<TagCounts> {
  const { kind, tally } = options;
  // Both files write the tag table, and each skips the IDs the other holds. One save at a
  // time, from that check to its commit, keeps a tag ID one kind's, as if the files loaded
  // one after the other. Readers of the tag table and each file's download and staging
  // don't wait.
  await tx.execute(sql`LOCK TABLE tag IN SHARE ROW EXCLUSIVE MODE`);
  for (const other of await tagsStoredAsOtherKind(tx, kind)) {
    tally.skipRead(other.id, `tag ID stored as ${TAG_FILES[other.kind].oneTag}`);
  }
  await keepSkippedTags(tx, kind, tally.oddRecords);

  const staging = sql.identifier(TAG_STAGING.tags.name);
  const taggingStaging = sql.identifier(TAG_STAGING.taggings.name);
  const taggedColumn = sql.identifier(TAG_FILES[kind].taggedColumn);
  // One tag import saves at a time under LOCK TABLE tag; giving hash anti-joins enough
  // work_mem avoids spilling tens of megabytes to temp files on the ~522k art taggings.
  await tx.execute(sql`SET LOCAL work_mem = '64MB'`);
  const aliases = sql`ARRAY(SELECT a FROM jsonb_array_elements_text(s.data->'aliases') a
                            ORDER BY a COLLATE "C")`;
  const parentIds = sql`ARRAY(SELECT p::uuid FROM jsonb_array_elements_text(s.data->'parentIds') p
                              ORDER BY 1)`;
  const childIds = sql`ARRAY(SELECT c::uuid FROM jsonb_array_elements_text(s.data->'childIds') c
                             ORDER BY 1)`;
  await tx.execute(sql`
    CREATE TEMPORARY TABLE scryfall_tag_staged ON COMMIT DROP AS
    SELECT s.id, s.data->>'slug' AS slug, s.data->>'label' AS label,
           ${aliases} AS aliases, s.data->>'description' AS description,
           ${parentIds} AS parent_ids, ${childIds} AS child_ids
    FROM ${staging} s`);

  await tx.execute(sql`ANALYZE ${taggingStaging}`);

  const tagsStored = await count(tx, sql`SELECT count(*) AS n FROM tag WHERE kind = ${kind}`);
  const taggingsStored = await count(
    tx,
    sql`SELECT count(*) AS n FROM tagging WHERE ${taggedColumn} IS NOT NULL`,
  );

  const taggingsRemoved = await countChanged(
    tx,
    sql`DELETE FROM tagging t
        WHERE t.${taggedColumn} IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ${taggingStaging} s
                          WHERE s.tag_id = t.tag_id AND s.tagged = t.${taggedColumn})
        RETURNING 1`,
  );
  const tagsRemoved = await countChanged(
    tx,
    sql`DELETE FROM tag t
        WHERE t.kind = ${kind}
          AND NOT EXISTS (SELECT 1 FROM scryfall_tag_staged s WHERE s.id = t.id)
        RETURNING 1`,
  );

  const shares = [
    { what: `${kind} tags`, wouldGo: tagsRemoved, outOf: tagsStored },
    { what: `${kind} taggings`, wouldGo: taggingsRemoved, outOf: taggingsStored },
  ];
  const brakeOverridden = safetyBrake([{ limit: BRAKE_LIMITS.tags, shares }], options);

  const fields = sql`(t.slug, t.label, t.aliases, t.description, t.parent_ids, t.child_ids)`;
  const stagedFields = sql`(s.slug, s.label, s.aliases, s.description, s.parent_ids, s.child_ids)`;
  const tagsChanged = await countChanged(
    tx,
    sql`UPDATE tag t SET slug = s.slug, label = s.label, aliases = s.aliases,
          description = s.description, parent_ids = s.parent_ids, child_ids = s.child_ids,
          updated_at = now()
        FROM scryfall_tag_staged s
        WHERE t.id = s.id AND ${fields} IS DISTINCT FROM ${stagedFields}
        RETURNING 1`,
  );
  const tagsAdded = await countChanged(
    tx,
    sql`INSERT INTO tag (id, kind, slug, label, aliases, description, parent_ids, child_ids)
        SELECT s.id, ${kind}, s.slug, s.label, s.aliases, s.description, s.parent_ids, s.child_ids
        FROM scryfall_tag_staged s
        WHERE NOT EXISTS (SELECT 1 FROM tag t WHERE t.id = s.id)
        RETURNING 1`,
  );
  const taggingsAdded = await countChanged(
    tx,
    sql`INSERT INTO tagging (tag_id, ${taggedColumn})
        SELECT s.tag_id, s.tagged FROM ${taggingStaging} s
        WHERE NOT EXISTS (
          SELECT 1 FROM tagging t
          WHERE t.tag_id = s.tag_id AND t.${taggedColumn} = s.tagged
            AND t.${taggedColumn} IS NOT NULL
        )
        ON CONFLICT (tag_id, ${taggedColumn}) WHERE ${taggedColumn} IS NOT NULL DO NOTHING
        RETURNING 1`,
  );

  return {
    ...tally.summary(),
    tagsAdded,
    tagsChanged,
    tagsRemoved,
    taggingsAdded,
    taggingsRemoved,
    ...letThroughCounts(brakeOverridden),
  };
}
