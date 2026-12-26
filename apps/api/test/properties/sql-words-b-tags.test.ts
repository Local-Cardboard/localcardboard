import { sql, type SQL } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rows, type Db } from "@/db/query";
import { prepareSqlSearch } from "@/db/search/engine";
import type { TagKind } from "@/lib/scryfall/shapes";
import { hasRealPostgres } from "../db";
import { loadPrintings } from "../search-fixtures";
import { syntheticId } from "../scryfall-fixtures";
import { runs } from "./runs";
import {
  artIdOf,
  found,
  insertPrintings,
  onPostgres,
  oracleIdOf,
  printing,
  searchEngines,
  undone,
  type Fields,
  type Found,
} from "./sql-words-b";

interface MadeTag {
  id: string;
  kind: TagKind;
  names: [slug: string, label: string, ...aliases: string[]];
  // Its narrower tags, by place in the list. They can share one, and go round in a loop.
  children: string[];
  // The cards a function tag tags, and the pictures an art tag does.
  tagged: number[];
}

interface Made {
  n: number;
  // Null for two cards on one printing, which has no oracle ID.
  card: number | null;
  pictures: number[];
}

// The same every run, so one daemon answers for them all.
const drawn = <T>(arbitrary: fc.Arbitrary<T>, count: number) =>
  fc.sample(arbitrary, { numRuns: count, seed: 2 });

const CARDS = 14;
const PICTURES = 30;
const PRINTINGS: Made[] = drawn(
  fc.record({
    card: fc.oneof({ weight: 12, arbitrary: fc.nat(CARDS - 1) }, fc.constant(null)),
    // A picture on the back only, both sides alike, one side, or none.
    pictures: fc.array(fc.nat(PICTURES - 1), { maxLength: 2 }),
  }),
  70,
).map((each, k) => ({ ...each, n: 1 + k }));

const NAMES = [
  "dog",
  "Hot Dog",
  "cat",
  "removal",
  "burn",
  "flash-back",
  "ninjútsu",
  "忍術",
  "modal 1/3",
];
const TAGS_A_KIND = 16;
const TAGS: MadeTag[] = (["function", "art"] as const).flatMap((kind, k) => {
  const idOf = (place: number) => syntheticId(0x5_0000 + 100 * k + place);
  return drawn(
    fc.record({
      name: fc.constantFrom(...NAMES),
      alias: fc.option(fc.constantFrom(...NAMES), { nil: undefined }),
      children: fc.uniqueArray(fc.nat(TAGS_A_KIND - 1), { maxLength: 2 }),
      tagged: fc.uniqueArray(fc.nat((kind === "art" ? PICTURES : CARDS) - 1), { maxLength: 3 }),
    }),
    TAGS_A_KIND,
  ).map(({ name, alias, children, tagged }, place) => ({
    ...{ id: idOf(place), kind, children: children.map(idOf), tagged },
    // Half share a name, and every tag has one of its own.
    names: [`${kind}-${place}`, place % 2 === 0 ? name : `Tag ${place}`, ...(alias ? [alias] : [])],
  }));
});

const stored = ({ n, card, pictures }: Made): Fields => {
  const own = card === null ? undefined : oracleIdOf(card);
  const [front, back] = pictures.map(artIdOf);
  if (card !== null && back === undefined) {
    return printing(n, { oracle_id: own, illustration_id: front });
  }
  return printing(n, {
    ...{ oracle_id: own, layout: card === null ? "reversible_card" : "transform" },
    card_faces: [front, back].map((illustration_id, k) => ({
      ...{ name: `Card ${n}`, type_line: "Creature", oracle_text: "", colors: [], cmc: 1 },
      ...{ illustration_id, oracle_id: own ?? oracleIdOf(9_000 + k) },
    })),
  });
};

const uuids = (ids: readonly string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

const engines = searchEngines("test/properties/sql-words-b-tags.test.ts", async (database) => {
  const { db } = database;
  const set = { id: syntheticId(0x3_0000), code: "one", name: "Set One", set_type: "expansion" };
  const icon = "https://svgs.scryfall.io/sets/default.svg";
  const data = JSON.stringify({ ...set, digital: false, icon_svg_uri: icon });
  await db.execute(sql`INSERT INTO card_set (data) VALUES (${data}::text::jsonb)`);
  await insertPrintings(db, PRINTINGS.map(stored));
  await loadPrintings(database, []);
  for (const { id, kind, names, children, tagged } of TAGS) {
    const [slug, label, ...aliases] = names;
    const list = JSON.stringify(aliases);
    const under = uuids(children);
    await db.execute(sql`INSERT INTO tag (id, kind, slug, label, aliases, parent_ids, child_ids)
      VALUES (${id}::uuid, ${kind}, ${slug}, ${label},
        ARRAY(SELECT jsonb_array_elements_text(${list}::text::jsonb)), '{}', ${under})`);
    const column = sql.identifier(kind === "art" ? "illustration_id" : "oracle_id");
    const ids = uuids(tagged.map(kind === "art" ? artIdOf : oracleIdOf));
    await db.execute(sql`INSERT INTO tagging (tag_id, ${column})
      SELECT ${id}::uuid, unnest(${ids})`);
  }
});

const letters = (name: string) =>
  name
    .normalize("NFD")
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{Nd}]/gu, "");

// What a tag word finds, by walking the tree plainly.
function finds(kind: TagKind, value: string, hidden: ReadonlySet<string>): Found {
  const holding = TAGS.filter(
    (tag) => tag.kind === kind && tag.names.some((name) => letters(name) === letters(value)),
  );
  const word = kind;
  if (holding.length === 0) {
    const reason = `no ${word} tag is named "${value}"`;
    return { printings: "all-ignored", warnings: [reason] };
  }
  const shown = holding.filter(({ id }) => !hidden.has(id));
  if (shown.length === 0) {
    return { printings: "all-ignored", warnings: [`the ${word} tag "${value}" is hidden`] };
  }
  // A hidden tag's own taggings are left out, and those of the tags under it count.
  const reached = new Set<MadeTag>();
  const visit = (tag: MadeTag) => {
    if (reached.has(tag)) return;
    reached.add(tag);
    for (const child of tag.children) visit(TAGS.find(({ id }) => id === child)!);
  };
  shown.forEach(visit);
  const tagged = new Set(
    [...reached].filter(({ id }) => !hidden.has(id)).flatMap((tag) => tag.tagged),
  );
  const has = ({ card, pictures }: Made) =>
    kind === "art"
      ? pictures.some((picture) => tagged.has(picture))
      : card !== null && tagged.has(card);
  return found(PRINTINGS.filter(has).map(({ n }) => n));
}

const WORDS = {
  art: ["art", "atag", "arttag"],
  function: ["function", "otag", "oracletag"],
};
const terms = fc.constantFrom<TagKind>("art", "art", "function").chain((kind) =>
  fc.record({
    kind: fc.constant(kind),
    word: fc.constantFrom(...WORDS[kind]),
    value: fc
      .tuple(
        fc.constantFrom(
          ...TAGS.filter((tag) => tag.kind === kind).flatMap(({ names }) => names),
          "zzz",
        ),
        fc.constantFrom("as written", "capitals", "hyphens"),
      )
      .map(([name, how]) => {
        if (how === "capitals") return name.toUpperCase();
        return how === "hyphens" ? name.replaceAll(" ", "-") : name;
      }),
  }),
);
const known = terms.filter(({ value }) => value.toLowerCase() !== "zzz");
type Term = typeof terms extends fc.Arbitrary<infer T> ? T : never;

// A search reads a small tag's cards or pictures into an array and any other's into a hashed
// list (tags.ts). A negated term always takes the hashed list, so each term tries both.
const bothWays = ({ word, value }: Term) => [`${word}:"${value}"`, `-${word}:"${value}"`];

interface PlanNode {
  "Node Type": string;
  "Parent Relationship"?: string;
  "Relation Name"?: string;
  "CTE Name"?: string;
  "Actual Loops"?: number;
  "Actual Rows"?: number;
  Plans?: PlanNode[];
}

const nodesOf = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(nodesOf)];

async function planOf(db: Db, how: SQL, text: string): Promise<PlanNode[]> {
  const search = await prepareSqlSearch((query) => query(db), text, { hiddenTags: [] });
  if (!search.ok) throw new Error(search.message);
  const [explained] = await rows<{ "QUERY PLAN": [{ Plan: PlanNode }] }>(
    db,
    sql`EXPLAIN (${how}, FORMAT JSON) SELECT scryfall_id FROM card_printing WHERE ${search.printing}`,
  );
  return nodesOf(explained!["QUERY PLAN"][0].Plan);
}

describe("art: and function:", () => {
  it("find the printings with a tag of that name or one under it, each hidden tag's own taggings left out", async () => {
    const hiddenTags = fc.uniqueArray(fc.constantFrom(...TAGS.map(({ id }) => id)), {
      maxLength: 8,
    });
    let several = 0;
    const everyNumber = PRINTINGS.map(({ n }) => n);
    await fc.assert(
      fc.asyncProperty(
        fc.array(terms, { minLength: 8, maxLength: 8 }),
        hiddenTags,
        async (batch, hidden) => {
          await engines.expectFound(
            batch.flatMap(({ kind, word, value }): [string, Found][] => {
              const its = finds(kind, value, new Set(hidden));
              if (typeof its.printings === "string") return [[`${word}:"${value}"`, its]];
              const { printings } = its;
              if (printings.length > 5) several += 1;
              const others = everyNumber.filter((n) => !printings.includes(n));
              return [
                [`${word}:"${value}"`, its],
                [`-${word}:"${value}"`, found(others)],
              ];
            }),
            { hiddenTags: hidden },
          );
        },
      ),
      runs(8),
    );
    expect(several).toBeGreaterThan(runs(8).numRuns);
  });

  it("read card_printing once, as the same search without them does (#895)", async () => {
    await fc.assert(
      fc.asyncProperty(known, async (term) => {
        for (const text of bothWays(term)) {
          const plan = await planOf(engines.db, sql`COSTS off`, text);
          const scans = plan.filter((node) => node["Relation Name"] === "card_printing");
          expect(scans, text).toHaveLength(1);
        }
      }),
      runs(30),
    );
  });

  // With no statistics on the tags, just after a restore or a first tag import, Postgres
  // expected too many tagged cards to hash. It read the whole list again for every printing
  // and ran past the time limit.
  it.runIf(hasRealPostgres)(
    "read what the tags tag once, not once a printing, when Postgres has no statistics on them (LCB-343)",
    async () => {
      await undone(engines.db, async (tx) => {
        await tx.execute(sql`SET LOCAL work_mem = '64kB'`);
        for (const table of ["tag", "tagging"].map((name) => sql.identifier(name))) {
          await tx.execute(
            sql`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING INDEXES) ON COMMIT DROP`,
          );
        }
        await tx.execute(sql`INSERT INTO tag TABLE public.tag`);
        // Each tag tags more cards or pictures, none of them on a printing here.
        await tx.execute(sql`INSERT INTO tagging TABLE public.tagging
          UNION ALL SELECT id, CASE WHEN kind = 'function' THEN gen_random_uuid() END,
            CASE WHEN kind = 'art' THEN gen_random_uuid() END
          FROM public.tag CROSS JOIN generate_series(1, 1000)`);
        await tx.execute(
          sql`CREATE TEMP TABLE card_printing ON COMMIT DROP AS TABLE public.card_printing`,
        );
        await tx.execute(sql`INSERT INTO card_printing (content_warning, oracle_id, illustration_ids)
          SELECT false, gen_random_uuid(), ARRAY[gen_random_uuid()] FROM generate_series(1, 300)`);

        // The innermost subquery that reads the taggings, as art: also has one for a printing's
        // own pictures. The one inside it that finds the tags' IDs runs once in a bad plan too.
        const readsTaggings = (node: PlanNode) =>
          ["SubPlan", "InitPlan"].includes(node["Parent Relationship"] ?? "") &&
          nodesOf(node).some((each) => each["Relation Name"] === "tagging");
        await fc.assert(
          fc.asyncProperty(known, async (term) => {
            for (const text of bothWays(term)) {
              const plan = await planOf(tx, sql`ANALYZE, TIMING off, SUMMARY off`, text);
              const lists = plan.filter(
                (node) => readsTaggings(node) && !nodesOf(node).slice(1).some(readsTaggings),
              );
              expect(
                lists.map((node) => node["Actual Loops"]),
                text,
              ).toEqual([1]);
              // A list kept in a CTE is filled once, yet could still be read for each printing.
              const read = plan.map((node) => node["Actual Rows"]! * node["Actual Loops"]!);
              expect(Math.max(...read), text).toBeLessThan(40_000);
            }
            const [answer] = await onPostgres(tx, [`${term.word}:"${term.value}"`]);
            expect(answer).toEqual(finds(term.kind, term.value, new Set()));
          }),
          runs(12),
        );
      });
    },
  );
});
