import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { readText, searchedPart } from "@/db/search/refusals";
import type { DisplayOptions } from "@/lib/search/display-options";
import { readAnyLength, type Comparison, type Part, type Term } from "@/lib/search/reader";
import { asNameWord, canonicalValue, readsNoNumber, valueAsRead } from "@/lib/search/words";
import { runs } from "./runs";

// How the reader reads each search word, its comparison and its value. The spellings
// below are written out, never read from words.ts: a law that takes its list from the
// table still holds when the table loses an entry.

const list = (text: string) => text.trim().split(/\s+/);

// Every search word, by the name the site gives it, with the other names Scryfall takes.
const NAMES: Record<string, string[]> = {
  name: ["name"],
  c: list("c color colors colour colours"),
  id: list("id identity ci commander"),
  m: list("m mana"),
  mv: list("mv manavalue cmc"),
  devotion: ["devotion"],
  produces: ["produces"],
  pow: list("pow power"),
  tou: list("tou toughness"),
  pt: list("pt powtou"),
  loy: list("loy loyalty"),
  t: list("t type"),
  o: list("o oracle"),
  fo: list("fo fulloracle"),
  kw: list("kw keyword"),
  ft: list("ft flavor flavour flavortext flavourtext"),
  s: list("s e set edition"),
  cn: list("cn number collector collectornumber"),
  st: list("st settype"),
  oracleid: ["oracleid"],
  b: list("b block"),
  g: list("g group"),
  r: list("r rarity"),
  edhrec: list("edhrec edhrecrank"),
  f: list("f format legal"),
  banned: ["banned"],
  restricted: ["restricted"],
  game: ["game"],
  year: ["year"],
  date: ["date"],
  a: list("a artist"),
  artists: ["artists"],
  wm: list("wm watermark"),
  border: ["border"],
  frame: ["frame"],
  stamp: ["stamp"],
  prints: ["prints"],
  sets: ["sets"],
  paperprints: ["paperprints"],
  papersets: ["papersets"],
  illustrations: ["illustrations"],
  new: ["new"],
  in: ["in"],
  layout: ["layout"],
  is: list("is has not"),
  art: list("art atag arttag"),
  function: list("function otag oracletag"),
  lang: list("lang language"),
  usd: ["usd"],
  usdfoil: list("usdfoil foilusd"),
  shopprice: ["shopprice"],
  shop: ["shop"],
  cube: ["cube"],
  lore: ["lore"],
  eur: ["eur"],
  tix: ["tix"],
  order: list("order sort"),
  direction: list("direction dir"),
  prefer: ["prefer"],
  unique: ["unique"],
  cheapest: ["cheapest"],
  include: ["include"],
  display: ["display"],
};
const WORDS = Object.keys(NAMES);
const EVERY_NAME = WORDS.flatMap((word) => NAMES[word]!.map((typed) => ({ typed, word })));
const namesOf = (words: readonly string[]) => EVERY_NAME.filter(({ word }) => words.includes(word));
const namesButOf = (words: readonly string[]) =>
  EVERY_NAME.filter(({ word }) => !words.includes(word));

const OPTIONS = list("order direction prefer unique include display");
const COLOUR_WORDS = list("c id produces");
const STATS = list("mv pow tou pt loy");
const NO_DATA_NUMBERS = list("eur tix");
const NUMBER_WORDS = [
  ...STATS,
  ...list("cn edhrec year artists prints sets paperprints papersets illustrations"),
  ...list("usd usdfoil shopprice"),
  ...NO_DATA_NUMBERS,
];
// The words that take only `:` and `=`. The display options take only `:`.
const EQUALS_ONLY = list(
  `name t o fo kw ft s st oracleid b g f banned restricted game a wm border frame stamp new
   in layout is art function lang shop cube lore cheapest`,
);
// The words whose names Scryfall reads without each `_` and lone `-` typed in them.
const DROPS_MARKS = list(
  `name t o fo kw ft s st oracleid b g f banned restricted game a wm border frame stamp new
   in layout art function lang cube lore cheapest`,
);

const EQUALITIES: Comparison[] = [":", "="];
const ORDERINGS: Comparison[] = ["!=", "<", "<=", ">", ">="];
const COMPARISONS = [...EQUALITIES, ...ORDERINGS];

const anyCapitals = (text: string) =>
  fc
    .array(fc.boolean(), { minLength: text.length, maxLength: text.length })
    .map((up) => [...text].map((letter, i) => (up[i] ? letter.toUpperCase() : letter)).join(""));

const spelled = <T extends { typed: string }>(names: readonly T[]) =>
  fc
    .constantFrom(...names)
    .chain((name) => anyCapitals(name.typed).map((typed) => ({ ...name, typed })));

// One of the marks `with` holds, and the marks that close it.
const QUOTES = [...'"“”'].flatMap((open) => [...'"“”'].map((close) => open + close));
const SINGLE_QUOTES = [..."'‘’"].flatMap((open) => [..."'‘’"].map((close) => open + close));
const quotePair = fc.constantFrom(...QUOTES, ...SINGLE_QUOTES);
const quoted = (value: string, pair: string) => `${pair[0]}${value}${pair[1]}`;

// Other terms of the search, which a term under test must leave alone.
const OTHERS = [
  ...["t:goblin", "c:r -is:foil", "bolt or shock", "(t:elf or t:goblin) mv<3", 'o:"draw a card"'],
  ...[
    "dragon order:cmc unique:art",
    "lim-dûl include:extras direction:desc",
    "pow>tou prefer:oldest",
  ],
];
const others = fc.constantFrom(...OTHERS);

const read = (text: string) => readAnyLength(text);

function only(text: string): Term {
  const { root, skipped } = read(text);
  if (root?.type !== "term" || skipped.length > 0) {
    throw new Error([`${text} isn't one term`, ...skipped.map(({ reason }) => reason)].join(": "));
  }
  return root;
}

const reasonOf = ({ treatment }: Term) =>
  treatment.kind === "searched" ? undefined : treatment.reason;

// A term as search answers it, wherever it stands and by whichever name it was typed.
const meaning = ({ word, comparison, value, form, exact, negated, treatment }: Term) => ({
  ...{ word, comparison, value, form, exact, negated, treatment },
});
const meanings = (text: string) => {
  const { terms, skipped } = read(text);
  return { terms: terms.map(meaning), skipped: skipped.map(({ reason }) => reason) };
};

// The text of the name word search reads a term as.
const nameWordText = (term: Term) => {
  const name = asNameWord(term) ?? term;
  return name.word === "name" && name.form === "plain" && !name.exact ? name.value : undefined;
};

// What both engines search for: the terms left once the ignored ones and the display
// options are out, and the options that count.
function searched(text: string) {
  const typed = readText(text);
  if (!("reading" in typed)) throw new Error(typed.message);
  const { reading, displayOptions } = typed;
  const part = searchedPart(reading, displayOptions, []);
  return { part: "ok" in part ? part.refusal : outline(part), options: counted(displayOptions) };
}

function outline(part: Part): string {
  if (part.type === "term") {
    const { word, comparison, value, form, exact, negated } = asNameWord(part) ?? part;
    return `${negated ? "-" : ""}${JSON.stringify([word, comparison, value, form, exact])}`;
  }
  const parts = part.parts.map(outline);
  if (parts.length === 1 && !part.negated) return parts[0]!;
  return `${part.negated ? "-" : ""}${part.join}(${parts.join(", ")})`;
}

const counted = ({
  order,
  direction,
  prefer,
  unique,
  unstockedShown,
  extrasShown,
}: DisplayOptions) => ({ order, direction, prefer, unique, unstockedShown, extrasShown });

// Puts `marks` into `text`, each at its place, from the last so the places stay true.
type Insertion = { at: number; mark: string };
const insertions = (marks: readonly string[], most: number, minLength = 1) =>
  fc.array(fc.record({ at: fc.nat(40), mark: fc.constantFrom(...marks) }), {
    minLength,
    maxLength: most,
  });
function withMarks(text: string, marks: readonly Insertion[], first = 0): string {
  return marks.reduce((marked, { at, mark }) => {
    const place = first + (at % (marked.length + 1 - first));
    return marked.slice(0, place) + mark + marked.slice(place);
  }, text);
}

const letters = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), minLength, maxLength });

describe("a search word's name", () => {
  const VALUES = [
    ...list("b wu m 3 goblin mythic dtk modern 84a 1.5 tou even {g} 2021-04 expansion lea foil"),
    ...['"draw a card"', "'goblin'", '"1"', '""', "/^x$/", "/a b/", "+1", "x/y", "a,b", "*"],
  ];
  const values = fc.oneof(
    fc.constantFrom(...VALUES),
    fc.string({ unit: fc.constantFrom(..."abx019.,-+_#*"), minLength: 1, maxLength: 5 }),
  );
  const otherNames = WORDS.filter((word) => word !== "is").flatMap((word) =>
    NAMES[word]!.slice(1).map((typed) => ({ typed, word })),
  );

  it("reads each other name Scryfall takes as the word itself, with every comparison and value (#559)", () => {
    fc.assert(
      fc.property(
        spelled(otherNames),
        fc.constantFrom(...COMPARISONS),
        values,
        fc.constantFrom("", "-"),
        ({ typed, word }, comparison, value, sign) => {
          const rest = `${comparison}${value}`;
          expect(meanings(`${sign}${typed}${rest}`)).toEqual(meanings(`${sign}${word}${rest}`));
        },
      ),
      {
        ...runs(400),
        examples: [
          [{ typed: "colour", word: "c" }, ":", "b", ""],
          [{ typed: "commander", word: "id" }, "<=", "wu", ""],
          [{ typed: "legal", word: "f" }, ":", "modern", "-"],
          [{ typed: "collectornumber", word: "cn" }, "=", "84a", ""],
        ],
      },
    );
    for (const { typed, word } of EVERY_NAME) expect(only(`${typed}=x`).word, typed).toBe(word);
  });

  it("is never called unknown when Scryfall knows it, whatever the value (#559)", () => {
    fc.assert(
      fc.property(
        spelled(EVERY_NAME),
        fc.constantFrom(...EQUALITIES),
        values.filter((value) => value !== '""'),
        ({ typed }, comparison, value) => {
          const [term] = read(`${typed}${comparison}${value}`).terms;
          expect(reasonOf(term!) ?? "").not.toMatch(/unknown search word/);
        },
      ),
      { ...runs(300), examples: [[{ typed: "lore", word: "lore" }, ":", "pest"]] },
    );
  });

  // A hyphen is lone: two together are an em dash, which no word's name holds.
  const marks = insertions(["_", "-", "\u2011"], 3);
  const inName = (typed: string, inserted: readonly Insertion[]) =>
    withMarks(typed, inserted, 1).replace(/--+/g, "-");

  it("drops each underscore and lone hyphen from the names Scryfall drops them from, and no others (#581)", () => {
    fc.assert(
      fc.property(
        spelled(EVERY_NAME),
        marks,
        fc.constantFrom(...EQUALITIES),
        ({ typed, word }, inserted, comparison) => {
          const marked = inName(typed, inserted);
          const term = only(`${marked}${comparison}x`);
          if (DROPS_MARKS.includes(word)) {
            expect(meaning(term)).toEqual(meaning(only(`${word}${comparison}x`)));
          } else {
            const reason = `unknown search word "${marked.toLowerCase()}"`;
            // The reader turns a non-breaking hyphen that stands alone into a hyphen.
            expect(reasonOf(term)?.replaceAll("\u2011", "-")).toBe(
              reason.replaceAll("\u2011", "-"),
            );
          }
        },
      ),
      {
        ...runs(400),
        examples: [
          [{ typed: "flavortext", word: "ft" }, [{ at: 5, mark: "_" }], ":"],
          [{ typed: "otag", word: "function" }, [{ at: 0, mark: "-" }], ":"],
          [{ typed: "pow", word: "pow" }, [{ at: 1, mark: "_" }], "="],
        ],
      },
    );
  });
});

describe("a value Scryfall gives another spelling", () => {
  // Each value with the other spellings Scryfall takes for it.
  const SPELLINGS: Record<string, string[]> = {
    is: list(`
      transform/tdfc augmentation/augment mdfc/modaldfc hybrid/splitmana phyrexian/phyrexia
      indicator/ci multiverseid/multiverse spotlight/story full/fullart hires/highres
      extended/extendedart default/typical/normal/traditional/baseline
      atypical/nondefault/abnormal/nontraditional brawler/brawlcommander
      bikeland/cycleland/bicycleland bondland/crowdland/bbdland/battlebondland bounceland/karoo
      canopyland/canland/canopy creatureland/manland shadowland/snarl tangoland/battleland
      tricycleland/trikeland/triome unique/onlyprint etched/etch/etchedfoil
      buyabox/bab fnm/fridaynightmagic planeswalker_deck/pwdeck
      stamped/planeswalkerstamp/pwstamp bringafriend/baf chocobotrackfoil/chocobotrack
      confettifoil/confetti doublerainbow/doublerainbowfoil dragonscalefoil/dragonscale
      embossed/embossedfoil firstplacefoil/firstplace halofoil/halo metal/metalfoil
      oilslick/oilslickfoil rainbowfoil/rainbow raisedfoil/raised ripplefoil/ripple
      wizardsplaynetwork/wpn universesbeyond/ub notuniversesbeyond/notub surgefoil/surge
      galaxyfoil/galaxy fracturefoil/fracture`),
    order: list("cmc/mv/manavalue power/pow toughness/tou penny/pd"),
    prefer: list("atypical/nondefault universesbeyond/ub notuniversesbeyond/notub"),
    unique: list("prints/printings art/arts"),
    include: list("extras/extra"),
    r: list("common/c uncommon/u rare/r special/s mythic/m bonus/b"),
    frame: list(`1997/classic 2003/modern 2015/m15 old/retro legendary/legend
      extendedart/extended enchantment/nyxtouched/nyx`),
    f: list("commander/edh vintage/t1 legacy/t1.5 standard/t2 penny/pd paupercommander/pdh"),
  };
  const pairs = Object.entries(SPELLINGS).flatMap(([word, entries]) =>
    entries.flatMap((entry) => {
      const [value, ...others] = entry.split("/");
      return others.map((typed) => ({ word, value: value!, typed }));
    }),
  );

  it("is read as that value, in any capitals, and sorts and shows as it does (#48, #581)", () => {
    const inCapitals = (pair: (typeof pairs)[number]) =>
      anyCapitals(pair.typed).map((typed) => ({ ...pair, typed }));
    const check = ({ word, value, typed }: (typeof pairs)[number], name: string) => {
      const term = only(`${name}:${typed}`);
      expect(term.treatment, `${name}:${typed}`).toEqual({ kind: "searched" });
      expect(canonicalValue(word, term.value), `${name}:${typed}`).toBe(value);
      expect(searched(`goblin ${name}:${typed}`).options).toEqual(
        searched(`goblin ${name}:${value}`).options,
      );
    };
    for (const pair of pairs) for (const name of NAMES[pair.word]!) check(pair, name);
    fc.assert(
      fc.property(
        fc.constantFrom(...pairs).chain(inCapitals),
        fc.constantFrom("sort", "order"),
        (pair, order) => check(pair, pair.word === "order" ? order : NAMES[pair.word]!.at(-1)!),
      ),
      runs(100),
    );
    expect(searched("goblin order:mv").options.order).toBe("cmc");
  });
});

describe("the marks in a word's value", () => {
  // What each of these words drops from its value, and marks it keeps, as measured on
  // Scryfall (#581, #608, LOC-150). JavaScript's \s and a zero-width space are spaces.
  const SPACES = [
    ...["\t", "\n", "\v", "\f", " ", "\u00a0", "\u1680", "\u2000", "\u2003", "\u200a"],
    ...["\u200b", "\u202f", "\u205f", "\u3000", "\ufeff", "\r", "\u2028"],
  ];
  const DASHES = ["_", "-", "\u2011", ".", "–", "—"];
  const FRAME_MARKS = [..."!$%&*,/:;<>?@[\\]`{|}()"];
  const VALUES: Record<string, { values: string[]; drops: string[]; keeps: string[] }> = {
    is: {
      values: list(`surgefoil judge_gift arena_league player_rewards media_insert set_promo
        intro_pack planeswalker_deck foil etched dual shockland prerelease`),
      drops: ["_", "-", "\u2011"],
      keeps: [],
    },
    st: {
      values: list(`expansion from_the_vault premium_deck duel_deck draft_innovation
        treasure_chest core promo`),
      drops: [...DASHES, ...SPACES],
      keeps: [..."·;#+=^~\u0085"],
    },
    layout: {
      values: list(`transform modal_dfc double_faced_token art_series reversible_card
        front_card normal saga`),
      drops: [...DASHES, ...SPACES],
      keeps: [...",;#+=^~\u0085"],
    },
    frame: {
      values: list("showcase extendedart 1997 legendary shatteredglass future"),
      drops: [...DASHES, ...FRAME_MARKS, ...SPACES],
      keeps: [..."#+=^~\u0085"],
    },
    prefer: {
      values: list("oldest newest usd-low usd-high promo atypical"),
      drops: DASHES,
      keeps: [..." ,;#+=^~\u0085"],
    },
  };
  const markedValue = (word: string, marks: (found: (typeof VALUES)[string]) => string[]) => {
    const found = VALUES[word]!;
    return fc.record({
      word: fc.constant(word),
      value: fc.constantFrom(...found.values),
      inserted: insertions(marks(found), 4),
      // Marks of the kind that doesn't open the value stand inside it.
      pair: fc.constantFrom(...QUOTES, ...SINGLE_QUOTES),
      inside: fc.array(fc.nat(40), { maxLength: 2 }),
    });
  };
  const quotedValue = ({ word, value, inserted, pair, inside }: Marked, otherMarks: boolean) => {
    const other = pair[0] === "'" || "‘’".includes(pair[0]!) ? "“" : "’";
    const marks = otherMarks ? inside.map((at) => ({ at, mark: other })) : [];
    const typed = withMarks(value, [...inserted, ...marks]);
    return `${word}:${quoted(typed, pair)}`;
  };
  type Marked = {
    word: string;
    value: string;
    inserted: Insertion[];
    pair: string;
    inside: number[];
  };
  const quotedWords = list("st layout frame prefer");

  it("go where Scryfall drops them, so the value is the one without them (#581, #608, LOC-150)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...quotedWords).chain((word) => markedValue(word, ({ drops }) => drops)),
        (marked) => {
          const term = only(quotedValue(marked, true));
          expect(term.treatment).toEqual({ kind: "searched" });
          expect(canonicalValue(marked.word, term.value)).toBe(marked.value);
        },
      ),
      {
        ...runs(400),
        examples: [
          [marked("layout", "modal_dfc", [{ at: 2, mark: "." }])],
          [marked("st", "duel_deck", [{ at: 4, mark: "–" }])],
          [marked("st", "duel_deck", [{ at: 0, mark: "\t" }])],
          [marked("frame", "showcase", [{ at: 4, mark: "\u00a0" }])],
          [marked("prefer", "usd-low", [{ at: 3, mark: "—" }])],
        ],
      },
    );
  });

  const marked = (word: string, value: string, inserted: Insertion[]): Marked => ({
    ...{ word, value, inserted },
    pair: '""',
    inside: [],
  });

  it("stay where Scryfall keeps them, so the value is unknown (#608)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...quotedWords).chain((word) => markedValue(word, ({ keeps }) => keeps)),
        (kept) => {
          expect(only(quotedValue(kept, false)).treatment.kind).toBe("unknown");
        },
      ),
      runs(200),
    );
    for (const typed of ["r:my_thic", "f:mod-ern", "game:pa_per", "order:c-mc", "stamp:o_val"]) {
      expect(only(typed).treatment.kind, typed).toBe("unknown");
    }
  });

  it("go from an is: value typed with an underscore or a lone hyphen (#581)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("is", "has", "not"),
        markedValue("is", ({ drops }) => drops),
        (word, { value, inserted }) => {
          const typed = withMarks(value, inserted, 1).replace(/--+/g, "-");
          const term = only(`${word}:${typed}`);
          expect(term.treatment).toEqual({ kind: "searched" });
          expect(canonicalValue("is", term.value)).toBe(value);
        },
      ),
      { ...runs(200), examples: [["is", marked("is", "surgefoil", [{ at: 5, mark: "_" }])]] },
    );
  });

  it("go from a set's code or name after s: and in: (#581, #608, LOC-150)", () => {
    const drops = [...DASHES, ...SPACES];
    fc.assert(
      fc.property(
        fc.constantFrom("s", "e", "set", "in"),
        fc.oneof(fc.constantFrom("dtk", "lea", "10e", "secretlair"), letters(3, 8)),
        insertions(drops, 4),
        quotePair,
        (typedWord, value, inserted, pair) => {
          const term = only(`${typedWord}:${quoted(withMarks(value, inserted), pair)}`);
          expect(valueAsRead(term.word, term.value)).toBe(value);
        },
      ),
      { ...runs(200), examples: [["s", "dtk", [{ at: 1, mark: "\t" }], '""']] },
    );
    expect(valueAsRead("s", "d\u0085tk")).toBe("d\u0085tk");
  });
});

describe("a term search can't answer", () => {
  // Terms that take the value or the word's data from us, each by every spelling.
  const NO_DATA = [
    ...["is:resource", "is:englishart", "is:fwb", "is:spikey", "is:artistmisprint", "is:worthy"],
    ...["is:invitational", "is:covered", "is:spellbook", "is:conjureonly", "is:oddframe"],
    ...["is:translucent", "is:newinpauper", "is:rebalanced", "lore:pest", "cube:vintage", "eur:1"],
    ...["eur:abc", "tix:0.5", "new:language", "in:ja", "in:japanese", "cheapest:eur"],
    ...["cheapest:tix", "order:eur", "order:tix", "order:review", "prefer:eur-low"],
    ...["prefer:tix-high", "display:grid"],
  ];
  const spelling = fc.constantFrom(...NO_DATA).chain((text) => {
    const [word, value] = text.split(":") as [string, string];
    const names = NAMES[word]!;
    // `_` goes from an is: value, `=` reads as `:` but for a display option.
    const values =
      word === "is"
        ? insertions(["_"], 2, 0).map((marks) => withMarks(value, marks))
        : fc.constant(value);
    const comparisons = fc.constantFrom(...(OPTIONS.includes(word) ? [":"] : EQUALITIES));
    return fc
      .tuple(fc.constantFrom("", "-"), fc.constantFrom(...names), comparisons, values)
      .chain(([sign, name, comparison, typed]) =>
        anyCapitals(`${name}${comparison}${typed}`).map((term) => `${sign}${term}`),
      );
  });

  // The search with the term before it, after it and, but for a display option, in brackets.
  const beside = (rest: string, term: string, place: number, option: boolean) =>
    place === 0
      ? `${term} ${rest}`
      : place === 1 || option
        ? `${rest} ${term}`
        : `${rest} (${term})`;
  const isOption = (text: string) => OPTIONS.includes(read(text).terms[0]!.word);

  it("for want of data is ignored with the reason, by every spelling, and changes nothing else (#96, #559)", () => {
    fc.assert(
      fc.property(spelling, others, fc.nat(2), (text, rest, place) => {
        expect(only(text).treatment.kind, text).toBe("no-data");
        expect(reasonOf(only(text)), text).toMatch(/\w{3}/);
        expect(searched(beside(rest, text, place, isOption(text)))).toEqual(searched(rest));
      }),
      {
        ...runs(200),
        examples: [
          ["has:resource", "t:goblin", 1],
          ["-not:resource", "t:goblin", 0],
          ["lore:pest", "t:goblin", 1],
        ],
      },
    );
  });

  // Only names and the type line and text words run a pattern.
  const TAKES_PATTERNS = list("name t o fo ft");
  const patterns = fc.constantFrom("/./", "/foil/", "/^x$/", "/a\\/b/", "/a b/", "/1/", "/\\d+/");

  it("for its pattern is ignored, unless the word runs patterns (#40)", () => {
    const plain = [...TAKES_PATTERNS, ...COLOUR_WORDS, ...list("cube lore eur tix display")];
    fc.assert(
      fc.property(
        spelled(namesButOf(plain)),
        patterns,
        fc.constantFrom("", "-"),
        others,
        fc.nat(2),
        ({ typed, word }, pattern, sign, rest, place) => {
          const text = `${sign}${typed}:${pattern}`;
          const term = only(text);
          expect(term).toMatchObject({ word, form: "regex", value: pattern.slice(1, -1) });
          expect(reasonOf(term)).toBe(`${word}: takes no pattern`);
          expect(searched(beside(rest, text, place, isOption(text)))).toEqual(searched(rest));
        },
      ),
      {
        ...runs(300),
        examples: [
          [{ typed: "is", word: "is" }, "/foil/", "", "t:goblin", 1],
          [{ typed: "has", word: "is" }, "/foil/", "-", "t:goblin", 1],
        ],
      },
    );
    for (const { typed } of namesOf(TAKES_PATTERNS)) {
      expect(only(`${typed}:/^x$/`), typed).toMatchObject({
        ...{ form: "regex", value: "^x$" },
        treatment: { kind: "searched" },
      });
    }
  });

  // The words that keep the quote marks in a value, which none of their values holds.
  const UNQUOTED: Record<string, string[]> = {
    is: list("foil surgefoil dual contentwarning resource"),
    order: list("cmc mv name usd"),
    direction: list("asc desc"),
    unique: list("prints art cards"),
    include: list("extras unstocked"),
  };
  const quotedOption = fc.constantFrom(...Object.keys(UNQUOTED)).chain((word) =>
    fc.record({
      name: fc.constantFrom(...NAMES[word]!),
      comparison: fc.constantFrom(...(word === "is" ? EQUALITIES : [":"])),
      value: fc.oneof(fc.constantFrom(...UNQUOTED[word]!), letters(1, 6), fc.constant("a b")),
    }),
  );

  it("for its quote marks is ignored after is:, order:, direction:, unique: and include: (#581, #597)", () => {
    fc.assert(
      fc.property(
        quotedOption,
        quotePair,
        fc.constantFrom("", "-"),
        others,
        fc.boolean(),
        ({ name, comparison, value }, pair, sign, rest, before) => {
          const text = `${sign}${name}${comparison}${quoted(value, pair)}`;
          expect(reasonOf(only(text)), text).toBe(`${only(text).word}: takes no quoted value`);
          expect(searched(before ? `${text} ${rest}` : `${rest} ${text}`)).toEqual(searched(rest));
        },
      ),
      {
        ...runs(300),
        examples: [
          [{ name: "is", comparison: ":", value: "foil" }, '""', "", "t:goblin", false],
          [{ name: "unique", comparison: ":", value: "prints" }, '""', "", "t:goblin", false],
          [{ name: "sort", comparison: ":", value: "cmc" }, "“”", "", "t:elf order:usd", false],
        ],
      },
    );
  });

  it("isn't a quoted prefer: value, which is read as the value without quote marks (#597)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...list("best oldest newest promo default atypical usd-low ub")),
        quotePair,
        others,
        (value, pair, rest) => {
          expect(searched(`${rest} prefer:${quoted(value, pair)}`)).toEqual(
            searched(`${rest} prefer:${value}`),
          );
        },
      ),
      runs(50),
    );
    expect(searched('goblin prefer:"oldest"').options.prefer).toBe("oldest");
  });
});

describe("is:, has: and not:", () => {
  const values = list(`partner foil surgefoil dual watermark spikey resource zzz bikeland ub
    judge_gift etched commander mdfc`);

  it("read = as they read a colon (#130)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("is", "has", "not").chain((typed) => anyCapitals(typed)),
        fc.oneof(fc.constantFrom(...values), letters(1, 6)),
        fc.constantFrom("", "!", ".a", "--", "_"),
        fc.constantFrom("", "-"),
        (typed, value, tail, sign) => {
          const [equals, ...rest] = meanings(`${sign}${typed}=${value}${tail}`).terms;
          const [colon, ...same] = meanings(`${sign}${typed}:${value}${tail}`).terms;
          expect(rest).toEqual(same);
          expect({ ...equals, comparison: ":" }).toEqual(colon);
          // not: is a negated is:, so a minus sign before it undoes it.
          const negated = (sign === "-") !== (typed.toLowerCase() === "not");
          expect(colon).toMatchObject({ word: "is", negated });
        },
      ),
      { ...runs(200), examples: [["is", "partner", "", ""]] },
    );
    for (const typed of ["is=partner", "has=watermark", "not=foil"]) {
      expect(only(typed).treatment, typed).toEqual({ kind: "searched" });
    }
  });
});

describe("a colour word's value", () => {
  it("is plain text up to the next space or bracket, slashes too (#580)", () => {
    const value = fc
      .tuple(
        fc.constantFrom("/", "/", "/", "b", "2"),
        fc.string({ unit: fc.constantFrom(...'wubrgcm///.-_|"[] ()'), maxLength: 8 }),
      )
      .map((parts) => parts.join(""));
    fc.assert(
      fc.property(
        spelled(namesOf(COLOUR_WORDS)),
        fc.constantFrom(...COMPARISONS),
        value,
        ({ typed, word }, comparison, text) => {
          const [term] = read(`${typed}${comparison}${text}`).terms;
          expect(term).toMatchObject({
            ...{ word, comparison, form: "plain" },
            value: text.split(/[ ()]/)[0],
          });
        },
      ),
      {
        ...runs(300),
        examples: [
          [{ typed: "c", word: "c" }, ":", "/b/"],
          [{ typed: "id", word: "id" }, ":", "/b r/"],
          [{ typed: "produces", word: "produces" }, "=", "/g/"],
        ],
      },
    );
    for (const { typed } of namesOf(COLOUR_WORDS)) {
      expect(only(`${typed}:/b/`).treatment, typed).toEqual({ kind: "searched" });
    }
  });
});

describe("a number word's value", () => {
  const numberNames = namesOf(NUMBER_WORDS);
  // Each stat a number compares with, by its spellings.
  const SIDES = list("pow power tou toughness pt powtou loy loyalty mv manavalue cmc");
  const SIDE_OF = new Map(
    STATS.flatMap((stat) => NAMES[stat]!.map((typed): [string, string] => [typed, stat])),
  );
  const isNumber = (value: string) => /^(?:-?[\d.]*[\d.]|[*xyz])$/i.test(value);

  it("ends after its number or the longest spelling of the stat it names, for every number word (#628)", () => {
    const longer = (typed: string) =>
      SIDES.filter((side) => typed.toLowerCase().startsWith(side)).sort(
        (a, b) => b.length - a.length,
      )[0];
    const start = fc.oneof(
      { arbitrary: fc.constantFrom(...SIDES).chain(anyCapitals), weight: 4 },
      { arbitrary: fc.constantFrom("1", "0.5", "-2", "12", "x", "*"), weight: 1 },
    );
    const rest = fc.oneof(
      fc.constantFrom("x", "ghness", "er", "alty", "value", "1", "-", "!", "=", ">", "or", "s x"),
      fc.string({ unit: fc.constantFrom(..."abglhtouv1!=+#:"), minLength: 1, maxLength: 4 }),
    );
    fc.assert(
      fc.property(
        spelled(numberNames),
        fc.constantFrom(...COMPARISONS),
        start,
        rest,
        ({ typed }, comparison, value, tail) => {
          const side = SIDE_OF.has(value.toLowerCase());
          // The tail must not lengthen the stat's spelling or the number.
          fc.pre(side ? longer(value + tail)!.length === value.length : !/^[\d.]/.test(tail));
          expect(meanings(`${typed}${comparison}${value}${tail}`)).toEqual(
            meanings(`${typed}${comparison}${value} ${tail}`),
          );
        },
      ),
      {
        ...runs(400),
        examples: [
          [{ typed: "usd", word: "usd" }, ">", "tou", "x"],
          [{ typed: "edhrec", word: "edhrec" }, "<=", "power", "er"],
        ],
      },
    );
  });

  // How Scryfall answers a number word, written a second time: with a number or a stat it
  // compares, and otherwise it ignores the term after `:` and `=` and reads it as a name
  // word after any other comparison. A plus sign before a number finds nothing there.
  type Answer = "compares" | "ignores" | "finds nothing" | "a name word" | "no data";
  function answer(word: string, comparison: Comparison, value: string, inQuotes: boolean): Answer {
    const equality = comparison === ":" || comparison === "=";
    const noData = NO_DATA_NUMBERS.includes(word);
    const parity = word === "mv" && /^(?:even|odd)$/i.test(value);
    const plus = /^\+[\d.*xyz]/i.test(value);
    const compared = parity || (!inQuotes && (isNumber(value) || SIDE_OF.has(value.toLowerCase())));
    if (equality) {
      if (noData) return "no data";
      // A collector number is text as well as a number.
      if (word === "cn" || compared) return "compares";
      return "ignores";
    }
    if (parity && comparison === "!=") return "compares";
    if (inQuotes || parity) return "a name word";
    if (noData && (plus || compared)) return "no data";
    if (plus) return "finds nothing";
    return compared ? "compares" : "a name word";
  }
  function answered(term: Term): Answer {
    const { kind } = term.treatment;
    if (kind === "no-data") return "no data";
    if (kind !== "searched") return "ignores";
    if (asNameWord(term)) return "a name word";
    return readsNoNumber(term) ? "finds nothing" : "compares";
  }

  const values = fc.oneof(
    fc.constantFrom("1", "0", ".5", "-1", "1.5.2", "2461449600", "*", "x", "Y", "z", "."),
    fc.constantFrom("+1", "+0", "+.5", "+*", "+x", "+Z", "+1.5.2", "+99999999999", "+1e"),
    fc.constantFrom("er", "even", "odd", "EVEN", "ev", "+er", "-", "abc", "wex", "ish", "!", "="),
    fc.constantFrom(...SIDES),
  );

  it("is a number, a stat, or else a name word or ignored, as Scryfall has it (#76, #600, #641, LOC-26, LOC-69)", () => {
    fc.assert(
      fc.property(
        spelled(numberNames),
        fc.constantFrom(...COMPARISONS),
        values,
        fc.option(quotePair, { nil: undefined }),
        fc.constantFrom("", "-"),
        ({ typed, word }, comparison, value, pair, sign) => {
          // A word compared with itself, and a year that is no year, have rules of their own.
          fc.pre(SIDE_OF.get(value.toLowerCase()) !== word && word !== "year");
          const text = `${sign}${typed}${comparison}${pair ? quoted(value, pair) : value}`;
          const [term, ...rest] = read(text).terms;
          expect(answered(term!), text).toBe(answer(word, comparison, value, pair !== undefined));
          if (answered(term!) === "a name word") {
            expect(rest).toEqual([]);
            expect(nameWordText(term!)).toBe(text.slice(sign.length));
          }
        },
      ),
      {
        ...runs(1000),
        examples: [
          [{ typed: "pow", word: "pow" }, "=", "+1", undefined, ""],
          [{ typed: "mv", word: "mv" }, ">", "+3", undefined, ""],
          [{ typed: "pow", word: "pow" }, "=", "1", '""', ""],
          [{ typed: "usd", word: "usd" }, ":", "5", '""', ""],
          [{ typed: "eur", word: "eur" }, ">", ".", '""', ""],
          [{ typed: "tix", word: "tix" }, "<", ".", "''", ""],
          [{ typed: "cn", word: "cn" }, ">", "ish", '""', ""],
          [{ typed: "pow", word: "pow" }, ">", "er", undefined, ""],
          [{ typed: "mv", word: "mv" }, "!=", "even", undefined, ""],
        ],
      },
    );
  });

  it("with a plus sign or in quotes leaves the rest of the search alone after : and = (#76, #600)", () => {
    const words = numberNames.filter(
      ({ word }) => word !== "cn" && !NO_DATA_NUMBERS.includes(word),
    );
    const ignored = fc.oneof(
      fc.constantFrom("+1", "+0", "+.5", "+x", "+*"),
      fc
        .tuple(fc.constantFrom("1", "abc", "+1", "tou"), quotePair)
        .map(([v, pair]) => quoted(v, pair)),
    );
    fc.assert(
      fc.property(
        spelled(words),
        fc.constantFrom(...EQUALITIES),
        ignored,
        others,
        fc.nat(2),
        ({ typed }, comparison, value, rest, place) => {
          const text = `${typed}${comparison}${value}`;
          expect(reasonOf(only(text)), text).toMatch(/is in quotes$|has a plus sign$/);
          expect(searched(beside(rest, text, place))).toEqual(searched(rest));
        },
      ),
      runs(200),
    );
    function beside(rest: string, term: string, place: number) {
      return [`${term} ${rest}`, `${rest} ${term}`, `${rest} (${term})`][place]!;
    }
  });
});

describe("a comparison a word doesn't take", () => {
  // The value shop: and include:unstocked keep: they are ours, so a slip gets a warning.
  const warns = (word: string, value: string) =>
    word === "shop" || (word === "include" && value.toLowerCase() === "unstocked");
  const values = fc.oneof(
    fc.constantFrom("", "land", "ire", "cmc", "extras", "unstocked", "prints", "1", "goblin", "ja"),
    fc.constantFrom("a:b", "=x", "desc", "foil", "!", "usd-low", "vintage"),
    letters(1, 6),
  );

  it("makes the whole term one name word, with no warning (LCB-168, LOC-138)", () => {
    fc.assert(
      fc.property(
        spelled(namesOf([...EQUALS_ONLY, ...OPTIONS])),
        fc.constantFrom(...ORDERINGS),
        values,
        fc.constantFrom("", "-"),
        others,
        ({ typed, word }, comparison, value, sign, rest) => {
          // `<=x` is another comparison than `<` and a value of `=x`.
          fc.pre(!(value.startsWith("=") && !comparison.endsWith("=")));
          fc.pre(!(word === "shop" && value === ""));
          const text = `${typed}${comparison}${value}`;
          const term = only(`${sign}${text}`);
          if (warns(word, value)) {
            expect(term.treatment.kind, text).toBe("unknown");
            return;
          }
          expect(term.treatment, text).toEqual({ kind: "searched" });
          expect(nameWordText(term), text).toBe(text);
          expect(term.negated).toBe(sign === "-");
          expect(searched(`${rest} ${text}`).options).toEqual(searched(rest).options);
        },
      ),
      {
        ...runs(500),
        examples: [
          [{ typed: "is", word: "is" }, ">", "land", "", "t:goblin"],
          [{ typed: "t", word: "t" }, ">", "goblin", "", "t:goblin"],
          [{ typed: "order", word: "order" }, ">", "cmc", "", "t:goblin"],
          [{ typed: "include", word: "include" }, ">", "extras", "", "t:goblin"],
          [{ typed: "lang", word: "lang" }, "!=", "ja", "", "t:goblin"],
          [{ typed: "cube", word: "cube" }, ">", "foo", "-", "t:goblin"],
        ],
      },
    );
  });

  it("reads quote marks after it as part of the name word (LOC-138)", () => {
    const words = namesOf([...EQUALS_ONLY, ...OPTIONS]).filter(
      ({ word }) => word !== "shop" && word !== "include",
    );
    fc.assert(
      fc.property(
        spelled(words),
        fc.constantFrom(...ORDERINGS),
        fc.oneof(fc.constant(""), letters(1, 6)),
        quotePair,
        ({ typed }, comparison, value, pair) => {
          const text = `${typed}${comparison}${quoted(value, pair)}`;
          expect(only(text).treatment, text).toEqual({ kind: "searched" });
          expect(nameWordText(only(text)), text).toBe(text);
        },
      ),
      { ...runs(200), examples: [[{ typed: "t", word: "t" }, ">", "", '""']] },
    );
  });

  it("never sets a display option: only a colon does (#786, LCB-168)", () => {
    const settings = [
      ...["include unstocked", "include extras", "include extra", "unique prints", "unique art"],
      ...["order cmc", "sort usd", "direction desc", "dir desc", "prefer oldest", "prefer newest"],
    ].map((setting) => setting.split(" ") as [string, string]);
    fc.assert(
      fc.property(
        fc.constantFrom(...settings),
        fc.constantFrom(...COMPARISONS.filter((comparison) => comparison !== ":")),
        others,
        fc.nat(2),
        fc.constantFrom("", "-"),
        ([word, value], comparison, rest, place, sign) => {
          const text = `${sign}${word}${comparison}${value}`;
          const search = [`${text} ${rest}`, `${rest} ${text}`, `${rest} (goblin ${text})`][place]!;
          expect(searched(search).options, search).toEqual(searched(rest).options);
          const { terms } = read(text);
          const warned = terms.every(({ treatment }) => treatment.kind !== "searched");
          expect(warned || nameWordText(terms[0]!) === text.slice(sign.length), text).toBe(true);
          if (comparison === "=") expect(warned, text).toBe(true);
        },
      ),
      {
        ...runs(300),
        examples: [
          [["include", "unstocked"], "=", "t:goblin", 1, ""],
          [["include", "extras"], ">", "t:goblin", 1, ""],
        ],
      },
    );
  });
});

describe("a word Scryfall doesn't know", () => {
  const known = new Set(EVERY_NAME.map(({ typed }) => typed));
  // `or` and `and` join terms only when they stand alone.
  const unknown = fc
    .oneof(letters(1, 10), fc.constantFrom("toug", "raritys", "drag", "def", "orders", "isx", "po"))
    .filter((word) => !known.has(word));
  const values = fc.oneof(
    fc.constantFrom("5", "on", "", "1.5", "x", "a:b", "é", "+1", "_"),
    letters(1, 5),
  );

  it("is ignored with a warning after : and =, and a name word of the whole term after any other comparison (LCB-168)", () => {
    fc.assert(
      fc.property(unknown, fc.constantFrom(...COMPARISONS), values, (word, comparison, value) => {
        const text = `${word}${comparison}${value}`;
        if (EQUALITIES.includes(comparison)) {
          fc.pre(value !== "");
          expect(reasonOf(only(text)), text).toBe(`unknown search word "${word}"`);
        } else {
          expect(only(text).treatment, text).toEqual({ kind: "searched" });
          expect(nameWordText(only(text)), text).toBe(text);
        }
      }),
      {
        ...runs(400),
        examples: [
          ["drag", "<=", "on"],
          ["def", ">=", "5"],
          ["def", "!=", "5"],
        ],
      },
    );
  });
});

describe("the sets an s: value lists", () => {
  // Between commas, with commas at the end left out and spaces round a set dropped.
  const items = fc.array(
    fc.tuple(
      fc.oneof(
        { arbitrary: fc.constantFrom("dtk", "m19", "zzz", "khans of tarkir", "d.tk"), weight: 6 },
        { arbitrary: fc.constant(""), weight: 1 },
      ),
      fc.constantFrom("", " ", "  ", "\t"),
      fc.constantFrom("", " ", "\u00a0"),
    ),
    { minLength: 1, maxLength: 5 },
  );

  it("are each set between its commas, and one left blank ignores the term (#635)", () => {
    fc.assert(
      fc.property(items, fc.nat(3), quotePair, (sets, commas, pair) => {
        const typed = sets.map(([set, before, after]) => before + set + after).join(",");
        const value = typed + ",".repeat(commas);
        fc.pre(value !== "");
        // One set or more, each with something but spaces in it, then any commas.
        const everySetNamed = /^\s*[^\s,][^,]*(?:,\s*[^\s,][^,]*)*,*$/.test(value);
        const text = `s:${quoted(value, pair)}`;
        expect(only(text).treatment.kind, text).toBe(everySetNamed ? "searched" : "unknown");
      }),
      {
        ...runs(300),
        examples: [
          [
            [
              ["dtk", "", ""],
              ["m19", "", ""],
            ],
            0,
            '""',
          ],
        ],
      },
    );
  });
});
