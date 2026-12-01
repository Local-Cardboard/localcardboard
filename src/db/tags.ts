import { sql } from "drizzle-orm";
import type { OddRecord } from "@/lib/odd-records";
import { BRAKE_LIMITS, letThroughCounts, safetyBrake, type BrakeShare } from "@/lib/safety-brake";
import type { TagKind } from "@/lib/scryfall/shapes";
import { TAG_FILES, type TagTally } from "@/lib/scryfall/tags";
import { count, countChanged, rows, type Db } from "./query";
import type { StagingTable } from "./staging";

// Each tag as we read it (a TagRead), its taggings included: a few thousand rows,
// the longest about 1 MB.
export const TAG_STAGING = {
  tags: {
    name: "scryfall_tag_staging",
    columns: { id: "uuid", data: "jsonb" },
    primaryKey: "id",
  },
} as const satisfies Record<string, StagingTable>;

// The staged tags whose IDs are stored as the other kind. A tag ID belongs to one file,
// so applying one would mix the kinds: the save skips it as an odd record (decision 39),
// and the other file's tag and taggings stay as stored.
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

// A tag skipped as an odd record is still in the file, so it isn't removed (decisions
// 39 and 57). Any line of it staged (its ID was on two lines) is dropped, and its stored
// tag and taggings are staged as they are, so the merge leaves them alone and the brake
// doesn't count them. One not stored stays out. A line too broken to show its tag ID
// can't be matched, so that tag is gone for the night.
async function keepSkippedTags(
  db: Db,
  kind: TagKind,
  oddRecords: readonly OddRecord[],
): Promise<void> {
  const ids = [...new Set(oddRecords.flatMap((odd) => (odd.id ? [odd.id] : [])))];
  if (ids.length === 0) return;
  const staging = sql.identifier(TAG_STAGING.tags.name);
  const taggedColumn = sql.identifier(TAG_FILES[kind].taggedColumn);
  const skipped = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  await db.execute(sql`DELETE FROM ${staging} WHERE id IN (${skipped})`);
  // The stored tag as readTags gives it (a TagRead).
  await db.execute(sql`
    INSERT INTO ${staging} (id, data)
    SELECT t.id, jsonb_build_object(
             'id', t.id, 'kind', t.kind, 'slug', t.slug, 'label', t.label,
             'aliases', to_jsonb(t.aliases), 'description', t.description,
             'parentIds', to_jsonb(t.parent_ids), 'childIds', to_jsonb(t.child_ids),
             'taggings', COALESCE((SELECT jsonb_agg(g.${taggedColumn}) FROM tagging g
                                   WHERE g.tag_id = t.id AND g.${taggedColumn} IS NOT NULL),
                                  '[]'::jsonb))
    FROM tag t
    WHERE t.kind = ${kind} AND t.id IN (${skipped})`);
}

export type TagCounts = ReturnType<TagTally["summary"]> & {
  tagsAdded: number;
  // Tags whose slug, label, aliases, description, parents or children changed.
  tagsChanged: number;
  tagsRemoved: number;
  taggingsAdded: number;
  taggingsRemoved: number;
  // Set when --allow-missing let a large removal through.
  brakeOverridden?: BrakeShare[];
};

export interface ApplyTagsOptions {
  kind: TagKind;
  // Let a run past the safety brake, after a person has checked the removals.
  allowMissing: boolean;
  // What the run read from the file. The save adds to its odd records.
  tally: TagTally;
}

// Applies the staged tags of one file, in the run's transaction. First it waits for a
// save of the other file under way to commit. Then it skips as odd records the tags whose
// IDs are stored as the other kind, and stages the stored rows of every tag skipped, so
// the merge leaves them as they are (decisions 39 and 57); an 11th odd record stops the run
// here. Then it deletes the tags and taggings the file no longer holds, stops at the
// safety brake, adds new ones and updates changed tags. Any error rolls all of it back
// (decision 34).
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
  const taggedColumn = sql.identifier(TAG_FILES[kind].taggedColumn);
  // The staged tags as the tag table holds them, lists sorted.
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

  await tx.execute(sql`
    CREATE TEMPORARY TABLE scryfall_tagging_staged ON COMMIT DROP AS
    SELECT s.id AS tag_id, x::uuid AS tagged
    FROM ${staging} s, jsonb_array_elements_text(s.data->'taggings') x`);
  await tx.execute(sql`ANALYZE scryfall_tagging_staged`);

  // What the brake measures against: this kind's tags and taggings before the run.
  const tagsStored = await count(tx, sql`SELECT count(*) AS n FROM tag WHERE kind = ${kind}`);
  const taggingsStored = await count(
    tx,
    sql`SELECT count(*) AS n FROM tagging WHERE ${taggedColumn} IS NOT NULL`,
  );

  // Tags and taggings no longer in the file are deleted, not marked missing as
  // printings are (decision 33): nothing points at them (decision 57). Taggings go
  // first, so a removed tag's are counted rather than lost to the cascade.
  const taggingsRemoved = await countChanged(
    tx,
    sql`DELETE FROM tagging t
        WHERE t.${taggedColumn} IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM scryfall_tagging_staged s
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

  // The brake counts removals, not the net change, so a file that drops many taggings
  // and adds as many still trips it. Tags count on their own: broad ones such as
  // sacrifice-matters have no taggings.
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
        SELECT s.tag_id, s.tagged FROM scryfall_tagging_staged s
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
