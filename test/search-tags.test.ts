import { asc, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { importRun } from "@/db/schema";
import { search } from "@/db/search/engine";
import { createScryfallClient } from "@/lib/scryfall/client";
import { TAG_KINDS, type TagKind } from "@/lib/scryfall/shapes";
import { importTagFile } from "@/lib/scryfall/tag-import";
import { TAG_FILES } from "@/lib/scryfall/tags";
import { resetTags } from "./db";
import {
  database,
  everyPrinting,
  expectIgnored,
  find,
  names,
  placeAfter,
  searchData,
} from "./search-data";
import { searchLines, taggedId, testTags } from "./search-fixtures";
import { syntheticId } from "./scryfall-fixtures";
import { fakeScryfallTags } from "./tag-fixtures";

// Function tags (#117; decisions 57 and 63), as Scryfall matches them (research notes
// scryfall-tags.md §8 and scryfall-search.md §2): a tag found by its slug finds the
// cards it tags, through their oracle IDs. The test tag tree is testTags.

searchData({ printings: searchLines, tags: testTags, control: "Wasteland" });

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
    // Scryfall: otag:, function:, oracletag: and otag= each find 12 cards for
    // pseudo-dethrone (Nov 2, 2026).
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
    // Scryfall: `t:pest or otag:zzz-no-such-tag` finds the 8 Pests, with no warning
    // (Nov 2, 2026).
    await expectIgnored("otag:zzz-no-such-tag", 'no function tag is named "zzz-no-such-tag"');
    await expectIgnored("otag:mammal", 'no function tag is named "mammal"');
  });

  it("ignores a tag name holding a control character, as a name we don't have", async () => {
    // As Scryfall's otag:ram U+0001 p finds nothing, with no warning (Nov 24, 2026).
    await expectIgnored("otag:bu\x01rn", 'no function tag is named "bu\x01rn"');
    await expectIgnored("art:squ\x01irrel", 'no art tag is named "squ\x01irrel"');
  });

  it("finds nothing for a tag with no taggings, with no warning", async () => {
    // Scryfall: otag:typal-eye finds nothing, with no warning (Nov 2, 2026).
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
    // Scryfall: otag!=, otag> and otag< find nothing, with no warning; otag:/dethrone/
    // is ignored, "Unknown regular expression keyword “otag”" (Nov 2, 2026).
    await expectIgnored("otag!=burn", 'function: takes only ":", "="');
    await expectIgnored("otag:/burn/", "function: takes no pattern");
  });
});

// Tag names (#120): a tag is found by its slug, label or any alias, compared after
// lower-casing, dropping accents and removing everything but letters and digits.
describe("tag names", () => {
  it("finds a tag by its slug, label or alias, without capitals, accents or punctuation", async () => {
    // Scryfall: otag:"modal-1/3", otag:modal13 and otag:charm find 115 cards each;
    // otag:"dethrone effect", otag:Pseudo_Dethrone and otag:pseudodethrone 12 each
    // (Nov 2, 2026).
    for (const text of ["otag:charm", 'otag:"modal-1/3"', "otag:modal13", "otag:CHARM"]) {
      expect(await names(text), text).toEqual(["Fire // Ice"]);
    }
    for (const text of [
      "otag:ninjutsu-matters",
      'otag:"ninjútsu matters"',
      "otag:NinjutsuMatters",
      "otag:ninjutsu_matters",
      "otag:忍術",
    ]) {
      expect(await names(text), text).toEqual(["Agents of HYDRA"]);
    }
  });

  it("finds a tag by its label or alias, with its child tags", async () => {
    // Scryfall: otag:SacrificeMatters, otag:"sacrifice matters" and otag:"thank you for
    // your sacrifice" find 136 cards each (Nov 2, 2026), all through its child tags.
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
    // Scryfall: otag:pseudo-dethron finds nothing (Nov 2, 2026).
    await expectIgnored("otag:charms", 'no function tag is named "charms"');
    await expectIgnored("otag:modal", 'no function tag is named "modal"');
    await expectIgnored('otag:"-"', 'no function tag is named "-"');
  });

  it("finds no art tag by its name", async () => {
    // Scryfall: otag:doppelganger and otag:絶対領域 find nothing, art:doppelganger 104
    // cards (Nov 2, 2026).
    await expectIgnored("otag:doppelganger", 'no function tag is named "doppelganger"');
    await expectIgnored("otag:doppelgänger", 'no function tag is named "doppelgänger"');
    await expectIgnored("otag:絶対領域", 'no function tag is named "絶対領域"');
    await expectIgnored("otag:chipmunk", 'no function tag is named "chipmunk"');
  });
});

// Child tags (#119; research note scryfall-tags.md §4 and §8): searching a tag finds
// the cards of every tag under it too, down to the deepest level. Taggings keep no
// weight or annotation (decision 72; import-tags.test.ts), so neither changes results.
describe("otag with child tags", () => {
  it("finds the cards of the tags under it, down to the deepest level", async () => {
    // Scryfall: otag:tutor-enchantment finds 37 cards, its 16 direct taggings and its
    // descendants' over 3 levels (Nov 1, 2026).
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
    // Scryfall: otag:sacrifice-matters finds 136 cards, none tagged directly (Nov 1, 2026).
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

// Art tags (#118; decisions 57 and 63): a tag found by its slug finds the printings whose
// artwork it tags, through their illustration IDs, on any face (research note
// scryfall-tags.md §6 and §8), so only the printings with that picture.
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
    // Scryfall: art:animal finds 10,009 cards, tagging none itself (Nov 1, 2026).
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
    await expectIgnored("art!=squirrel", 'art: takes only ":", "="');
    await expectIgnored("art:/squirrel/", "art: takes no pattern");
  });
});

// Art tag names (#120, searched with art: once #118 built it): as for otag:, a tag is
// found by its slug, label or alias, squashed (research note scryfall-tags.md §8).
describe("art tag names", () => {
  it("finds a tag by an alias with an apostrophe, however it is spelled", async () => {
    // Scryfall: art:"kolaghan's clan", art:kolaghans-clan, art:kolaghan-s-clan and
    // art:kolaghanclan find 46 cards each (Nov 1, 2026).
    for (const text of [
      `art:"kolaghan's clan"`,
      "art:kolaghans-clan",
      "art:kolaghan-s-clan",
      "art:kolaghanclan",
      "art:kolaghan-clan",
    ]) {
      expect(await names(text), text).toEqual(["Boltwing Marauder"]);
    }
  });

  it("finds a tag by its accented label, with or without the accent", async () => {
    // Scryfall: art:doppelgänger and art:doppelganger find 104 cards each (Nov 1, 2026).
    for (const text of ["art:doppelganger", "art:doppelgänger", "art:Doppel-Ganger"]) {
      expect(await names(text), text).toEqual(["Glint-Eye Nephilim"]);
    }
  });

  it("finds a tag by an alias in another alphabet", async () => {
    // Scryfall: art:絶対領域 finds 227 cards, as art:zettai-ryoiki (Nov 1, 2026).
    expect(await names("art:絶対領域")).toEqual(["Agent Venom"]);
  });

  it("finds an alias's tag with its child tags", async () => {
    // Scryfall: art:chipmunk finds 199 cards, as art:squirrel (Nov 1, 2026).
    expect(await names("art:chipmunk")).toEqual(["Sprouting Thrinax"]);
  });

  it("finds both tags whose names squash the same", async () => {
    // Scryfall: art:sundial and art:sun-dial find 8 cards each (Nov 1, 2026).
    for (const text of ["art:sundial", "art:sun-dial"]) {
      expect(await names(text), text).toEqual(["Aether Vial", "Azorius Signet"]);
    }
  });

  it("finds only the art tag of a name both kinds use", async () => {
    // Scryfall: otag:brainstorm finds 16 cards, art:brainstorm 2 (Nov 1, 2026).
    expect(await names("art:burn")).toEqual(["Boltwing Marauder"]);
    expect(await names("otag:burn")).not.toContain("Boltwing Marauder");
  });

  it("ignores a function tag's name, with a warning", async () => {
    // Scryfall: art:pseudo-dethrone finds nothing (Nov 2, 2026).
    await expectIgnored("art:charm", 'no art tag is named "charm"');
    await expectIgnored('art:"modal-1/3"', 'no art tag is named "modal-1/3"');
  });

  it("forgets a tag's old slug once the tag import renames it", async () => {
    // Scryfall: art:heartwood finds nothing since its tag became heartwood-location on
    // Oct 28, 2026 (Nov 1, 2026). The art tag file loaded through the tag import, then
    // a day later with the tag renamed, its ID kept.
    await resetTags(database);
    const heartwood = (slug: string, label: string) =>
      JSON.stringify({
        object: "tag",
        id: syntheticId(9107),
        label,
        slug,
        type: "illustration",
        description: null,
        parent_ids: [],
        child_ids: [],
        aliases: [],
        taggings: [{ illustration_id: taggedId("art", "Adarkar Wastes", searchLines) }],
      });
    const fake = fakeScryfallTags({ art_tags: [heartwood("heartwood", "heartwood")] });
    const load = () => importArtTags(fake);
    await load();
    expect(await names("art:heartwood")).toEqual(["Adarkar Wastes"]);

    fake.state.art_tags = [heartwood("heartwood-location", "heartwood (location)")];
    fake.state.updatedAt = "2026-10-29T21:00:39.000+00:00";
    await load();
    expect(await names("art:heartwood-location")).toEqual(["Adarkar Wastes"]);
    await expectIgnored("art:heartwood", 'no art tag is named "heartwood"');
  });

  it("finds a tagging whatever its weight or annotation", async () => {
    // Scryfall's search ignores weights, weak taggings included (research note
    // scryfall-tags.md §8); the tag import keeps neither (decision 72). The art tag
    // file loaded through the tag import, its taggings as Scryfall writes them.
    await resetTags(database);
    const detail = JSON.stringify({
      object: "tag",
      id: syntheticId(9108),
      label: "background-detail",
      slug: "background-detail",
      type: "illustration",
      description: null,
      parent_ids: [],
      child_ids: [],
      aliases: [],
      taggings: [
        { illustration_id: taggedId("art", "Adarkar Wastes", searchLines), weight: "weak" },
        {
          illustration_id: taggedId("art", "Sprouting Thrinax", searchLines),
          weight: "median",
          annotation: "The squirrel.",
        },
      ],
    });
    await importArtTags(fakeScryfallTags({ art_tags: [detail] }));
    expect(await names("art:background-detail")).toEqual(["Adarkar Wastes", "Sprouting Thrinax"]);
  });
});

// Loads the fake's art tag file through the tag import, as the nightly run does.
async function importArtTags(fake: ReturnType<typeof fakeScryfallTags>) {
  const result = await importTagFile({
    kind: "art",
    db: database.db,
    client: createScryfallClient({ fetch: fake.fetch, sleep: async () => {}, minApiIntervalMs: 0 }),
  });
  expect(result.status).toBe("succeeded");
}

// Hidden tags (#122; decision 63): a tag listed by ID in data/hidden-tags.json is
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
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Wasteland"]);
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
      expect(
        result.cards.map((card) => card.name),
        text,
      ).toEqual(["Azorius Signet"]);
      expect(result.warnings, text).toEqual([]);
    }
    const both = await findHiding('!"Wasteland" art:sundial', [sundial, tagId("art", "sun-dial")]);
    expect(both.cards.map((card) => card.name)).toEqual(["Wasteland"]);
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

// The fixture tag tree goes in through the tag import (#429), one run per tag file, as
// the nightly run loads them, with every tag and tagging kept.
describe("the fixture tags", () => {
  it("are loaded by the tag import, one run per file, none skipped", async () => {
    const runs = await database.db
      .select({ source: importRun.source, status: importRun.status, counts: importRun.counts })
      .from(importRun)
      .where(inArray(importRun.source, [TAG_FILES.function.source, TAG_FILES.art.source]))
      .orderBy(asc(importRun.id));
    const read = (kind: TagKind) => {
      const tags = testTags.filter((tag) => tag.kind === kind);
      const taggings = tags.reduce((sum, tag) => sum + (tag.taggings?.length ?? 0), 0);
      return { tags: tags.length, taggings, oddRecords: [] };
    };
    expect(runs).toEqual(
      TAG_KINDS.map((kind) => ({
        source: TAG_FILES[kind].source,
        status: "succeeded",
        counts: expect.objectContaining(read(kind)),
      })),
    );
  });
});
