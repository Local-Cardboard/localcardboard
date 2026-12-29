import { sql } from "drizzle-orm";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Db } from "@/db/query";
import { termCondition } from "@/db/search/engine";
import { extrasCondition } from "@/db/search/extras";
import { readSearch } from "@/lib/search/reader";
import { loadPrintings } from "../search-fixtures";
import { compare, COMPARISONS } from "../proofs/search-sql-rows";
import { syntheticId } from "../scryfall-fixtures";
import { runs } from "./runs";
import { rolledBack } from "./shops-stock-helpers";
import {
  found,
  insertPrintings,
  onPostgres,
  oracleIdOf,
  printing,
  searchEngines,
  statement,
  type Fields,
  type Found,
} from "./sql-words-b";

interface MadeSet {
  id: number;
  code: string;
  name: string;
  type: string;
  released: string | null;
  block?: string;
  parent?: string;
  // Codes it once had.
  former?: string[];
  // Scryfall no longer lists it, so another set may hold its code.
  dropped?: boolean;
}

interface MadePrinting {
  n: number;
  card: number;
  set: string;
  // Null for one stored with no set ID.
  setId: number | null;
  rarity: string;
  released: string;
  // Its layout shows it as an extra, whatever its set.
  token?: true;
}

interface Catalogue {
  sets: MadeSet[];
  printings: MadePrinting[];
}

const twoSides: Fields = {
  oracle_id: undefined,
  layout: "reversible_card",
  card_faces: [8_001, 8_002].map((card) => ({
    ...{ name: `Card ${card}`, oracle_id: oracleIdOf(card), type_line: "Creature" },
    ...{ oracle_text: "", colors: [], cmc: 1 },
  })),
};

const setIdOf = (id: number) => syntheticId(0x3_0000 + id);

async function insertSets(db: Db, sets: readonly MadeSet[]): Promise<void> {
  const values = sets.map((set) => {
    const data = JSON.stringify({
      id: setIdOf(set.id),
      code: set.code,
      name: set.name,
      set_type: set.type,
      released_at: set.released,
      block_code: set.block ?? null,
      parent_set_code: set.parent ?? null,
      icon_svg_uri: "https://svgs.scryfall.io/sets/default.svg",
      digital: false,
    });
    const former = JSON.stringify(set.former ?? []);
    return sql`(${data}::text::jsonb, ${set.dropped ? "2026-01-01" : null}::date,
      ARRAY(SELECT jsonb_array_elements_text(${former}::text::jsonb)))`;
  });
  await db.execute(
    sql`INSERT INTO card_set (data, missing_since, former_codes) VALUES ${sql.join(values, sql`, `)}`,
  );
}

const stored = ({ n, card, set, setId, rarity, released, token }: MadePrinting): Fields =>
  printing(n, {
    oracle_id: oracleIdOf(card),
    name: `Card ${card}`,
    set,
    rarity,
    released_at: released,
    set_id: setId === null ? undefined : setIdOf(setId),
    ...(token && { layout: "token", type_line: "Token" }),
    ...(n === TWO_CARDS && twoSides),
  });

// What the words say of a catalogue, read plainly and one set at a time.

// The marks s: and in: drop from a value before they look a set up.
const DROPPED_BY_S = /[\s\u200b_\-\u2011.–—'"‘’“”]/g;
const nameSquashed = (name: string) => name.toLowerCase().replace(/[ &',./:-]/g, "");
const typedSquashed = (value: string) =>
  value.toLowerCase().replace(/[\s\u200b\-\u2011_.'‘’]/g, "");

// Scryfall's nicknames for a set, as measured there (#167).
const NICKNAMES =
  `10e:tenth 2ed:2e,unl,unlimited 3ed:3e,rev,revised 40k:warhammer40000 4ed:4e,fourth
5ed:5e,fifth 6ed:6e,sixth 7ed:7e,seventh 8ed:8e,eighth 9ed:9e,ninth acr:ass afr:dnd
ala:shards all:al arn:an atq:aq avr:avacyn bfz:battle bok:betrayers brb:battleroyale
bro:brotherswar btd:beatdown cc1:ccg cc2:ccb chk:cok,kamigawa,champions clb:baldursgate
clu:clue,ravnicaclue cmd:c11 con:cfx dbl:doublefeature dci:pdci dd1:elvesvsgoblins
dd2:jacevschandra ddc:divinevsdemonic ddd:garrukvsliliana dde:phyrexiavsthecoalition
ddf:elspethvstezzeret ddg:knightsvsdragons ddh:ajanivsnicolbolas ddi:venservskoth
ddj:izzetvsgolgari ddk:sorinvstibalt ddl:heroesvsmonsters ddm:jacevsvraska
ddn:speedvscunning ddo:elspethvskiora ddp:zendikarvseldrazi ddq:blessedvscursed
ddr:nissavsobnixilis dds:mindvsmight ddt:merfolkvsgoblins ddu:elvesvsinventors dom:dar
drc:dfc drk:dk dsc:duskmourncommander dsk:duskmourn dst:dks dtk:dragons
eld:throne,eldraine exo:ex exp:expeditions fdn:m24 fem:fe fin:ff gs1:jiangyanggumuyanling
h09:slivers hml:hl hob:hobbit ice:ia iko:ikoria isd:inn jp1:phj ktk:khans
lcc:lostcavernsofixalancommander lci:lostcavernsofixalan lea:a,alpha leb:b,beta leg:lg
ltr:lotr,lordoftherings,lordoftheringstalesofmiddleearth mbc:mbce,mysteryboostercommander
mdd:darkhold,marveldarkhold,darkholddestiny mh1:modernhorizons1 mir:mi mkc:manorcommander
mkm:karlovmanor mma:mm1 mmq:masques,mercadian mp2:invocations mps:inventions nem:nms
oclb:baldursgateoversizedcards ori:m16,origins otj:cowboy,outlaws,thunderjunction otp:otjp
p02:po2 pal00:a00 pal01:a01 pal02:a02 pal03:a03 pal04:a04 pal05:a05 pal06:a06 pal99:a99
palp:apac pcy:pr pd2:fireandlightning pd3:graveborn pl21:yearoftheox pl23:yearoftherabbit
pl24:yearofthedragon pl26:yearofthehorse plst:mb1 pmkm:manorpromos,karlovmanorpromos
pmps:magicpremiereshop prwk:ravnicaweekend puma:boxtopper rav:ravnica rex:jurassicworld
rix:rivals shm:sha sld:secretlair soi:shadows sok:saviors som:scars spm:spiderman sth:sh
sum:edgar,summer,summermagic thb:tbd tla:avatar,airbender,lastairbender tmp:tp tmt:tmnt
trk:ds9,tng,tos,voy,trek uds:destiny ulg:legacy usg:saga vis:vi woe:wildseldraine
wot:enchantingtales wth:wl`
    .split(/\s+/)
    .map((entry) => entry.split(":"))
    .flatMap(([code, names]) => names!.split(",").map((nickname) => ({ nickname, code: code! })));
const setOfNickname = new Map(NICKNAMES.map(({ nickname, code }) => [nickname, code]));

const SET_WORDS = ["s", "b", "g", "in"] as const;
type SetWord = (typeof SET_WORDS)[number];

const GAMES = ["paper", "arena", "mtgo", "astral", "sega"];
const SET_TYPES = [
  ...["core", "expansion", "masters", "eternal", "alchemy", "masterpiece", "arsenal"],
  ...["from_the_vault", "spellbook", "premium_deck", "duel_deck", "draft_innovation"],
  ...["treasure_chest", "commander", "planechase", "archenemy", "vanguard", "funny"],
  ...["starter", "box", "promo", "token", "memorabilia", "minigame"],
];
const RARITIES = ["common", "uncommon", "rare", "special", "mythic", "bonus"];
const LEFT_OUT_BY_RARITY = ["promo", "masterpiece", "from_the_vault", "memorabilia"];

function plainly({ sets, printings }: Catalogue) {
  const current = sets.filter((set) => !set.dropped);

  // The sets Scryfall lists now that a value names: by code, by squashed name or by nickname.
  const named = (word: SetWord, typed: string): MadeSet[] => {
    let value = typed;
    if (word === "s" || word === "in") value = value.replace(DROPPED_BY_S, "");
    if (word === "s") value = value.replaceAll("æ", "ae").replaceAll("Æ", "AE");
    const code = value.toLowerCase().replace(/[‘’]/g, "'");
    const name = typedSquashed(value);
    return current.filter(
      (set) =>
        set.code === code ||
        nameSquashed(set.name) === name ||
        setOfNickname.get(name) === set.code,
    );
  };

  // A printing's own set is the one with its set ID, whatever set holds its code now. With
  // no set ID, its code counts only while no other set has held it.
  const ownSet = ({ set: code, setId }: MadePrinting): MadeSet | undefined => {
    if (setId !== null) return sets.find((set) => set.id === setId);
    const holders = sets.filter((set) => set.code === code || set.former?.includes(code));
    return holders.length === 1 && holders[0]!.code === code ? holders[0] : undefined;
  };
  const typeOf = (each: MadePrinting) => ownSet(each)?.type;
  const isExtra = (each: MadePrinting) =>
    each.token === true ||
    ["memorabilia", "token", "minigame", "funny"].includes(typeOf(each) ?? "");

  const numbers = (test: (each: MadePrinting) => boolean) =>
    printings.filter(test).map(({ n }) => n);
  const withCodes = (codes: ReadonlySet<string>) => numbers(({ set }) => codes.has(set));
  const cardsWith = (test: (each: MadePrinting) => boolean) => {
    const cards = new Set(printings.filter(test).map(({ card }) => card));
    return numbers(({ card }) => cards.has(card));
  };

  const sCodes = (value: string) => {
    const codes = value.split(",").flatMap((typed) => {
      const code = typed.replace(DROPPED_BY_S, "").replaceAll("æ", "ae").replaceAll("Æ", "AE");
      return [code.toLowerCase(), ...named("s", typed).map((set) => set.code)];
    });
    return new Set(codes);
  };

  const inBlock = (member: MadeSet, one: MadeSet) =>
    one.block === undefined
      ? member.code === one.code || member.code === one.parent
      : member.block === one.block;
  const inGroup = (member: MadeSet, one: MadeSet) => {
    const group = [one.code, one.parent].filter((code) => code !== undefined);
    return group.includes(member.code) || (!!member.parent && group.includes(member.parent));
  };
  const related = (value: string, word: "b" | "g") => {
    const to = word === "b" ? inBlock : inGroup;
    const relations = named(word, value).flatMap((one) => current.filter((set) => to(set, one)));
    return withCodes(new Set(relations.map((set) => set.code)));
  };

  const place = (typed: string): ((each: MadePrinting) => boolean) | undefined => {
    const value = typed.replace(DROPPED_BY_S, "").toLowerCase();
    if (GAMES.includes(value)) return () => value === "paper";
    const setType = SET_TYPES.find((type) => type.replaceAll("_", "") === value);
    if (setType) return (each) => typeOf(each) === setType;
    if (!RARITIES.includes(value)) return undefined;
    return (each) =>
      each.rarity === value &&
      each.set !== "sld" &&
      !LEFT_OUT_BY_RARITY.includes(typeOf(each) ?? "");
  };

  return {
    named,
    typeOf,
    isExtra,
    numbers,
    finds(word: SetWord, value: string): Found {
      if (word === "s") return found(withCodes(sCodes(value)));
      if (word !== "in") return found(related(value, word));
      const codes = new Set(named("in", value).map((set) => set.code));
      if (codes.size > 0) return found(cardsWith(({ set }) => codes.has(set)));
      const other = place(value);
      if (other) return found(cardsWith(other));
      // The reader makes a U+2011 with no hyphen beside it a hyphen.
      const read = value.replace(/(?<![-\u2011])\u2011(?![-\u2011])/g, "-");
      const reason = `in: "${read}" isn't a set, set type, game, rarity or language`;
      return { printings: "all-ignored", warnings: [reason] };
    },
    releasedWith(comparison: (typeof COMPARISONS)[number], code: string): Found {
      const holder = current.find((set) => set.code === code.toLowerCase());
      if (!holder) {
        const reason = `date: "${code}" isn't a date or a set code`;
        return { printings: "all-ignored", warnings: [reason] };
      }
      const { released } = holder;
      if (released === null) return found([]);
      return found(
        numbers((each) => compare(each.released.localeCompare(released, "en"), comparison, 0)),
      );
    },
    // Whether s: shows extras: when a set one of its values names has one, and that value,
    // as typed, is a set's code.
    showsExtras(values: readonly string[]): boolean {
      return values.some((typed) => {
        const code = typed.toLowerCase();
        const isCode =
          current.some((set) => set.code === code) || printings.some(({ set }) => set === code);
        if (!isCode) return false;
        const codes = sCodes(typed);
        return printings.some((each) => codes.has(each.set) && isExtra(each));
      });
    },
  };
}

// The catalogue both engines search. A dropped set stands beside the one that took its
// code (dup, rep), or alone (old). nuu was thn.
const HAND_MADE: Omit<MadeSet, "id">[] = [
  { code: "dup", name: "Old Relics", type: "memorabilia", released: "2010-01-01", dropped: true },
  { code: "dup", name: "New Relics", type: "expansion", released: "2020-06-01" },
  { code: "rep", name: "Old Tokens", type: "expansion", released: "2011-01-01", dropped: true },
  { code: "rep", name: "New Tokens", type: "token", released: "2021-06-01", parent: "dup" },
  { code: "old", name: "Gone Quartz", type: "masterpiece", released: "2012-01-01", dropped: true },
  { code: "nuu", name: "Quartz Now", type: "funny", released: "2019-01-01", former: ["thn"] },
  { code: "qdd", name: "Duel Decks: Elves vs. Quartz", type: "duel_deck", released: "2015-05-05" },
  { code: "qul", name: "The List (Quartz Foil Edition)", type: "masters", released: "2016-01-01" },
  { code: "qfr", name: "Quartz & Friends, Vol. 2/3", type: "box", released: "2017-01-01" },
  { code: "qxx", name: "Quartz × Ember's End!", type: "commander", released: null },
  { code: "qpl", name: "Quartz+", type: "starter", released: "2017-02-02" },
  { code: "aeq", name: "Aether Quartz", type: "expansion", released: "2018-01-01", block: "aeq" },
  { code: "paeq", name: "Quartz Promos", type: "promo", released: "2018-01-01", parent: "aeq" },
  { code: "haeq", name: "Caesar's Quartz", type: "expansion", released: null, block: "aeq" },
  { code: "twa", name: "Twin-Quartz", type: "expansion", released: "2013-01-01" },
  { code: "twb", name: "Twin Quartz", type: "memorabilia", released: "2013-02-01" },
  // Named as another set's code, a set type, a game and a rarity.
  { code: "xqp", name: "Q.P.L", type: "expansion", released: "2013-03-01" },
  { code: "hop", name: "Planechase", type: "planechase", released: "2009-09-04" },
  { code: "qpc", name: "Quartz Planes", type: "planechase", released: "2012-06-01" },
  { code: "arc", name: "Archenemy", type: "archenemy", released: "2010-06-18" },
  { code: "qpr", name: "Paper", type: "arsenal", released: "2014-01-01" },
  { code: "mythic", name: "Quartz Mythics", type: "expansion", released: "2014-02-01" },
  { code: "qcm", name: "Common", type: "core", released: "2014-03-01", dropped: true },
  { code: "qft", name: "From the Vault: Quartz", type: "from_the_vault", released: "2014-04-01" },
  { code: "qmg", name: "Quartz Minigames", type: "minigame", released: "2014-05-01" },
];
const nicknamedSets = [...new Set(NICKNAMES.map(({ code }) => code))].map((code) => ({
  code,
  name: `Quartz of ${code.toUpperCase()}`,
  type: "expansion",
  released: "2001-01-01",
}));
const SETS: MadeSet[] = [...HAND_MADE, ...nicknamedSets].map((set, id) => ({ id, ...set }));

// A reversible card whose sides are two cards, so it has no oracle ID of its own, and an
// extra, both in a set the set list doesn't have.
const TWO_CARDS = 9_000;
const WITNESS = 9_001;

const CATALOGUE: Catalogue = {
  sets: SETS,
  printings: [
    ...SETS.flatMap((set, k) => {
      const each = { set: set.code, setId: set.id, released: set.released ?? "2018-01-01" };
      const rarity = RARITIES[k % RARITIES.length]!;
      return [
        { ...each, n: 10 + 2 * k, card: 10 + k, rarity },
        // One of twelve cards printed in many sets.
        ...(k < HAND_MADE.length
          ? [{ ...each, n: 11 + 2 * k, card: k % 12, rarity: RARITIES[(k + 1) % 6]! }]
          : []),
      ];
    }),
    ...["dup", "old", "thn", "nuu", "qmg"].map((set, k) => ({
      ...{ n: 1 + k, card: 5_000 + k, set, setId: null },
      ...{ rarity: "rare", released: "2000-01-01" },
    })),
    ...[TWO_CARDS, WITNESS].map((n) => ({
      ...{ n, card: n, set: "qzz", setId: 9_999, rarity: "common", released: "2020-01-01" },
      ...(n === WITNESS && { token: true as const }),
    })),
  ],
};
const oracle = plainly(CATALOGUE);

const engines = searchEngines("test/properties/sql-words-b-sets.test.ts", async (database) => {
  await insertSets(database.db, CATALOGUE.sets);
  // One stored with no set ID is what an older import left, so the import won't load it.
  const [now, older] = [true, false].map((hasId) =>
    CATALOGUE.printings.filter(({ setId }) => (setId !== null) === hasId).map(stored),
  );
  await insertPrintings(database.db, older!);
  await loadPrintings(
    database,
    now!.map((fields) => JSON.stringify(fields)),
  );
});

// The value with marks put in, letters in capitals and ae as one letter, as drawn.
const typings = (base: string, marks: readonly string[], most = 3): fc.Arbitrary<string> =>
  fc
    .record({
      marks: fc.array(fc.tuple(fc.nat(base.length), fc.constantFrom(...marks)), {
        maxLength: most,
      }),
      capitals: fc.constantFrom("as written", "all", "none"),
      ligature: fc.boolean(),
    })
    .map(({ marks: added, capitals, ligature }) => {
      let value = base;
      for (const [at, mark] of added) value = value.slice(0, at) + mark + value.slice(at);
      if (ligature) value = value.replace(/ae/g, "æ").replace(/Ae/g, "Æ");
      if (capitals === "as written") return value;
      return capitals === "all" ? value.toUpperCase() : value.toLowerCase();
    });

const SPACES = [" ", "\t", "\u00a0", "\u200b", "\u3000", "\ufeff"];
// Marks Scryfall drops from every set word's value, and marks that stay in it.
const DROPPED_MARKS = [...SPACES, "-", "\u2011", "_", ".", "'", "‘", "’"];
// With the dashes, which only s: and in: drop.
const SOMETIMES_DROPPED = [...DROPPED_MARKS, "–", "—"];
const KEPT_MARKS = [",", ":", "/", "&", "+", "(", "×", "!"];

const withKeptMark = (base: string) =>
  fc
    .tuple(typings(base, DROPPED_MARKS, 1), fc.constantFrom(...KEPT_MARKS), fc.nat())
    .map(([value, mark, at]) => {
      const before = at % (value.length + 1);
      return value.slice(0, before) + mark + value.slice(before);
    });

function namings(sets: readonly MadeSet[]): fc.Arbitrary<string> {
  return fc.constantFrom(...sets).chain((set) =>
    fc.oneof(
      { weight: 3, arbitrary: typings(nameSquashed(set.name), SOMETIMES_DROPPED) },
      { weight: 4, arbitrary: withKeptMark(nameSquashed(set.name)) },
      { weight: 1, arbitrary: withKeptMark("limited") },
      { weight: 3, arbitrary: typings(set.name, DROPPED_MARKS, 1) },
      { weight: 1, arbitrary: typings(set.code, [...SOMETIMES_DROPPED, ","], 2) },
      {
        weight: 1,
        arbitrary: fc.constantFrom(...KEPT_MARKS).map((mark) => set.name.replaceAll(mark, "")),
      },
      { weight: 1, arbitrary: fc.constantFrom("zzz", "thn", "quartz") },
    ),
  );
}

// An s: value is a list. The others keep a comma.
const oneSearch = (naming: fc.Arbitrary<string>) =>
  fc
    .tuple(fc.constantFrom(...SET_WORDS), naming)
    .map(([word, value]) => ({ word, value: word === "s" ? value.replaceAll(",", "") : value }))
    .filter(({ value }) => /[^\s]/.test(value));

const HAND = SETS.slice(0, HAND_MADE.length);

describe("s:, b:, g: and in: with a set's name, code or nickname", () => {
  it("name a set by its squashed name, whatever capitals and dropped marks are typed, and not with any other mark (#40, #167, #635, LOC-86)", async () => {
    let byName = 0;
    let missed = 0;
    const searches = fc.array(oneSearch(namings(HAND)), { minLength: 6, maxLength: 6 });
    await fc.assert(
      fc.asyncProperty(searches, async (batch) => {
        for (const { word, value } of batch) {
          if (oracle.named(word, value).some((set) => set.code !== value)) byName += 1;
          else missed += 1;
        }
        await engines.expectFound(
          batch.map(({ word, value }) => [`${word}:"${value}"`, oracle.finds(word, value)]),
        );
      }),
      {
        ...runs(25),
        examples: [
          [
            [
              { word: "s", value: "Limited Quartz" },
              { word: "s", value: "thelistquartzfoiledition" },
              { word: "s", value: "ÆTHER QUARTZ" },
              { word: "s", value: "ære" },
              { word: "in", value: "duel-decks-elves-vs-quartz" },
              { word: "b", value: "Duel Decks: Elves vs. Quartz" },
              { word: "in", value: "aeq," },
              { word: "in", value: "aether quartz," },
              { word: "g", value: "alpha," },
              ...["q\tul", "q\u200bul", "q_ul", "q.ul"].map((value) => ({
                word: "s" as const,
                value,
              })),
            ],
          ],
        ],
      },
    );
    expect(byName).toBeGreaterThan(missed / 10);
    expect(missed).toBeGreaterThan(byName / 10);
  });

  it("take every nickname Scryfall takes for a set, by any set word (#167)", async () => {
    const typed = fc.tuple(
      ...NICKNAMES.map(({ nickname, code }) =>
        fc
          .tuple(
            fc.constantFrom("s", "e", "set", "edition", "b", "block", "g", "in"),
            typings(nickname, DROPPED_MARKS, 2),
          )
          .map(([word, value]) => ({ word, value, code })),
      ),
    );
    await fc.assert(
      fc.asyncProperty(typed, async (every) => {
        await engines.expectFound(
          every.map(({ word, value, code }) => {
            const [own] = CATALOGUE.printings.filter(({ set }) => set === code);
            return [`${word}:"${value}"`, found([own!.n])];
          }),
        );
      }),
      { numRuns: 1 },
    );
  });

  it("read in:'s value as the set of that name before a game, set type or rarity (#42)", async () => {
    const places = [...GAMES, ...SET_TYPES, ...RARITIES];
    const values = fc.tuple(
      ...places.map((place) => typings(place.replaceAll("_", " "), ["-", "_"], 1)),
    );
    await fc.assert(
      fc.asyncProperty(values, async (typed) => {
        await engines.expectFound(
          typed.map((value) => [`in:"${value}"`, oracle.finds("in", value)]),
        );
      }),
      runs(3),
    );
    const named = places.filter((place) => oracle.named("in", place).length > 0);
    expect(named).toEqual(["paper", "planechase", "archenemy", "mythic"]);
  });
});

describe("a list of sets in s:", () => {
  const lists = fc
    .array(
      fc.oneof(
        namings(HAND).map((value) => value.replaceAll(",", "").trim() || "zzz"),
        fc.constantFrom(
          ...NICKNAMES.map(({ nickname }) => nickname),
          ...SETS.map(({ code }) => code),
        ),
      ),
      { minLength: 1, maxLength: 230, size: "max" },
    )
    // A search holds at most 1,000 characters.
    .map((values) =>
      values.slice(
        0,
        1 + values.findLastIndex((_, k) => values.slice(0, k + 1).join(",").length < 900),
      ),
    );

  it("finds what its sets find one by one (LOC-155)", async () => {
    await fc.assert(
      fc.asyncProperty(
        lists.map((values) => values.slice(0, 40)),
        async (values) => {
          const each = [...new Set(values)].slice(0, 6);
          const alone = await onPostgres(
            engines.db,
            each.map((value) => `s:"${value}"`),
          );
          const together = alone.flatMap(({ printings }) => printings as number[]);
          await engines.expectFound([
            [`s:"${each.join(",")}"`, found(together)],
            [`s:"${values.join(",")}"`, oracle.finds("s", values.join(","))],
          ]);
        },
      ),
      runs(25),
    );
  });

  // Comparing each set with one value at a time took over two seconds for 230 codes (LOC-155),
  // and looking for extras one value at a time read card_printing once a value (#861).
  it("compares each set once with the whole list, and looks for extras once (LOC-155, #861)", () => {
    const work = (values: readonly string[]) => {
      const reading = readSearch(`s:"${values.join(",")}"`);
      if (!reading.ok) throw new Error(reading.message);
      const term = reading.terms[0]!;
      const matches = statement(termCondition(term, "printing", { hiddenTags: [] }));
      const extras = statement(extrasCondition(term, false));
      const times = (query: string, pattern: RegExp) => query.match(pattern)?.length ?? 0;
      return {
        namesSquashed: times(matches, /regexp_replace\(lower\("named"."name"\)/g),
        setsRead: times(matches, /(?:FROM|JOIN) "card_set"/g),
        extrasLookups: times(extras, /FROM "card_printing"/g),
        extrasSetReads: times(extras, /FROM "card_set"/g),
      };
    };
    const one = work(["dup"]);
    expect(one.namesSquashed).toBe(1);
    fc.assert(
      fc.property(lists, (values) => {
        expect(work(values)).toEqual(one);
      }),
      { ...runs(60), examples: [[nicknamedSets.map(({ code }) => code)], [["alpha", "beta"]]] },
    );
  });

  it("shows extras exactly when one of its sets alone would (#861)", async () => {
    // Codes with and without extras, a nickname, names, and codes only a dropped set has.
    const values = fc.constantFrom(
      ...["dup", "rep", "old", "nuu", "thn", "twa", "twb", "qmg", "qdd", "aeq", "lea", "alpha"],
      ...["REP", "Rep", "r-ep", "new tokens", "newtokens", "zzz", "xqp", "qpl", "qzz", "q.m.g"],
    );
    const extra = new Set(oracle.numbers(oracle.isExtra));
    let shown = 0;
    const sizes = fc.array(fc.array(values, { minLength: 1, maxLength: 8 }), {
      minLength: 4,
      maxLength: 4,
    });
    await fc.assert(
      fc.asyncProperty(sizes, async (some) => {
        const cases = some.map((list): readonly [string, Found] => {
          const shows = oracle.showsExtras(list);
          if (shows) shown += 1;
          const matched = oracle.finds("s", list.join(",")).printings as number[];
          const visible = shows ? [...matched, WITNESS] : matched.filter((n) => !extra.has(n));
          return [`s:"${list.join(",")}" or !"Card ${WITNESS}"`, found(visible)];
        });
        await engines.expectFound(cases, { extras: false });
      }),
      runs(10),
    );
    expect(shown).toBeGreaterThan(runs(10).numRuns / 2);
  });
});

// Sets that may share a code, at most one of them listed now, and printings of theirs.
const CODES = ["aaa", "bbb", "ccc"];
const TYPES = ["expansion", "memorabilia", "token", "funny", "masterpiece", "promo", "core"];
const DATES = ["2010-01-01", "2015-01-01", "2020-01-01"];
const catalogues: fc.Arbitrary<Catalogue> = fc
  .record({
    sets: fc.array(
      fc.record({
        code: fc.constantFrom(...CODES),
        name: fc.constantFrom("Red Sun", "Red-Sun", "Blue Moon", "Bbb", "Expansion"),
        type: fc.constantFrom(...TYPES),
        released: fc.constantFrom(...DATES, null),
        block: fc.constantFrom(undefined, ...CODES),
        parent: fc.constantFrom(undefined, undefined, ...CODES),
        former: fc.constantFrom<string[]>([], [], ["ddd"], ["aaa"]),
        dropped: fc.boolean(),
      }),
      { minLength: 2, maxLength: 5 },
    ),
    printings: fc.array(
      fc.record({
        of: fc.nat(4),
        bare: fc.boolean(),
        code: fc.constantFrom(...CODES, "ddd"),
        card: fc.integer({ min: 20_000, max: 20_003 }),
        rarity: fc.constantFrom("rare", "common"),
        released: fc.constantFrom(...DATES),
      }),
      { minLength: 3, maxLength: 8 },
    ),
  })
  .map(({ sets: drawn, printings }) => {
    const taken = new Set<string>();
    const sets = drawn.map((set, k): MadeSet => {
      const dropped = set.dropped || taken.has(set.code);
      if (!dropped) taken.add(set.code);
      const made: MadeSet = { ...set, id: 500 + k, dropped };
      return made;
    });
    return {
      sets,
      printings: printings.map(({ of, bare, code, ...each }, k) => {
        const set = sets[of % sets.length]!;
        const place = bare ? { set: code, setId: null } : { set: set.code, setId: set.id };
        return { ...each, ...place, n: 20_000 + k };
      }),
    };
  });

async function onlyWith(catalogue: Catalogue, check: (tx: Db) => Promise<void>): Promise<void> {
  await rolledBack(engines.db, async (tx) => {
    await tx.execute(sql`DELETE FROM card_set`);
    await tx.execute(sql`DELETE FROM card_printing`);
    await insertSets(tx, catalogue.sets);
    await insertPrintings(tx, catalogue.printings.map(stored));
    await check(tx);
  });
}

const sharesACode = ({ sets }: Catalogue) =>
  new Set(sets.map((set) => set.code)).size < sets.length;

describe("sets that share a code (#806)", () => {
  // Every search that rests on a printing's own set, with the type it asks for.
  const typeSearches = (catalogue: Catalogue): [string, Found][] => {
    const { typeOf, numbers, isExtra } = plainly(catalogue);
    return [
      ...SET_TYPES.map((type): [string, Found] => [
        `st:${type}`,
        found(numbers((each) => typeOf(each) === type)),
      ]),
      ["is:default", found(numbers((each) => typeOf(each) !== "masterpiece"))],
      ["is:extra", found(numbers(isExtra))],
      ...["expansion", "promo", "rare"].map((place): [string, Found] => [
        `in:${place}`,
        plainly(catalogue).finds("in", place),
      ]),
    ];
  };

  it("give each printing its own set's type, never that of the set with its code now", async () => {
    await engines.expectFound(typeSearches(CATALOGUE));

    let shared = 0;
    const law = async (catalogue: Catalogue) => {
      if (sharesACode(catalogue)) shared += 1;
      const expected = typeSearches(catalogue);
      await onlyWith(catalogue, async (tx) => {
        const answers = await onPostgres(
          tx,
          expected.map(([text]) => text),
        );
        expect(expected.map(([text], k) => [text, answers[k]])).toEqual(expected);
      });
    };
    await fc.assert(fc.asyncProperty(catalogues, law), runs(12));
    // About one run in 13,000 drew too few that share a code, so some always do (LCB-517).
    await fc.assert(fc.asyncProperty(catalogues.filter(sharesACode), law), runs(3));
    expect(shared).toBeGreaterThan(runs(12).numRuns / 6);
  });

  it("are named by a player as if Scryfall's dropped sets weren't there", async () => {
    const values = fc.constantFrom(...CODES, "ddd", "redsun", "Red Sun", "blue-moon", "BBB");
    const searches = fc.array(
      fc.oneof(
        fc.tuple(fc.constantFrom(...SET_WORDS), values).map(([word, value]) => ({
          text: `${word}:"${value}"`,
          expected: (catalogue: Catalogue) => plainly(catalogue).finds(word, value),
        })),
        fc
          .tuple(fc.constantFrom(...COMPARISONS), fc.constantFrom(...CODES, "ddd", "AAA"))
          .map(([comparison, code]) => ({
            text: `date${comparison}${code}`,
            expected: (catalogue: Catalogue) => plainly(catalogue).releasedWith(comparison, code),
          })),
      ),
      { minLength: 8, maxLength: 8 },
    );
    await fc.assert(
      fc.asyncProperty(catalogues, searches, async (catalogue, batch) => {
        const expected = batch.map((each) => [each.text, each.expected(catalogue)] as const);
        await onlyWith(catalogue, async (tx) => {
          const answers = await onPostgres(
            tx,
            batch.map(({ text }) => text),
          );
          expect(expected.map(([text], k) => [text, answers[k]])).toEqual(expected);
        });
      }),
      runs(15),
    );
    const everyDate = COMPARISONS.flatMap((comparison) =>
      ["dup", "rep", "old", "nuu", "thn", "qxx", "DUP"].map((code) => [comparison, code] as const),
    );
    await engines.expectFound(
      everyDate.map(([comparison, code]) => [
        `date${comparison}${code}`,
        oracle.releasedWith(comparison, code),
      ]),
    );
  });
});

describe("oracleid:", () => {
  const everyNumber = CATALOGUE.printings.map(({ n }) => n);
  const cards = CATALOGUE.printings.filter(({ n }) => n !== TWO_CARDS);

  it("finds the printings of that card, and with a minus sign every other printing, those with no oracle ID too (#568)", async () => {
    const ids = fc.oneof(
      { weight: 3, arbitrary: fc.constantFrom(...cards.map(({ card }) => oracleIdOf(card))) },
      fc.constantFrom(syntheticId(TWO_CARDS), "00000000-0000-0000-0000-000000000000"),
      fc.constantFrom(oracleIdOf(8_001), oracleIdOf(8_002)),
      fc.uuid(),
    );
    const typed = fc.array(
      fc.tuple(ids, fc.boolean()).map(([id, capitals]) => (capitals ? id.toUpperCase() : id)),
      { minLength: 3, maxLength: 3 },
    );
    await fc.assert(
      fc.asyncProperty(typed, async (some) => {
        await engines.expectFound(
          some.flatMap((id): [string, Found][] => {
            const same = cards.filter(({ card }) => oracleIdOf(card) === id.toLowerCase());
            const its = same.map(({ n }) => n);
            const others = everyNumber.filter((n) => !its.includes(n));
            return [
              [`oracleid:${id}`, found(its)],
              [`-oracleid:${id}`, found(others)],
              [`-(-oracleid:${id})`, found(its)],
              [`-oracleid:${id} or oracleid:${id}`, found(everyNumber)],
            ];
          }),
        );
      }),
      { ...runs(8), examples: [[[oracleIdOf(cards[0]!.card)]]] },
    );
  });
});
