import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { readsBefore } from "@/db/query";
import { prepareSqlSearch, search } from "@/db/search/engine";
import { ART_GIN_MAX_TAGGINGS } from "@/db/search/tags";
import { type TagKind } from "@/lib/scryfall/shapes";
import { hasRealPostgres } from "./db";
import {
  cardNames,
  database,
  everyPrinting,
  expectIgnored,
  expectNameSearch,
  find,
  names,
  placeAfter,
  searchData,
} from "./search-data";
import { searchLines, testTags } from "./search-fixtures";

// A function tag found by slug reaches every printing through the card's oracle ID
// (#117). The test tag tree is testTags.

searchData({ printings: searchLines, tags: testTags, control: "Wasteland" });

it.runIf(hasRealPostgres)(
  "finishes art and function searches without tag statistics",
  { timeout: 15_000 },
  async () => {
    await database.db.transaction(async (tx) => {
      // Keep the tag indexes but start without statistics. With less work_mem the old
      // query scans the taggings for each printing even on this smaller set (LCB-343).
      await tx.execute(sql`SET LOCAL work_mem = '64kB'`);
      await tx.execute(
        sql`CREATE TEMP TABLE tag (LIKE public.tag INCLUDING INDEXES) ON COMMIT DROP`,
      );
      await tx.execute(sql`INSERT INTO tag TABLE public.tag`);
      await tx.execute(
        sql`CREATE TEMP TABLE tagging (LIKE public.tagging INCLUDING INDEXES) ON COMMIT DROP`,
      );
      // Both tags named burn get more IDs. None belongs to a printing in this set.
      await tx.execute(sql`INSERT INTO tagging TABLE public.tagging
      UNION ALL SELECT id, CASE WHEN kind = 'function' THEN gen_random_uuid() END,
        CASE WHEN kind = 'art' THEN gen_random_uuid() END
      FROM tag CROSS JOIN generate_series(1, 8000) WHERE slug = 'burn'`);
      await tx.execute(
        sql`CREATE TEMP TABLE card_printing ON COMMIT DROP AS TABLE public.card_printing`,
      );
      await tx.execute(sql`INSERT INTO card_printing (content_warning, oracle_id, illustration_ids)
      SELECT false, gen_random_uuid(), ARRAY[gen_random_uuid()] FROM generate_series(1, 32000)`);
      for (const [text, total] of Object.entries({ "art:burn": 1, "function:burn": 4 })) {
        const result = await search(tx, { text, includeUnstocked: true });
        expect.soft(result.ok ? result.total : result.refusal, text).toBe(total);
      }
    });
  },
);

describe("otag", () => {
  it("finds the cards a function tag tags, on every printing", async () => {
    expect(await names("otag:burn")).toEqual([
      "Firebolt",
      "Fire // Ice",
      "Lightning Bolt",
      "Shock",
    ]);
    expect(await everyPrinting("otag:burn")).toEqual([
      "Fire // Ice dmr 215",
      "Firebolt mh1 122",
      "Lightning Bolt lea 161",
      "Lightning Bolt m11 149",
      "Shock m21 159",
    ]);
  });

  it("is function: and oracletag: too, with : or =", async () => {
    for (const text of ["function:burn", "oracletag:burn", "otag=burn", "OTAG:burn"]) {
      expect(await names(text), text).toEqual([
        "Firebolt",
        "Fire // Ice",
        "Lightning Bolt",
        "Shock",
      ]);
    }
  });

  it("finds only the tags it names, not the art tag of that slug", async () => {
    // Boltwing Marauder is tagged art:burn.
    expect(await names("otag:burn")).not.toContain("Boltwing Marauder");
  });

  it("ignores a tag name we don't have, with a warning", async () => {
    await expectIgnored("otag:zzz-no-such-tag", 'no function tag is named "zzz-no-such-tag"');
    await expectIgnored("otag:mammal", 'no function tag is named "mammal"');
  });

  it("ignores a tag name holding a control character, as a name we don't have", async () => {
    await expectIgnored("otag:bu\x01rn", 'no function tag is named "bu\x01rn"');
    await expectIgnored("art:squ\x01irrel", 'no art tag is named "squ\x01irrel"');
  });

  it("finds nothing for a tag with no taggings, with no warning", async () => {
    const result = await find("otag:typal-eye");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("finds every other card with a minus sign", async () => {
    const every = await names("-is:contentwarning");
    const burn = ["Firebolt", "Fire // Ice", "Lightning Bolt", "Shock"];
    expect(await names("-otag:burn")).toEqual(every.filter((name) => !burn.includes(name)));
    expect(await names("-otag:typal-eye")).toEqual(every);
  });

  it("takes no other comparison and no pattern", async () => {
    await expectNameSearch("otag!=burn", "otag=burn");
    await expectIgnored("otag:/burn/", "function: takes no pattern");
  });
});

// Tag names (#120): a tag is found by its slug, label or any alias, compared after
// lower-casing, dropping accents and removing everything but letters and digits.
describe("tag names", () => {
  it("finds a tag by its slug, label or alias, without capitals, accents or punctuation", async () => {
    for (const text of ["otag:charm", 'otag:"modal-1/3"', "otag:modal13", "otag:CHARM"]) {
      expect(await names(text), text).toEqual(["Fire // Ice"]);
    }
    for (const text of [
      ...["otag:ninjutsu-matters", 'otag:"ninjútsu matters"', "otag:NinjutsuMatters"],
      ...["otag:ninjutsu_matters", "otag:忍術"],
    ]) {
      expect(await names(text), text).toEqual(["Agents of HYDRA"]);
    }
  });

  it("finds a tag by its label or alias, with its child tags", async () => {
    for (const text of [
      'otag:"sacrifice matters"',
      "otag:SacrificeMatters",
      'otag:"thank you for your sacrifice"',
      "otag:synergy_sacrifice",
    ]) {
      expect(await names(text), text).toEqual(["Westvale Abbey // Ormendahl, Profane Prince"]);
    }
  });

  it("matches the whole name, not part of it", async () => {
    await expectIgnored("otag:charms", 'no function tag is named "charms"');
    await expectIgnored("otag:modal", 'no function tag is named "modal"');
    await expectIgnored('otag:"-"', 'no function tag is named "-"');
  });

  it("finds no art tag by its name", async () => {
    await expectIgnored("otag:doppelganger", 'no function tag is named "doppelganger"');
    await expectIgnored("otag:doppelgänger", 'no function tag is named "doppelgänger"');
    await expectIgnored("otag:絶対領域", 'no function tag is named "絶対領域"');
    await expectIgnored("otag:chipmunk", 'no function tag is named "chipmunk"');
  });
});

// Child tags (#119): searching a tag finds
// the cards of every tag under it too, down to the deepest level. Taggings keep no
// weight or annotation (import-tags.test.ts), so neither changes results.
describe("otag with child tags", () => {
  it("finds the cards of the tags under it, down to the deepest level", async () => {
    expect(await names("otag:removal")).toEqual([
      "Abrupt Decay",
      "Firebolt",
      "Fire // Ice",
      "Lightning Bolt",
      "Shock",
    ]);
    expect(await names("otag:flashback-burn")).toEqual(["Firebolt"]);
  });

  it("finds its children's cards for a tag with no taggings of its own", async () => {
    expect(await names("otag:sacrifice-matters")).toEqual([
      "Westvale Abbey // Ormendahl, Profane Prince",
    ]);
  });

  it("counts a card once when two paths reach its tag", async () => {
    expect(await everyPrinting("otag:two-paths")).toEqual(["Shock m21 159"]);
  });

  it("finishes on a loop in the tag tree", async () => {
    // Scryfall's files hold no loops (research note §4), but a bad night's file must
    // not hang the search.
    expect(await names("otag:loop-a")).toEqual(["Aether Vial", "Azorius Signet"]);
    expect(await names("otag:loop-b")).toEqual(["Aether Vial", "Azorius Signet"]);
  });
});

// Art tags (#118): a tag found by its slug finds the printings whose
// artwork it tags, through their illustration IDs, on any face, so only the
// printings with that picture.
describe("art", () => {
  it("finds the printings whose picture an art tag tags", async () => {
    expect(await everyPrinting("art:squirrel")).toEqual(["Sprouting Thrinax mm3 189"]);
    // Lightning Bolt's lea picture is tagged, and its m11 one isn't.
    expect(await everyPrinting("art:lightning-bolt-art")).toEqual(["Lightning Bolt lea 161"]);
  });

  it("finds a two-faced printing through its back face's picture", async () => {
    // Only Ulvenwald Abomination's picture is tagged; Sprouting Thrinax is a squirrel,
    // under mammal.
    expect(await names("art:mammal")).toEqual([
      "Sprouting Thrinax",
      "Ulvenwald Captive // Ulvenwald Abomination",
    ]);
  });

  it("finds the pictures of the tags under it", async () => {
    expect(await names("art:animal")).toEqual([
      "Sprouting Thrinax",
      "Ulvenwald Captive // Ulvenwald Abomination",
    ]);
  });

  it("is atag: and arttag: too, with : or =", async () => {
    for (const text of ["atag:squirrel", "arttag:squirrel", "art=squirrel", "ART:squirrel"]) {
      expect(await names(text), text).toEqual(["Sprouting Thrinax"]);
    }
  });

  it("finds only the art tags it names, not the function tag of that slug", async () => {
    expect(await names("art:burn")).toEqual(["Boltwing Marauder"]);
  });

  it("ignores a tag name we don't have, with a warning", async () => {
    await expectIgnored("art:zzz-no-such-tag", 'no art tag is named "zzz-no-such-tag"');
    await expectIgnored("art:removal", 'no art tag is named "removal"');
  });

  it("finds nothing for a tag with no taggings, with no warning", async () => {
    const result = await find("art:zircon");
    expect(result.cards).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("finds every other printing with a minus sign", async () => {
    const every = await names("-is:contentwarning");
    expect(await names("-art:squirrel")).toEqual(
      every.filter((name) => name !== "Sprouting Thrinax"),
    );
    expect(await names("-art:zircon")).toEqual(every);
    // Lightning Bolt's m11 printing has another picture. (Emeritus of Conflict has a
    // face named Lightning Bolt.)
    expect(await everyPrinting('-art:lightning-bolt-art !"Lightning Bolt"')).toEqual([
      "Emeritus of Conflict // Lightning Bolt sos 113",
      "Lightning Bolt m11 149",
    ]);
  });

  it("takes no other comparison and no pattern", async () => {
    await expectNameSearch("art!=squirrel", "art=squirrel");
    await expectIgnored("art:/squirrel/", "art: takes no pattern");
  });
});

// Art tag names (#120, searched with art: once #118 built it): as for otag:, a tag is
// found by its slug, label or alias, squashed.
describe("art tag names", () => {
  it("finds a tag by an alias with an apostrophe, however it is spelled", async () => {
    for (const text of [
      ...[`art:"kolaghan's clan"`, "art:kolaghans-clan", "art:kolaghan-s-clan"],
      ...["art:kolaghanclan", "art:kolaghan-clan"],
    ]) {
      expect(await names(text), text).toEqual(["Boltwing Marauder"]);
    }
  });

  it("finds a tag by its accented label, with or without the accent", async () => {
    for (const text of ["art:doppelganger", "art:doppelgänger", "art:Doppel-Ganger"]) {
      expect(await names(text), text).toEqual(["Glint-Eye Nephilim"]);
    }
  });

  it("finds a tag by an alias in another alphabet", async () => {
    expect(await names("art:絶対領域")).toEqual(["Agent Venom"]);
  });

  it("finds an alias's tag with its child tags", async () => {
    expect(await names("art:chipmunk")).toEqual(["Sprouting Thrinax"]);
  });

  it("finds both tags whose names squash the same", async () => {
    for (const text of ["art:sundial", "art:sun-dial"]) {
      expect(await names(text), text).toEqual(["Aether Vial", "Azorius Signet"]);
    }
  });

  it("ignores a function tag's name, with a warning", async () => {
    await expectIgnored("art:charm", 'no art tag is named "charm"');
    await expectIgnored('art:"modal-1/3"', 'no art tag is named "modal-1/3"');
  });
});

// Hidden tags (#122): a tag listed by ID in data/hidden-tags.json is
// switched off. The search takes the list beside the text, so these tests hide fixture
// tags without that file, which starts empty (hidden-tag-file.test.ts).
describe("hidden tags", () => {
  const tagId = (kind: TagKind, slug: string) => {
    const found = testTags.find((tag) => tag.kind === kind && tag.slug === slug);
    if (!found) throw new Error(`no ${kind} test tag ${slug}`);
    return found.id;
  };
  const findHiding = async (text: string, hiddenTags: string[]) => {
    const result = await search(database.db, { text: `${text} include:unstocked`, hiddenTags });
    if (!result.ok) throw new Error(`${text}: refused (${result.message})`);
    return result;
  };
  const namesHiding = async (text: string, hiddenTags: string[]) =>
    (await findHiding(text, hiddenTags)).cards.map((card) => card.name);

  it("ignores a hidden tag with a warning, and runs the rest of the search", async () => {
    const hidden = [
      { text: "art:mammal", id: tagId("art", "mammal"), reason: 'the art tag "mammal" is hidden' },
      {
        text: "otag:burn",
        id: tagId("function", "burn"),
        reason: 'the function tag "burn" is hidden',
      },
    ];
    for (const { text, id, reason } of hidden) {
      const result = await findHiding(`!"Wasteland" ${text}`, [id]);
      expect(cardNames(result), text).toEqual(["Wasteland"]);
      const span = placeAfter('!"Wasteland" ', text);
      expect(result.warnings, text).toEqual([{ text, kind: "unknown", reason, span }]);
    }
  });

  it("hides a tag by every name, and only that tag, not one of the other kind", async () => {
    const chipmunk = await findHiding('!"Wasteland" art:chipmunk', [tagId("art", "squirrel")]);
    expect(chipmunk.warnings).toEqual([
      {
        text: "art:chipmunk",
        kind: "unknown",
        reason: 'the art tag "chipmunk" is hidden',
        span: { start: 13, end: 25 },
      },
    ]);
    expect(await namesHiding("otag:burn", [tagId("art", "burn")])).toContain("Shock");
  });

  it("drops a hidden child tag's own cards, but still reaches the tags under it", async () => {
    // mammal tags Ulvenwald Abomination's picture; squirrel, under it, Sprouting Thrinax's.
    const mammal = [tagId("art", "mammal")];
    expect(await namesHiding("art:animal", mammal)).toEqual(["Sprouting Thrinax"]);
    expect(await namesHiding("art:squirrel", mammal)).toEqual(["Sprouting Thrinax"]);
    expect((await findHiding("art:animal", mammal)).warnings).toEqual([]);
  });

  it("leaves out the hidden tags of a shared name, warning only when all are hidden", async () => {
    const sundial = tagId("art", "sundial");
    for (const text of ["art:sundial", "art:sun-dial"]) {
      const result = await findHiding(text, [sundial]);
      expect(cardNames(result), text).toEqual(["Azorius Signet"]);
      expect(result.warnings, text).toEqual([]);
    }
    const both = await findHiding('!"Wasteland" art:sundial', [sundial, tagId("art", "sun-dial")]);
    expect(cardNames(both)).toEqual(["Wasteland"]);
    expect(both.warnings).toEqual([
      {
        text: "art:sundial",
        kind: "unknown",
        reason: 'the art tag "sundial" is hidden',
        span: { start: 13, end: 24 },
      },
    ]);
  });

  it("keeps a hidden child tag's cards with a minus sign", async () => {
    const every = await names("-is:contentwarning");
    expect(await namesHiding("-art:animal", [tagId("art", "mammal")])).toEqual(
      every.filter((name) => name !== "Sprouting Thrinax"),
    );
  });
});

describe("tag plan selection", () => {
  const dialect = new PgDialect();

  it("uses GIN && for narrow art: tags and falls back to EXISTS above the threshold", async () => {
    const read = readsBefore(database.db, performance.now() + 10_000);
    const narrow = await prepareSqlSearch(read, "art:squirrel", { hiddenTags: [] });
    if (!narrow.ok) throw new Error(narrow.message);
    expect(dialect.sqlToQuery(narrow.printing).sql).toContain("&& ARRAY(");

    const broad = await database.db.transaction(async (tx) => {
      await tx.execute(
        sql`CREATE TEMP TABLE tagging (LIKE public.tagging INCLUDING INDEXES) ON COMMIT DROP`,
      );
      await tx.execute(sql`INSERT INTO tagging TABLE public.tagging
        UNION ALL SELECT id, NULL, gen_random_uuid()
        FROM public.tag CROSS JOIN generate_series(1, ${ART_GIN_MAX_TAGGINGS + 1})
        WHERE kind = 'art' AND slug = 'squirrel'`);
      const txRead = readsBefore(tx, performance.now() + 10_000);
      const prepared = await prepareSqlSearch(txRead, "art:squirrel", { hiddenTags: [] });
      if (!prepared.ok) throw new Error(prepared.message);
      const found = await search(tx, { text: "art:squirrel include:unstocked" });
      if (!found.ok) throw new Error(found.message);
      return {
        sql: dialect.sqlToQuery(prepared.printing).sql,
        names: found.cards.map((card) => card.name),
      };
    });

    expect(broad.sql).not.toContain("&& ARRAY(");
    expect(broad.sql).toContain("unnest(");
    expect(broad.names).toEqual(await names("art:squirrel"));
  });

  it("keeps negated s: off ARRAY(SELECT ...) so Parallel Seq Scan stays eligible", async () => {
    const read = readsBefore(database.db, performance.now() + 10_000);
    const positive = await prepareSqlSearch(read, "s:m11", { hiddenTags: [] });
    const negated = await prepareSqlSearch(read, "-s:m11", { hiddenTags: [] });
    if (!positive.ok || !negated.ok) throw new Error("unexpected refusal");
    expect(dialect.sqlToQuery(positive.printing).sql).toContain("= ANY(ARRAY(");
    expect(dialect.sqlToQuery(negated.printing).sql).not.toContain("= ANY(ARRAY(");
  });
});
