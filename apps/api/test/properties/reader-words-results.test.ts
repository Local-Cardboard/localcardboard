import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { openTestDatabase, resetScryfall, resetShops, resetTags, type TestDatabase } from "../db";
import { syntheticId } from "../scryfall-fixtures";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import {
  editedLine,
  importSnapshot,
  importTags,
  searchLine,
  searchLines,
  setListLines,
  setsLines,
  suggestSetLines,
  textLines,
} from "../search-fixtures";
import { runs } from "./runs";

// What a term finds, in Postgres and in the search daemon alike, against the printings
// the test itself picks from the fixtures.

const daemonAvailability = daemonTestGate("test/properties/reader-words-results.test.ts");

const list = (text: string) => text.trim().split(/\s+/);

// Scryfall's promo types, as is: takes them (#91, #92, #559), written out so a value the
// words table loses is still searched here.
const PROMO_TYPES = list(`
  prerelease release buyabox giftbox gameday fnm judgegift league arenaleague playerrewards
  mediainsert instore convention setpromo intropack planeswalkerdeck starterdeck
  startercollection beginnerbox datestamped stamped playtest
  boosterfun boxtopper brawldeck bringafriend bundle chocobotrackfoil commanderparty
  commanderpromo concept confettifoil cosmicfoil dazzlefoil dossier doubleexposure
  doublerainbow draculaseries draftweekend dragonscalefoil duels embossed event
  facetfoil ffi ffii ffiii ffiv ffix ffv ffvi ffvii ffviii ffx ffxi ffxii ffxiii
  ffxiv ffxv ffxvi firstplacefoil gilded gleaminggold godzillaseries halofoil
  headliner imagine invisibleink japanshowcase jpwalker magnified manafoil metal
  moonlitland neonink oilslick openhouse plastic playpromo portrait poster
  premiereshop promopack rainbowfoil raisedfoil ravnicacity resale ripplefoil
  schinesealtart scroll serialized setextension silverfoil silverscroll
  singularityfoil sldbonus sourcematerial standardshowdown stepandcompleat
  storechampionship textured themepack thick tourney upsidedown upsidedownback vault
  wizardsplaynetwork glossy surgefoil galaxyfoil fracturefoil universesbeyond
`);
const PROMO_PRINTINGS = 7;
// Each promo type is on its own combination of seven printings, so no two find the same.
const promoTypesOn = (printing: number) =>
  PROMO_TYPES.filter((_, i) => ((i + 1) >> printing) % 2 === 1);

// Real and made-up names that hold the marks a name word drops and keeps.
const MADE_UP_NAMES = [
  ...['Henzie "Toolbox" Torre', "Urza's Saga", "+2 Mace", "Circle of Protection: Red"],
  ...["Drag·on Bolt", "Question Elemental?", "C#-Major = Bolt^~", "B.F.M. (Big Furry Monster)"],
  ...["Bolt★", "Boltdragon"],
];
const shock = searchLine("Shock");
const madeUp = (n: number, changes: Record<string, unknown>) =>
  editedLine(shock, n, { oracle_id: syntheticId(5000 + n), ...changes });

const printingLines = [
  // Without the one printing here that no search shows.
  ...[...searchLines, ...textLines, ...setsLines].filter(
    (line) => !/"content_warning": ?true/.test(line),
  ),
  ...MADE_UP_NAMES.map((name, i) => madeUp(700 + i, { name })),
  ...list("usg uds ulg dgm bro dtk pdtk ktk pktk tktk 4ed cmd").map((set, i) =>
    madeUp(720 + i, { set, name: `Set Card ${set}` }),
  ),
  ...Array.from({ length: PROMO_PRINTINGS }, (_, i) =>
    madeUp(740 + i, { name: `Promo ${i}`, promo_types: promoTypesOn(i) }),
  ),
  madeUp(750, { name: "Promo None", promo_types: undefined }),
];

interface Face {
  name: string;
  oracle_text?: string;
  flavor_text?: string;
}
interface Printing extends Face {
  id: string;
  set: string;
  layout: string;
  type_line: string;
  artist?: string;
  promo_types?: string[];
  card_faces?: Face[];
}
const printings = printingLines.map((line) => JSON.parse(line) as Printing);
const idsOf = (which: (printing: Printing) => boolean) =>
  printings
    .filter(which)
    .map(({ id }) => id)
    .sort();
const EVERY = idsOf(() => true);

const setLines = [
  ...new Map(
    [...setListLines, ...suggestSetLines].map((line) => [
      (JSON.parse(line) as { id: string }).id,
      line,
    ]),
  ).values(),
];

let database: TestDatabase;
let daemon: RunningDaemon | undefined;

beforeAll(async () => {
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await resetTags(database);
  await importSnapshot(database, { sets: setLines, printings: printingLines });
  await importTags(
    database,
    [
      { id: syntheticId(9001), kind: "function", slug: "burn", taggings: ["Lightning Bolt"] },
      { id: syntheticId(9002), kind: "art", slug: "dragon", taggings: ["Boltwing Marauder"] },
    ],
    printingLines,
  );
  if (daemonAvailability.skip) return;
  daemon = await startSearchDaemon(daemonAvailability.requireBinary(), "lcb-reader-words-");
  await verified(database, daemon.checkedGeneration());
});

afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    await daemon?.stop();
  } finally {
    await resetTags(database);
    await closeDaemonDatabase(database);
  }
});

type Engine = "Postgres" | "the daemon";

async function answer(text: string, engine: Engine, extras = true) {
  vi.stubEnv("LCB_SEARCH_SOCKET", engine === "Postgres" ? "" : daemon!.socket);
  vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  const shown = `unique:prints include:unstocked${extras ? " include:extras" : ""}`;
  const result = await search(database.db, { text: `${text} ${shown}`, pageSize: 500 });
  if (!result.ok) throw new Error(`${engine} refused ${text}: ${result.message}`);
  return {
    ids: result.cards.map((card) => card.printing.scryfallId).sort(),
    warnings: result.warnings.map(({ kind, reason }) => `${kind}: ${reason}`),
  };
}

const engines = (): Engine[] => (daemon ? ["the daemon", "Postgres"] : ["Postgres"]);

// The printings both engines find, with no warning.
async function finds(text: string, extras = true): Promise<string[]> {
  const answers = [];
  for (const engine of engines()) answers.push(await answer(text, engine, extras));
  for (const { ids, warnings } of answers) {
    expect(warnings, text).toEqual([]);
    expect(ids, `${text}: the engines differ`).toEqual(answers[0]!.ids);
  }
  return answers[0]!.ids;
}

const insertMarks = (text: string, marks: readonly { at: number; mark: string }[], first = 0) =>
  marks.reduce((marked, { at, mark }) => {
    const place = first + (at % (marked.length + 1 - first));
    return marked.slice(0, place) + mark + marked.slice(place);
  }, text);
const insertions = (marks: readonly string[], maxLength: number, minLength = 0) =>
  fc.array(fc.record({ at: fc.nat(60), mark: fc.constantFrom(...marks) }), {
    minLength,
    maxLength,
  });

// The text between quote marks it doesn't hold, or undefined when it holds both kinds.
const inQuotes = (text: string) =>
  !/["“”]/.test(text) ? `"${text}"` : !/['‘’]/.test(text) ? `'${text}'` : undefined;

// Each mark of a card's name or text with the other ways to type it.
const TYPED: Record<string, readonly string[]> = {
  "'": ["'", "‘", "’", "’"],
  '"': ['"', "“", "”"],
  "—": ["—", "–", "--"],
};
const respell = (text: string, picks: readonly number[]) =>
  [...text]
    .map((letter, i) => {
      const ways = TYPED[letter] ?? [letter];
      return ways[picks[i % picks.length]! % ways.length]!;
    })
    .join("");
const picks = fc.array(fc.nat(11), { minLength: 1, maxLength: 8 });

describe("a name word", () => {
  // What Scryfall drops from a name and a name word: accents, spaces and these marks.
  const DROPPED = new Set("!\"$%&'()*,-./:;<>?@[\\]_`{|}…«»¿¡®꞉、–—‘’“”\u2011\u0085\u200b ");
  const bare = (text: string) =>
    [...text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")]
      .filter((letter) => !DROPPED.has(letter))
      .join("")
      .toLowerCase();

  const INSERTED = [..."…«»¿¡®꞉、–—‘’“”,.;?!%&*'_-", ..."#+=^~·★"];
  const word = fc
    .record({
      name: fc.constantFrom(...printings.map(({ name }) => name), ...MADE_UP_NAMES),
      start: fc.nat(30),
      length: fc.integer({ min: 1, max: 9 }),
      inserted: insertions(INSERTED, 2),
    })
    .map(({ name, start, length, inserted }) => {
      const from = start % name.length;
      // Up to a space or a bracket, which end a plain value, from a character that opens none.
      const piece = name.slice(from, from + length).replace(/[\s()]+/g, "");
      return insertMarks(piece.replace(/^["'/]+/, ""), inserted, 1);
    })
    // name: comes before it, and two colons together find nothing (#651).
    .filter((text) => text !== "" && !`:${text}`.includes("::") && !/^["'‘’“”/]/.test(text));
  // A word of letters and digits alone is looked up in the name without any mark, so
  // dragon finds Drag·on Bolt too, though the word doesn't hold the mark. These are left out.
  const lettersAlone = (text: string) => text.replace(/[^a-z0-9]/g, "");
  const runsOverAKeptMark = (typed: string) =>
    /^[a-z0-9]*$/.test(typed) &&
    printings.some(
      ({ name }) => lettersAlone(bare(name)).includes(typed) && !bare(name).includes(typed),
    );

  it("finds the names that hold it, marks Scryfall drops aside (#558, #598, #615, #616, #617)", async () => {
    await fc.assert(
      fc.asyncProperty(word, async (typed) => {
        fc.pre(!runsOverAKeptMark(bare(typed)));
        expect(await finds(`name:${typed}`), typed).toEqual(
          idsOf(({ name }) => bare(name).includes(bare(typed))),
        );
      }),
      {
        ...runs(120),
        examples: [["+"], ["drag·on"], ["fire、ice"], ["b\u2011\u2011olt"], ["bolt’"], ["+2–m"]],
      },
    );
  });

  it("of nothing but marks Scryfall drops changes no search (#572, #598, #617)", async () => {
    // Neither quote marks nor a dash that would open a phrase or a minus sign.
    const marks = fc
      .string({ unit: fc.constantFrom(..."…«»¿¡®꞉、–—%&,.;?’"), minLength: 1, maxLength: 4 })
      .filter((text) => !/^’.*’/.test(text));
    const alone = fc.oneof(marks, fc.constantFrom("‘", "’", "“", "”", "'", "–", "—", "--"));
    const rests = fc.constantFrom("bolt", "t:creature", "-bolt", "o:damage");
    await fc.assert(
      fc.asyncProperty(rests, alone, async (rest, typed) => {
        expect(await finds(`${rest} ${typed}`), typed).toEqual(await finds(rest));
      }),
      {
        ...runs(40),
        examples: [
          ["bolt", "–"],
          ["bolt", "’"],
          ["bolt", "、"],
        ],
      },
    );
  });

  it("typed exactly finds each card of that name or with a face of it, however its marks are typed (#558)", async () => {
    const names = printings.flatMap(({ name, card_faces }) => [
      name,
      ...(card_faces ?? []).map((face) => face.name),
    ]);
    const marked = names.filter((name) => /['"]/.test(name));
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.constantFrom(...names), fc.constantFrom(...marked)),
        picks,
        insertions([..."…«»、–—,.!"], 2),
        async (name, ways, inserted) => {
          const text = inQuotes(insertMarks(respell(name, ways), inserted));
          fc.pre(text !== undefined);
          expect(await finds(`!${text}`), text).toEqual(
            idsOf((printing) =>
              [printing.name, ...(printing.card_faces ?? []).map((face) => face.name)].some(
                (own) => bare(own) === bare(name),
              ),
            ),
          );
        },
      ),
      {
        ...runs(60),
        examples: [
          ["Urza's Saga", [2], []],
          ['Henzie "Toolbox" Torre', [1, 2], []],
        ],
      },
    );
  });
});

describe("a piece of a card's text", () => {
  // Every stretch of a line round a quote mark or a dash, with the word that searches it.
  const facesOf = (printing: Printing) => printing.card_faces ?? [printing];
  const around = (word: string, id: string, text: string | undefined) =>
    (text ?? "").split("\n").flatMap((line) =>
      // A ~ stands for the card, and a \ makes the next character plain.
      /[~\\]/.test(line)
        ? []
        : [...line.matchAll(/['"—]/g)].map(({ index }) => ({ word, id, line, index })),
    );
  const marks = printings.flatMap((printing) => [
    ...facesOf(printing).flatMap((face) => around("fo", printing.id, face.oracle_text)),
    ...facesOf(printing).flatMap((face) => around("ft", printing.id, face.flavor_text)),
    ...around("t", printing.id, printing.type_line),
    ...around("name", printing.id, printing.name),
  ]);
  const byWord = list("fo ft t name").map((word) => marks.filter((mark) => mark.word === word));

  it("finds the card however its quote marks and dashes are typed, as a phrase or a pattern (#558, #572, #598, #609)", async () => {
    const piece = fc
      .oneof(...byWord.map((found) => fc.constantFrom(...found)))
      .chain((mark) => fc.tuple(fc.constant(mark), fc.nat(9), fc.nat(9), picks, fc.boolean()));
    await fc.assert(
      fc.asyncProperty(piece, async ([{ word, id, line, index }, before, after, ways, pattern]) => {
        const text = line.slice(Math.max(0, index - before), index + 1 + after);
        const typed = respell(text, ways);
        const escaped = typed.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
        // A pattern of ft: reads the front face alone, and an exact piece of a name its marks.
        const asPattern = pattern || word === "name";
        const value = asPattern ? `/${escaped}/` : inQuotes(typed);
        const straight = asPattern
          ? `/${text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}/`
          : (inQuotes(text) ?? value);
        fc.pre(value !== undefined);
        const ids = await finds(`${word}:${value}`);
        expect(ids, value).toEqual(await finds(`${word}:${straight}`));
        const front = printings.find((printing) => printing.id === id)!.card_faces === undefined;
        if (word !== "ft" || !asPattern || front) expect(ids, value).toContain(id);
      }),
      runs(80),
    );
    const hex = idsOf(({ name }) => name === "Lim-Dûl's Hex");
    expect(await finds("name:/lim-dûl’s/")).toEqual(hex);
    expect(await finds("t:“creature – human”")).toEqual(await finds('t:"creature — human"'));
  }, 60_000);
});

describe("a set word's value", () => {
  // Each set by its code, and by its name and nicknames, squashed or not.
  const SETS: Record<string, string[]> = {
    usg: ["Urza's Saga", "urzassaga", "saga"],
    uds: ["Urza's Destiny", "destiny"],
    dgm: ["Dragon's Maze"],
    bro: ["The Brothers' War", "brotherswar"],
    dtk: ["Dragons of Tarkir", "dragons"],
    ktk: ["Khans of Tarkir", "khans"],
    lea: ["Limited Edition Alpha", "alpha", "a"],
    "4ed": ["Fourth Edition", "fourth", "4e"],
    tecc: ["Lorwyn Eclipsed Commander Tokens"],
    tecl: ["Lorwyn Eclipsed Tokens"],
  };
  const codes = Object.keys(SETS);
  const inSets = (sets: readonly string[]) => idsOf(({ set }) => sets.includes(set));
  // Sets' names besides, for the words that take any of the three alike.
  const named = fc
    .constantFrom(...codes)
    .chain((code) => fc.tuple(fc.constant(code), fc.constantFrom(...SETS[code]!)));
  const inCode = fc.constantFrom(...codes).map((code): [string, string] => [code, code]);
  const SPACES = [" ", "\t", "\u00a0", "\u200b", "\u3000", "\ufeff"];
  const DROPS = ["_", "-", "\u2011", ".", "–", "—", "'", "‘", "’", ...SPACES];

  it("names the same set after s: with the marks Scryfall drops from it (#558, #581, #608, LOC-150)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(inCode, named),
        insertions(DROPS, 3, 1),
        fc.constantFrom("s", "e", "set", "edition"),
        async ([code, value], inserted, word) => {
          const text = `${word}:"${insertMarks(value, inserted)}"`;
          expect(await finds(text), text).toEqual(inSets([code]));
        },
      ),
      {
        ...runs(60),
        examples: [
          [["dtk", "dtk"], [{ at: 1, mark: "\t" }], "s"],
          [["dtk", "dtk"], [{ at: 1, mark: "_" }], "s"],
          [["dtk", "dtk"], [{ at: 1, mark: "." }], "s"],
        ],
      },
    );
  });

  it("names the same set after in: with those marks (#581, #608, LOC-150)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(inCode, named),
        insertions(DROPS, 3, 1),
        async ([code, value], inserted) => {
          const text = `in:"${insertMarks(value, inserted)}"`;
          expect(await finds(text), text).toEqual(await finds(`in:${code}`));
        },
      ),
      runs(40),
    );
    expect(await finds("in:dtk")).toEqual(inSets(["dtk"]));
  });

  it("names the same block or group after b: and g: with any apostrophe in the name (#572)", async () => {
    const apostrophes = insertions(["'", "‘", "‘", "’"], 3, 1);
    await fc.assert(
      fc.asyncProperty(
        named,
        apostrophes,
        fc.constantFrom("b", "g", "block", "group"),
        async ([code, value], inserted, word) => {
          const typed = insertMarks(value.replaceAll("'", ""), inserted);
          expect(await finds(`${word}:"${typed}"`), typed).toEqual(await finds(`${word}:${code}`));
        },
      ),
      { ...runs(60), examples: [[["usg", "Urza's Saga"], [{ at: 4, mark: "‘" }], "b"]] },
    );
    expect(await finds("b:usg")).toEqual(inSets(["usg", "uds", "ulg"]));
    expect(await finds("g:dtk")).toEqual(inSets(["dtk", "pdtk"]));
  });

  // Whether extras show in a search with no include:extras. The only ones here are
  // tokens, and a set shows its own when it is named by its code (#167).
  const EXTRA_SETS = list("tecc tecl");
  const TOKEN_NAMES = idsOf(({ layout, set }) => layout === "token" || EXTRA_SETS.includes(set));

  it("lists sets between commas, each found and shown as it is alone, in any order (#635)", async () => {
    const item = fc.oneof(
      { arbitrary: inCode, weight: 3 },
      { arbitrary: named, weight: 2 },
      { arbitrary: fc.constantFrom<[string, string]>(["", "zzz"], ["", "no such set"]), weight: 1 },
    );
    const spaces = fc.constantFrom("", " ", "  ");
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(item, spaces, spaces), { minLength: 1, maxLength: 5 }),
        fc.nat(3),
        async (items, commas) => {
          const sets = items.map(([[code]]) => code);
          const typed = items.map(([[, value], before, after]) => before + value + after).join(",");
          const text = `s:"${typed}${",".repeat(commas)}"`;
          expect(await finds(text), text).toEqual(inSets(sets));
          expect(await finds(`-${text}`), text).toEqual(idsOf(({ set }) => !sets.includes(set)));
          const byCode = items.some(
            ([[code, value]]) => value === code && EXTRA_SETS.includes(code),
          );
          expect(await finds(text, false), text).toEqual(
            inSets(sets).filter((id) => byCode || !TOKEN_NAMES.includes(id)),
          );
        },
      ),
      {
        ...runs(40),
        examples: [
          [
            [
              [["dtk", "dtk"], "", ""],
              [["ktk", "ktk"], "", ""],
            ],
            0,
          ],
        ],
      },
    );
  }, 60_000);
});

describe("a number word's value", () => {
  const WORDS = list(`mv cmc manavalue pow power tou toughness pt loy cn number edhrec year artists
    prints sets paperprints papersets illustrations usd usdfoil shopprice`);

  it("with a plus sign finds no printing after any comparison but : and =, and every one negated (#76)", async () => {
    const value = fc.constantFrom("+1", "+0", "+.5", "+3", "+x", "+*", "+1.5.2", "+99999999999");
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...WORDS),
        fc.constantFrom("!=", "<", "<=", ">", ">="),
        value,
        async (word, comparison, typed) => {
          expect(await finds(`${word}${comparison}${typed}`)).toEqual([]);
          expect(await finds(`-${word}${comparison}${typed}`)).toEqual(EVERY);
        },
      ),
      { ...runs(40), examples: [["mv", ">", "+3"]] },
    );
  });
});

describe("a comparison a word can't answer", () => {
  // Number words with no number, words that take only a colon or an equals sign, words we
  // have no data for, and words Scryfall doesn't know.
  const NAMES = list(`pow power tou mv cn year usd shopprice eur tix t type o kw ft name s f is not
    lang frame cube lore order sort unique include drag def d`);

  it("searches names for the whole term, with no warning (#641, LCB-168, LOC-26, LOC-69, LOC-138)", async () => {
    const value = fc.oneof(
      fc.constantFrom("er", "ish", "land", "ragon", "ev", "abc", "ire", "oltdragon"),
      fc.constantFrom('""', "'.'", '"1"', "“er”", "'5'"),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...NAMES),
        fc.constantFrom("<", ">", "<=", ">=", "!="),
        value,
        async (word, comparison, typed) => {
          const text = `${word}${comparison}${typed}`;
          // A name word drops every mark here but the =, which few names hold.
          const name = text.replace(/[<>!"'“”.]/g, "");
          expect(await finds(text), text).toEqual(await finds(`name:${name}`));
        },
      ),
      {
        ...runs(50),
        examples: [
          ["is", ">", "land"],
          ["d", ">", "ragon"],
          ["def", ">=", "5"],
        ],
      },
    );
    expect(await finds("d>ragon")).toContain(idsOf(({ name }) => name === "Boltdragon")[0]);
  });
});

describe("a control character in a value", () => {
  // Every one but the spaces: a tab, line feeds, a carriage return and U+0085.
  const CONTROLS = [
    ...Array.from({ length: 0x1f }, (_, i) => i + 1),
    ...Array.from({ length: 0x21 }, (_, i) => i + 0x7f),
  ]
    .filter((code) => !(code >= 0x09 && code <= 0x0d) && code !== 0x85)
    .map((code) => String.fromCharCode(code));
  const control = fc.constantFrom(...CONTROLS, "\x01", "\x08", "\x0e", "\x1f", "\x7f", "\x9f");
  const at = fc.nat(12);
  const held = (value: string, k: string, place: number) =>
    insertMarks(value, [{ at: place, mark: k }]);

  it("names no artist and no card, so the search finds nothing (#583)", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("a:rush", "artist:moeller", "name:bolt", "", "a:foster"),
        control,
        at,
        async (term, k, place) => {
          const [word, value] = term === "" ? ["", "bolt"] : term.split(":");
          const prefix = word === "" ? "" : `${word}:`;
          expect(await finds(prefix + value!)).not.toEqual([]);
          expect(await finds(prefix + held(value!, k, place))).toEqual([]);
        },
      ),
      runs(40),
    );
  });

  it("names no keyword and no tag, so the term is ignored with a warning (#583)", async () => {
    const terms = ["kw:flying", "keyword:haste", "function:burn", "otag:burn", "art:dragon"];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...terms),
        control,
        at,
        fc.boolean(),
        async (term, k, place, besideItself) => {
          const [word, value] = term.split(":") as [string, string];
          const rest = besideItself ? term : "bolt";
          const others = await finds(rest);
          expect(others).not.toEqual([]);
          for (const engine of engines()) {
            const text = `${rest} ${word}:${held(value, k, place)}`;
            const { ids, warnings } = await answer(text, engine);
            expect(warnings, engine).toEqual([expect.stringMatching(/^unknown: (?:unknown|no) /)]);
            expect(ids, engine).toEqual(others);
          }
        },
      ),
      runs(40),
    );
  });
});

describe("is: with a promo type of Scryfall's card data", () => {
  it("finds exactly the printings of that promo type, has: too, and not: and a minus sign the others (#559)", async () => {
    // Every promo type, each alone on its own combination of the printings.
    expect(new Set(PROMO_TYPES).size).toBe(PROMO_TYPES.length);
    expect(2 ** PROMO_PRINTINGS).toBeGreaterThan(PROMO_TYPES.length);
    for (const promoType of PROMO_TYPES) {
      const inData = idsOf(({ promo_types }) => promo_types?.includes(promoType) === true);
      const others = EVERY.filter((id) => !inData.includes(id));
      expect(inData, promoType).not.toEqual([]);
      expect(await finds(`is:${promoType}`), promoType).toEqual(inData);
      expect(await finds(`-is:${promoType}`), promoType).toEqual(others);
    }
    const some = fc.constantFrom(...PROMO_TYPES);
    await fc.assert(
      fc.asyncProperty(some, some, async (one, other) => {
        const has = (promoType: string) =>
          idsOf(({ promo_types }) => promo_types?.includes(promoType) === true);
        expect(await finds(`has:${one} is:${other}`)).toEqual(
          has(one).filter((id) => has(other).includes(id)),
        );
        expect(await finds(`not:${one}`)).toEqual(EVERY.filter((id) => !has(one).includes(id)));
      }),
      runs(20),
    );
  }, 60_000);
});
