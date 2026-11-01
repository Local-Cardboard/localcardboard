import { sql } from "drizzle-orm";
import type { TagKind, TagTally } from "@/lib/scryfall/tags";
import { logRun } from "./import-run";
import { count, countChanged, type Db } from "./query";
import type { StagingTable } from "./staging";

// Each tag file has its own run log, so it is skipped, braked and failed on its own
// (decision 72).
export const TAG_SOURCES = {
  function: "scryfall-function-tags",
  art: "scryfall-art-tags",
} as const satisfies Record<TagKind, string>;

// Each tag as we read it (a ScryfallTag), its taggings included: a few thousand rows,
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

export type TagCounts = ReturnType<TagTally["summary"]> & {
  tagsAdded: number;
  // Tags whose slug, label, aliases, description, parents or children changed.
  tagsChanged: number;
  taggingsAdded: number;
};

export interface ApplyTagsOptions {
  kind: TagKind;
  run: {
    startedAt: Date;
    fileUri: string;
    fileUpdatedAt: Date;
    reading: ReturnType<TagTally["summary"]>;
  };
}

// Applies the staged tags of one file in one transaction: adds new tags and taggings,
// updates changed tags, and logs the run. Any error rolls all of it back (decision 34).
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

    // A tag ID belongs to one file. One turning up in the other would mix the kinds.
    const otherKind = await count(
      tx,
      sql`SELECT count(*) AS n FROM scryfall_tag_staged s JOIN tag t ON t.id = s.id
          WHERE t.kind <> ${kind}`,
    );
    if (otherKind > 0) {
      throw new Error(`the ${kind} tag file holds tag IDs stored as the other kind (${otherKind})`);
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
          SELECT s.id, x::uuid FROM ${staging} s, jsonb_array_elements_text(s.data->'taggings') x
          ON CONFLICT (tag_id, ${tagged}) WHERE ${tagged} IS NOT NULL DO NOTHING
          RETURNING 1`,
    );

    const counts: TagCounts = { ...options.run.reading, tagsAdded, tagsChanged, taggingsAdded };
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
