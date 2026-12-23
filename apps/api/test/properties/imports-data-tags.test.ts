import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { importTagFile } from "@/lib/scryfall/tag-import";
import type { TagKind } from "@/lib/scryfall/shapes";
import { readTags, TagTally } from "@/lib/scryfall/tags";
import { hasRealPostgres, resetTags } from "../db";
import { withTestDatabase } from "../import-helpers";
import { fakeScryfallTags } from "../tag-fixtures";
import { watchingSave } from "./imports-data-helpers";
import { runs } from "./runs";

// Scryfall's tag files with any lines: repeated IDs, in either letter case, beside broken
// lines. A tag is applied only when one line shows its ID and that line is good. Any other
// tag the file shows stays as stored.

const database = withTestDatabase();
afterAll(() => resetTags(database));

const TAGS = 5;
// Letters in every block, so an ID has capitals to write.
const tagId = (n: number) => `abcdefab-cdef-4abc-8def-abcdefabcde${n}`;
const cardId = (n: number) => `fedcbafe-dcba-4fed-8cba-fedcbafedcb${n}`;

const LINE_TYPE = { function: "oracle", art: "illustration" } as const;
const CARD_FIELD = { function: "oracle_id", art: "illustration_id" } as const;

// What is wrong with a line, if anything. Text Postgres can't store matters only in a field
// the import keeps.
const KEPT = ["slug", "label", "aliases", "description"] as const;
const DROPPED = ["uri", "weight", "annotation", "a new field"] as const;
const UNSTORABLE = ["\0", "\ud83d", "\udc09", "\udc09\ud83d", "a\0"] as const;
const STORABLE = ["\\u0000", "\u{1f409}", "\ufffd", "\\ud83d", '"\\'] as const;
type Text = { field: (typeof KEPT)[number] | (typeof DROPPED)[number]; text: string };

interface Line {
  tag: number;
  capitals: boolean;
  label: string;
  cards: number[];
  text?: Text;
  broken?: "a field" | "the JSON";
}

const good = (tag: number, changes: Partial<Line> = {}): Line => ({
  tag,
  capitals: false,
  label: "one",
  cards: [0, 1],
  ...changes,
});

const cards = fc.uniqueArray(fc.nat(4), { maxLength: 3 });
const line: fc.Arbitrary<Line> = fc.record(
  {
    tag: fc.nat(TAGS - 1),
    capitals: fc.boolean(),
    label: fc.constantFrom("one", "two"),
    cards,
    text: fc.record({
      field: fc.constantFrom(...KEPT, ...DROPPED),
      text: fc.constantFrom(...UNSTORABLE, ...STORABLE),
    }),
    broken: fc.constantFrom("a field", "a field", "a field", "the JSON"),
  },
  { requiredKeys: ["tag", "capitals", "label", "cards"] },
);
// Half the optional flaws are taken away again, so most lines are good.
const lineOrGood = fc
  .tuple(line, fc.nat(2), fc.nat(3))
  .map(([{ text, broken, ...rest }, keepText, keepBroken]): Line => ({
    ...rest,
    ...(text && keepText === 0 && { text }),
    ...(broken && keepBroken === 0 && { broken }),
  }));

// A file of a few lines, some past or just at the 10 odd ones a run allows.
const file = fc
  .tuple(
    fc.array(lineOrGood, { minLength: 1, maxLength: 12 }),
    fc.constantFrom(0, 0, 0, 0, 0, 0, 7, 8, 9, 10, 11),
  )
  .map(([lines, unreadable]): Line[] => [
    ...lines,
    ...Array.from({ length: unreadable }, () => good(0, { broken: "the JSON" })),
  ]);

function written(kind: TagKind, { tag, capitals, label, cards: tagged, text, broken }: Line) {
  const id = capitals ? tagId(tag).toUpperCase() : tagId(tag);
  const inField = (field: Text["field"], otherwise?: string) =>
    text?.field === field ? text.text : otherwise;
  const json = JSON.stringify({
    object: "tag",
    id,
    slug: broken === "a field" ? "" : inField("slug", `tag-${tag}`),
    label: inField("label", label),
    type: LINE_TYPE[kind],
    uri: inField("uri"),
    description: inField("description"),
    "a new field": inField("a new field"),
    aliases: ["plain", inField("aliases")].filter((alias) => alias !== undefined),
    taggings: tagged.map((n) => ({
      [CARD_FIELD[kind]]: cardId(n),
      weight: inField("weight", "median"),
      annotation: inField("annotation"),
    })),
  });
  return broken === "the JSON" ? json.slice(0, -1) : json;
}

const isGood = ({ text, broken }: Line) =>
  !broken &&
  !(
    text &&
    (KEPT as readonly string[]).includes(text.field) &&
    (UNSTORABLE as readonly string[]).includes(text.text)
  );

// What a file's lines come to, worked out one tag at a time, so with no order of lines.
function readingOf(lines: Line[]) {
  const applied = new Map<number, Line>();
  const kept = new Set<number>();
  const good = new Set<number>();
  let odd = lines.filter((each) => !isGood(each)).length;
  for (let tag = 0; tag < TAGS; tag++) {
    const showing = lines.filter((each) => each.tag === tag && each.broken !== "the JSON");
    const goodLines = showing.filter(isGood);
    if (goodLines.length > 0) good.add(tag);
    odd += Math.max(0, goodLines.length - 1);
    if (showing.length === 1 && goodLines.length === 1) applied.set(tag, showing[0]!);
    else if (showing.length > 0) kept.add(tag);
  }
  return { applied, kept, good, odd };
}

describe("the counts of a tag file's reading", () => {
  let folder: string;
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "lcb-tag-lines-"));
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  it("cover only the tags one good line shows, whatever the order of the lines and the case of their IDs", async () => {
    const path = join(folder, "tags.jsonl.gz");
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<TagKind>("function", "art"), file, async (kind, lines) => {
        await writeFile(path, gzipSync(lines.map((each) => written(kind, each)).join("\n")));
        const tally = new TagTally();
        const { applied, good: goodTags, odd } = readingOf(lines);
        const reading = (async () => {
          for await (const tag of readTags(kind, path, tally)) void tag;
        })();
        if (odd > 10 || goodTags.size === 0) {
          const why = odd > 10 ? "more than 10 odd records" : "holds no tags";
          await expect(reading).rejects.toThrow(why);
          return;
        }
        await reading;
        expect(tally.summary()).toMatchObject({
          lines: lines.length,
          tags: applied.size,
          taggings: [...applied.values()].reduce((sum, each) => sum + each.cards.length, 0),
        });
        expect(tally.oddRecords).toHaveLength(odd);
      }),
      {
        ...runs(100),
        examples: [
          // The same tag twice, then once more, beside another.
          ["function", [good(0), good(0), good(1)]],
          ["function", [good(0), good(0), good(0), good(1)]],
          // An odd line before and after a good one, with its ID in capitals.
          ["art", [good(0, { broken: "a field" }), good(0), good(1)]],
          ["art", [good(0), good(0, { broken: "a field", capitals: true }), good(1)]],
          ["function", [good(0, { text: { field: "label", text: "\0" } }), good(1)]],
          ["function", [good(0, { text: { field: "annotation", text: "\0" } })]],
        ],
      },
    );
  });
});

interface Stored {
  kind: TagKind;
  label: string;
  cards: number[];
}
type TagState = Map<number, Stored>;

const storedTags = fc
  .array(
    fc.option(
      fc.record<Stored>({
        kind: fc.constantFrom("function", "art"),
        label: fc.constantFrom("stored", "one"),
        cards,
      }),
      { freq: 3 },
    ),
    { minLength: TAGS, maxLength: TAGS },
  )
  .map((each): TagState => new Map(each.flatMap((tag, n) => (tag ? [[n, tag]] : []))));

// The state after one kind's file, or undefined when the run fails and changes nothing.
function afterFile(state: TagState, kind: TagKind, lines: Line[]): TagState | undefined {
  const { applied, kept, good: goodTags, odd } = readingOf(lines);
  const isOther = (tag: number) => state.has(tag) && state.get(tag)!.kind !== kind;
  const others = [...goodTags].filter(isOther);
  if (goodTags.size === 0 || odd + others.length > 10) return undefined;
  const next: TagState = new Map();
  for (let tag = 0; tag < TAGS; tag++) {
    const now = state.get(tag);
    const read = applied.get(tag);
    if (isOther(tag) || kept.has(tag)) {
      if (now) next.set(tag, now);
    } else if (read) {
      const label = read.text?.field === "label" ? read.text.text : read.label;
      next.set(tag, { kind, label, cards: read.cards });
    }
  }
  return next;
}

const shown = (state: TagState) =>
  [...state]
    .sort(([a], [b]) => a - b)
    .map(([tag, { kind, label, cards: tagged }]) => {
      const ids = tagged.toSorted().map(cardId);
      const none: string[] = [];
      return {
        id: tagId(tag),
        kind,
        label,
        cards: kind === "function" ? ids : none,
        pictures: kind === "art" ? ids : none,
      };
    });

const storedNow = () =>
  database.rows(sql`
    SELECT id, kind, label,
      ARRAY(SELECT oracle_id::text FROM tagging
            WHERE tag_id = tag.id AND oracle_id IS NOT NULL ORDER BY 1) AS cards,
      ARRAY(SELECT illustration_id::text FROM tagging
            WHERE tag_id = tag.id AND illustration_id IS NOT NULL ORDER BY 1) AS pictures
    FROM tag ORDER BY id`);

async function store(state: TagState) {
  await resetTags(database);
  const tags = [...state].map(([tag, each]) => ({
    ...each,
    id: tagId(tag),
    cards: each.cards.map(cardId),
  }));
  const json = JSON.stringify(tags);
  await database.rows(sql`
    INSERT INTO tag (id, kind, slug, label, aliases, parent_ids, child_ids)
    SELECT id, kind, label, label, '{}', '{}', '{}'
    FROM jsonb_to_recordset(${json}::text::jsonb) AS t (id uuid, kind text, label text)`);
  await database.rows(sql`
    INSERT INTO tagging (tag_id, oracle_id, illustration_id)
    SELECT id, CASE WHEN kind = 'function' THEN card::uuid END,
      CASE WHEN kind = 'art' THEN card::uuid END
    FROM jsonb_to_recordset(${json}::text::jsonb) AS t (id uuid, kind text, cards jsonb),
      jsonb_array_elements_text(cards) AS card`);
}

function runFile(
  kind: TagKind,
  lines: Line[],
  db = database.db as Parameters<typeof importTagFile>[0]["db"],
) {
  const fake = fakeScryfallTags({
    [kind === "function" ? "oracle_tags" : "art_tags"]: lines.map((each) => written(kind, each)),
  });
  const client = createHttpClient({ fetch: fake.fetch, sleep: async () => {} });
  // The brake has laws of its own, and these files are small.
  return importTagFile({ kind, db, client, allowMissing: true });
}

const stateOf = (...tags: [number, Stored][]): TagState => new Map(tags);

describe("a tag file's import", () => {
  it("applies the tags one good line shows, keeps the others it shows as stored, and never touches the other kind", async () => {
    await fc.assert(
      fc.asyncProperty(
        storedTags,
        fc.constantFrom<TagKind>("function", "art"),
        file,
        async (state, kind, lines) => {
          await store(state);
          const outcome = await runFile(kind, lines);
          const next = afterFile(state, kind, lines);
          expect(outcome.status).toBe(next ? "succeeded" : "failed");
          expect(await storedNow()).toEqual(shown(next ?? state));
          if (outcome.status !== "succeeded") return;
          // The counts are of what was applied, so they leave out the other kind's too.
          const applied = [...readingOf(lines).applied].filter(
            ([tag]) => (state.get(tag)?.kind ?? kind) === kind,
          );
          expect(outcome.counts).toMatchObject({
            tags: applied.length,
            taggings: applied.reduce((sum, [, each]) => sum + each.cards.length, 0),
          });
        },
      ),
      {
        ...runs(13),
        examples: [
          [
            stateOf([0, { kind: "function", label: "stored", cards: [2] }]),
            "function",
            [good(0), good(0, { label: "two" }), good(1)],
          ],
          [
            stateOf([0, { kind: "function", label: "stored", cards: [2] }]),
            "art",
            [good(0), good(1)],
          ],
        ],
      },
    );
  });
});

describe.runIf(hasRealPostgres)("the function and art tag files saving at the same moment", () => {
  // Few tags and good lines, so the files often share a tag.
  const goodLines = fc.uniqueArray(
    fc.record({ tag: fc.nat(3), label: fc.constantFrom("one", "two"), cards }),
    { minLength: 1, maxLength: 4, selector: ({ tag }) => tag },
  );

  it("end as if one had loaded after the other, wherever the second starts", async () => {
    await fc.assert(
      fc.asyncProperty(
        storedTags,
        fc.constantFrom<TagKind>("function", "art"),
        goodLines,
        goodLines,
        fc.nat(13),
        async (state, kind, first, second, startsBefore) => {
          await store(state);
          const otherKind = kind === "function" ? "art" : "function";
          const lines = [first, second].map((each) => each.map((tag) => good(tag.tag, tag)));
          let other: ReturnType<typeof runFile> | undefined;
          const paused = watchingSave(async (_, place, ask) => {
            if (place !== startsBefore) return;
            let settled = false;
            other = runFile(otherKind, lines[1]!).finally(() => {
              settled = true;
            });
            const waits = sql`SELECT FROM pg_locks
              WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
            while (!settled && (await ask(waits)).length === 0) await delay(1);
          });
          const outcome = await runFile(kind, lines[0]!, paused);
          other ??= runFile(otherKind, lines[1]!);
          expect([outcome.status, (await other).status]).toEqual(["succeeded", "succeeded"]);

          const inTurn = (...files: [TagKind, Line[]][]) =>
            shown(files.reduce((now, [each, its]) => afterFile(now, each, its)!, state));
          expect([
            inTurn([kind, lines[0]!], [otherKind, lines[1]!]),
            inTurn([otherKind, lines[1]!], [kind, lines[0]!]),
          ]).toContainEqual(await storedNow());
        },
      ),
      // One new tag in both files, as the first file's save works its way to it.
      {
        ...runs(9),
        examples: [1, 2, 3].map((startsBefore) => [
          stateOf(),
          "function",
          [{ tag: 0, label: "one", cards: [0] }],
          [{ tag: 0, label: "two", cards: [0] }],
          startsBefore,
        ]),
      },
    );
  });
});
