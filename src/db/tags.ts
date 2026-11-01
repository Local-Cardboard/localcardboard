import { sql } from "drizzle-orm";
import type { OddRecord } from "@/lib/odd-records";
import type { TagKind, TagTally } from "@/lib/scryfall/tags";
import { BrakeError, logRun } from "./import-run";
import { count, countChanged, rows, type Db } from "./query";
import type { StagingTable } from "./staging";

// Each tag file has its own run log, so it is skipped, braked and failed on its own
// (decision 72).
export const TAG_SOURCES = {
  function: "scryfall-function-tags",
  art: "scryfall-art-tags",
} as const satisfies Record<TagKind, string>;

// Each tag as we read it (a TagRead), its taggings included: a few thousand rows,
// the longest about 1 MB.
export const TAG_STAGING = {
  tags: {
    name: "scryfall_tag_staging",
    columns: { id: "uuid", data: "jsonb" },
    primaryKey: "id",
  },
} as const satisfies Record<string, StagingTable>;

// The column a tagging of each kind fills.
const TAGGED_COLUMN = { function: "oracle_id", art: "illustration_id" } as const satisfies Record<
  TagKind,
  string
>;

// The staged tags whose IDs are stored as the other kind. A tag ID belongs to one file,
// so applying one would mix the kinds: the run skips it as an odd record (decision 39),
// and the other file's tag and taggings stay as stored.
export async function tagsStoredAsOtherKind(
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
// 39, 72). Any line of it staged (its ID was on two lines) is dropped, and its stored
// tag and taggings are staged as they are, so the merge leaves them alone and the brake
// doesn't count them. One not stored stays out. A line too broken to show its tag ID
// can't be matched, so that tag is gone for the night.
export async function keepSkippedTags(
  db: Db,
  kind: TagKind,
  oddRecords: readonly OddRecord[],
): Promise<void> {
  const ids = [...new Set(oddRecords.flatMap((odd) => (odd.id ? [odd.id] : [])))];
  if (ids.length === 0) return;
  const staging = sql.identifier(TAG_STAGING.tags.name);
  const tagged = sql.identifier(TAGGED_COLUMN[kind]);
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
             'taggings', COALESCE((SELECT jsonb_agg(g.${tagged}) FROM tagging g
                                   WHERE g.tag_id = t.id AND g.${tagged} IS NOT NULL),
                                  '[]'::jsonb))
    FROM tag t
    WHERE t.kind = ${kind} AND t.id IN (${skipped})`);
}

// A table where --allow-missing let a large removal through.
export interface RemovalOverride {
  table: "tag" | "tagging";
  removed: number;
  stored: number;
}

export type TagCounts = ReturnType<TagTally["summary"]> & {
  tagsAdded: number;
  // Tags whose slug, label, aliases, description, parents or children changed.
  tagsChanged: number;
  tagsRemoved: number;
  taggingsAdded: number;
  taggingsRemoved: number;
  // Set when --allow-missing let a large removal through.
  brakeOverridden?: RemovalOverride[];
};

// The brake trips when a run would remove more than this share of a file's stored tags
// or of its stored taggings (decision 72). The two builds compared in the research note
// (§5) removed at most 0.04% of the taggings.
const BRAKE_SHARE = 0.05;

export function tooManyRemoved(removed: number, stored: number): boolean {
  return removed > stored * BRAKE_SHARE;
}

export interface ApplyTagsOptions {
  kind: TagKind;
  // Let a run past the safety brake, after a person has checked the removals.
  allowMissing: boolean;
  run: {
    startedAt: Date;
    fileUri: string;
    fileUpdatedAt: Date;
    reading: ReturnType<TagTally["summary"]>;
  };
}

// Applies the staged tags of one file in one transaction: deletes the tags and taggings
// the file no longer holds, stops at the safety brake, adds new ones, updates changed
// tags, and logs the run. Any error rolls all of it back (decision 34).
export async function applyTags(db: Db, options: ApplyTagsOptions): Promise<TagCounts> {
  const { kind } = options;
  const staging = sql.identifier(TAG_STAGING.tags.name);
  const tagged = sql.identifier(TAGGED_COLUMN[kind]);
  return db.transaction(async (tx) => {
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

    // The staged taggings, one row each.
    await tx.execute(sql`
      CREATE TEMPORARY TABLE scryfall_tagging_staged ON COMMIT DROP AS
      SELECT s.id AS tag_id, x::uuid AS tagged
      FROM ${staging} s, jsonb_array_elements_text(s.data->'taggings') x`);
    await tx.execute(sql`ANALYZE scryfall_tagging_staged`);

    // What the brake measures against: this kind's tags and taggings before the run.
    const tagsStored = await count(tx, sql`SELECT count(*) AS n FROM tag WHERE kind = ${kind}`);
    const taggingsStored = await count(
      tx,
      sql`SELECT count(*) AS n FROM tagging WHERE ${tagged} IS NOT NULL`,
    );

    // Tags and taggings no longer in the file are deleted, not marked missing as
    // printings are (decision 33): nothing points at them (decision 72). Taggings go
    // first, so a removed tag's are counted rather than lost to the cascade.
    const taggingsRemoved = await countChanged(
      tx,
      sql`DELETE FROM tagging t
          WHERE t.${tagged} IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM scryfall_tagging_staged s
                            WHERE s.tag_id = t.tag_id AND s.tagged = t.${tagged})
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
    const removals: RemovalOverride[] = [
      { table: "tag", removed: tagsRemoved, stored: tagsStored },
      { table: "tagging", removed: taggingsRemoved, stored: taggingsStored },
    ];
    const tripped = removals.filter((removal) => tooManyRemoved(removal.removed, removal.stored));
    if (tripped.length > 0 && !options.allowMissing) {
      const each = tripped.map((removal) => {
        const share = ((removal.removed / removal.stored) * 100).toFixed(1);
        return `${removal.removed} of ${removal.stored} ${kind} ${removal.table}s (${share}%)`;
      });
      throw new BrakeError(
        `safety brake: ${each.join(" and ")} would be removed, so nothing was changed. ` +
          `If Scryfall really removed them, rerun with --allow-missing.`,
        { tagsRemoved, taggingsRemoved },
      );
    }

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
      sql`INSERT INTO tagging (tag_id, ${tagged})
          SELECT s.tag_id, s.tagged FROM scryfall_tagging_staged s
          ON CONFLICT (tag_id, ${tagged}) WHERE ${tagged} IS NOT NULL DO NOTHING
          RETURNING 1`,
    );

    const counts: TagCounts = {
      ...options.run.reading,
      tagsAdded,
      tagsChanged,
      tagsRemoved,
      taggingsAdded,
      taggingsRemoved,
      ...(tripped.length > 0 ? { brakeOverridden: tripped } : {}),
    };
    await logRun(tx, {
      source: TAG_SOURCES[kind],
      status: "succeeded",
      startedAt: options.run.startedAt,
      fileUri: options.run.fileUri,
      fileUpdatedAt: options.run.fileUpdatedAt,
      counts,
    });
    return counts;
  });
}
