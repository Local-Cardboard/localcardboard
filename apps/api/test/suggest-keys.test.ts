import { describe, expect, it } from "vitest";
import {
  acronymsOf,
  britishNormalize,
  consonantSkeleton,
  deletes1,
  firstCharMask,
  indexRows,
  KEY_KIND,
  KeyPostings,
  magicPhonetic,
  nameKeys,
  priorOf,
  ROW_KIND,
  suggestKey,
  theStripped,
  vocabOf,
  wordKeys,
  type KeyKind,
  type NameSource,
} from "@/lib/search/suggest-keys";

// Each word, its sound and its consonants as the search daemon's own encoders give them.
const ENCODED = [
  ["thoughtseize", "totsise", "thghtss"],
  ["thotseize", "totsise", "thtss"],
  ["sceptre", "septre", "skptr"],
  ["brainstorm", "brenstorm", "brnstrm"],
  ["knight", "nit", "knght"],
  ["phyrexian", "fireksian", "frksn"],
  ["xenagos", "senagos", "sngs"],
  ["x", "s", "s"],
  ["quietus", "kwitus", "kts"],
  ["aetherflux", "eterfluks", "ethrflks"],
  ["wrath", "rat", "wrth"],
  ["psychosis", "sikosis", "pskss"],
  ["ghoul", "gol", "ghl"],
  ["dodge", "doje", "ddg"],
  ["science", "sinse", "sknk"],
  ["gaea", "gea", "g"],
  ["bookkeeper", "bokiper", "bkpr"],
  ["rhox", "roks", "rhks"],
  ["whirlwind", "wirlwind", "whrlwnd"],
  ["middle", "midl", "mdl"],
  ["cyclonicrift", "siklonikrift", "kklnkrft"],
] as const;

describe("magicPhonetic and consonantSkeleton", () => {
  it("encode representative Magic words and clamp at 64 letters", () => {
    for (const [word, sound, skeleton] of ENCODED) {
      expect(magicPhonetic(word), word).toBe(sound);
      expect(consonantSkeleton(word), word).toBe(skeleton);
    }
    const long = "bcdfg".repeat(14);
    expect(magicPhonetic(long)).toBe("bkdfg".repeat(13).slice(0, 64));
    expect(consonantSkeleton(long)).toBe("bkdfg".repeat(13).slice(0, 64));
  });
});

describe("britishNormalize", () => {
  it("normalizes British spellings and returns null for American, short, or >64-letter words", () => {
    for (const [british, american] of [
      ["armourofshadows", "armorofshadows"],
      ["sceptre", "scepter"],
      ["manoeuvre", "maneuver"],
      ["greyogre", "grayogre"],
      ["defence", "defense"],
      ["jewelledlotus", "jeweledlotus"],
      ["artefact", "artifact"],
      ["plough", "plow"],
      ["colourless", "colorless"],
      ["honourcentre", "honorcenter"],
    ] as const) {
      expect(britishNormalize(british), british).toBe(american);
    }
    expect(britishNormalize("brainstorm")).toBeNull();
    expect(britishNormalize("ore")).toBeNull();
    expect(britishNormalize(`colour${"s".repeat(59)}`)).toBeNull();
  });
});

describe("deletes1", () => {
  it("drops each letter in turn, the first of a double only", () => {
    expect(deletes1("boot")).toEqual(["oot", "bot", "boo"]);
    expect(deletes1("middle")).toEqual(["iddle", "mddle", "midle", "midde", "middl"]);
  });

  it("reads only a word's first 64 letters", () => {
    const long = "abcdefghij".repeat(7);
    const deletes = deletes1(long);
    expect(deletes).toHaveLength(64);
    expect(deletes[0]).toBe(long.slice(1, 64));
    expect(deletes.at(-1)).toBe(long.slice(0, 63));
  });
});

describe("acronymsOf", () => {
  it("gives a name of three to six words its first letters, then with 'and' as 'n'", () => {
    expect(acronymsOf("jace the mind sculptor")).toEqual(["jtms"]);
    expect(acronymsOf("rock and roll")).toEqual(["rar", "rnr"]);
    expect(acronymsOf("marang river regent coil and catch")).toEqual(["mrrcac", "mrrcnc"]);
  });

  it("gives a name of two words or seven none", () => {
    expect(acronymsOf("sol ring")).toEqual([]);
    expect(acronymsOf("one two three four five six seven")).toEqual([]);
  });
});

describe("priorOf", () => {
  it("ranks the five basic lands at 5 and the other basics at 150", () => {
    for (const name of ["Plains", "Island", "Swamp", "Mountain", "Forest"]) {
      expect(priorOf(null, true, name)).toBe(5);
    }
    expect(priorOf(null, true, "Snow-Covered Island")).toBe(150);
    expect(priorOf(null, true, "Wastes")).toBe(150);
  });

  it("keeps a ranked card's prior, and leaves another unranked card unranked", () => {
    expect(priorOf(1200, true, "Island")).toBe(1200);
    expect(priorOf(null, false, "Island")).toBeNull();
  });

  // The ranker takes the logarithm of the rank plus 50, which never ends for -50 or less.
  // Scryfall sends no rank below zero today.
  it("reads a rank below zero as no rank", () => {
    expect(priorOf(0, false, "Storm Crow")).toBe(0);
    for (const rank of [-1, -50, -1000]) {
      expect(priorOf(rank, false, "Storm Crow")).toBeNull();
      expect(priorOf(rank, true, "Island")).toBe(5);
    }
  });
});

describe("firstCharMask", () => {
  it("sets each word's first letter's bit, digits sharing six bits", () => {
    expect(firstCharMask("sol ring")).toBe((1 << 18) | (1 << 17));
    expect(firstCharMask("1996 world champion")).toBe((1 << 27) | (1 << 22) | (1 << 2));
    expect(firstCharMask("0 a")).toBe(firstCharMask("6 a"));
    expect(firstCharMask("5 alarm")).toBe((1 << 31) | 1);
  });
});

describe("theStripped", () => {
  it("finds a name starting 'The ' by what follows", () => {
    expect(theStripped("the one ring", "theonering")).toBe("onering");
    expect(theStripped("theros", "theros")).toBeNull();
    expect(theStripped("the", "the")).toBeNull();
  });
});

const FNV_MASK = (1n << 64n) - 1n;

function fnv1a(text: string): bigint {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & FNV_MASK;
  }
  return hash;
}

const packed = (kind: KeyKind, text: string) =>
  ((BigInt(kind) << 56n) | (fnv1a(text) & ((1n << 56n) - 1n))).toString();

describe("suggestKey", () => {
  it("is the kind in the top byte over FNV-1a's low 56 bits", () => {
    expect(fnv1a("a")).toBe(0xaf63dc4c8601ec8cn);
    expect(fnv1a("foobar")).toBe(0x85944171f73967e8n);
    expect(suggestKey(KEY_KIND.trigram, "a")).toBe("460453808145820812");
    const texts = [
      ...ENCODED.flat(),
      "",
      "é",
      "z".repeat(200),
      // Cover every leading-zero padding bucket in the lower 6 decimal digits.
      "k88922",
      "k6621",
      "k235",
      "k2",
      "k22",
    ];
    for (const kind of Object.values(KEY_KIND)) {
      for (const text of texts) expect(suggestKey(kind, text)).toBe(packed(kind, text));
    }
  });
});

describe("KeyPostings", () => {
  it("gives each key's pairs in one part, so a hash two texts share groups as one key", () => {
    const postings = new KeyPostings();
    for (let id = 0; id < 50; id++) postings.add(KEY_KIND.trigram, "sol", id, 50 - id);
    for (let id = 0; id < 70_000; id++) postings.add(KEY_KIND.wordDelete, `w${id}`, id);
    const parts = [...postings.parts(16_000)];
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.reduce((pairs, part) => pairs + part.keys.length, 0)).toBe(70_050);

    const sol = suggestKey(KEY_KIND.trigram, "sol");
    const holding = parts.filter((part) => part.keys.includes(sol));
    expect(holding).toHaveLength(1);
    const [part] = holding;
    const at = part!.keys.flatMap((key, i) => (key === sol ? [i] : []));
    expect(at.map((i) => part!.ids[i])).toEqual(Array.from({ length: 50 }, (_, id) => id));
    expect(at.map((i) => part!.ranks[i])).toEqual(Array.from({ length: 50 }, (_, id) => 50 - id));

    const last = suggestKey(KEY_KIND.wordDelete, "w69999");
    const lastPart = parts.find((candidate) => candidate.keys.includes(last))!;
    expect(lastPart.ids[lastPart.keys.indexOf(last)]).toBe(69_999);

    // Single-part fast path and empty postings yield exact pairs without partitioning.
    const single = [...postings.parts(100_000)];
    expect(single).toHaveLength(1);
    expect(single[0]!.keys).toHaveLength(70_050);
    expect([...new KeyPostings().parts(100)]).toEqual([]);
  });
});

type Keys = Partial<Record<keyof typeof KEY_KIND, string[]>>;

function keysOf(build: (add: (kind: KeyKind, text: string) => void) => void): Keys {
  const names = Object.fromEntries(Object.entries(KEY_KIND).map(([name, kind]) => [kind, name]));
  const keys: Record<string, string[]> = {};
  build((kind, text) => (keys[names[kind]!] ??= []).push(text));
  return keys;
}

describe("wordKeys", () => {
  it("gives a word less a letter, its first five and six letters less one, its sound and its consonants", () => {
    expect(keysOf((add) => wordKeys("brainstorm", add))).toEqual({
      wordDelete: [
        ...["rainstorm", "bainstorm", "brinstorm", "branstorm", "braistorm"],
        ...["braintorm", "brainsorm", "brainstrm", "brainstom", "brainstor"],
      ],
      prefixDelete: [
        ...["rain", "bain", "brin", "bran", "brai"],
        ...["rains", "bains", "brins", "brans", "brais", "brain"],
      ],
      wordPhonetic: ["brenstorm"],
      wordSkeleton: ["brnstrm"],
      skeletonDelete: ["rnstrm", "bnstrm", "brstrm", "brntrm", "brnsrm", "brnstm", "brnstr"],
    });
  });

  it("gives a short word fewer keys", () => {
    expect(keysOf((add) => wordKeys("ring", add))).toEqual({
      wordDelete: ["ing", "rng", "rig", "rin"],
      wordPhonetic: ["ring"],
      wordSkeleton: ["rng"],
    });
    expect(keysOf((add) => wordKeys("of", add))).toEqual({
      wordPhonetic: ["of"],
      wordSkeleton: ["of"],
    });
    expect(keysOf((add) => wordKeys("a", add))).toEqual({});
  });
});

describe("nameKeys", () => {
  it("gives a two-word name its trigrams, the name less a letter, its sound and consonants", () => {
    expect(
      keysOf((add) => nameKeys({ folded: "solring", spaced: "sol ring", acronyms: [] }, add)),
    ).toEqual({
      trigram: ["sol", "olr", "lri", "rin", "ing"],
      nameDelete: ["olring", "slring", "soring", "soling", "solrng", "solrig", "solrin"],
      namePhonetic: ["solring"],
      nameSkeleton: ["slrng"],
    });
  });

  it("gives a one-word name its trigrams, each once, and a card its acronyms", () => {
    expect(
      keysOf((add) => nameKeys({ folded: "aaaa", spaced: "aaaa", acronyms: [] }, add)),
    ).toEqual({ trigram: ["aaa"] });
    const jace = { folded: "jacethemindsculptor", spaced: "jace the mind sculptor" };
    expect(keysOf((add) => nameKeys({ ...jace, acronyms: ["jtms"] }, add))).toMatchObject({
      namePhonetic: ["jasetemindskulptor"],
      nameSkeleton: ["jkthmndsklptr"],
      acronym: ["jtms"],
    });
  });

  it("handles long names (>64 trigrams), non-ASCII fallback, and edge-case spacing", () => {
    const long = "abcdefghij".repeat(8);
    const longKeys = keysOf((add) => nameKeys({ folded: long, spaced: long, acronyms: [] }, add));
    expect(longKeys.trigram).toEqual([
      "abc",
      "bcd",
      "cde",
      "def",
      "efg",
      "fgh",
      "ghi",
      "hij",
      "ija",
      "jab",
    ]);

    const accented = keysOf((add) =>
      nameKeys({ folded: "aéaé", spaced: "aéaé", acronyms: [] }, add),
    );
    expect(accented.trigram).toEqual(["aéa", "éaé"]);

    // Trailing or double spaces still match two-word nameDelete semantics.
    expect(
      keysOf((add) => nameKeys({ folded: "solring", spaced: "sol  ring", acronyms: [] }, add))
        .nameDelete,
    ).toEqual(["olring", "slring", "soring", "soling", "solrng", "solrig", "solrin"]);
    expect(
      keysOf((add) => nameKeys({ folded: "solring", spaced: "sol ring ", acronyms: [] }, add))
        .nameDelete,
    ).toEqual(["olring", "slring", "soring", "soling", "solrng", "solrig", "solrin"]);
  });
});

function source(name: string, face: string, prior: number | null, more: Partial<NameSource> = {}) {
  const spaced = face
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/ +/g, " ")
    .trim();
  return {
    cardKey: name,
    name,
    face,
    folded: spaced.replaceAll(" ", ""),
    spaced,
    nameMatched: spaced.replaceAll(" ", ""),
    prior,
    basicLand: false,
    rowKind: face === name ? ROW_KIND.card : ROW_KIND.face,
    facePlace: null,
    isFront: false,
    sets: 1,
    gameChanger: false,
    ...more,
  } satisfies NameSource;
}

describe("indexRows", () => {
  it("ranks card names by prior, unranked after, then other printed names; then by name, card, kind and face", () => {
    const godzilla = source("Lightning Bolt", "Godzilla, King of the Monsters", 158, {
      rowKind: ROW_KIND.flavorName,
    });
    const rows = indexRows([
      godzilla,
      source("Contract from Below", "Contract from Below", null),
      source("Fire // Ice", "Ice", 13268, { facePlace: 2 }),
      source("Fire // Ice", "Fire", 13268, { facePlace: 1, isFront: true }),
      source("Fire // Ice", "Fire // Ice", 13268),
      source("Lightning Bolt", "Lightning Bolt", 158),
      source("Island", "Island", null, { basicLand: true }),
      source("Sol Ring", "Sol Ring", 1),
      source("A\u{1F600}", "A\u{1F600}", 500),
      source("A�", "A�", 500),
    ]);
    expect(rows.map(({ rowId }) => rowId)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const ranked = [...rows].sort((a, b) => a.namedRank - b.namedRank);
    expect(ranked.map(({ face, prior }) => [face, prior])).toEqual([
      ["Sol Ring", 1],
      ["Island", 5],
      ["Lightning Bolt", 158],
      ["A�", 500],
      ["A\u{1F600}", 500],
      ["Fire // Ice", 13268],
      ["Fire", 13268],
      ["Ice", 13268],
      ["Contract from Below", null],
      ["Godzilla, King of the Monsters", 158],
    ]);
  });

  it("fills each row's lengths, words and acronyms, the last for a ranked card's own name only", () => {
    const [jace, unranked, face, alias, many] = indexRows([
      source("Jace, the Mind Sculptor", "Jace, the Mind Sculptor", 3255),
      source("Rock and Roll Band", "Rock and Roll Band", null),
      source("The One Ring // Two", "The One Ring", 96),
      source("Lightning Bolt", "The Flash of Lightning", 158, { rowKind: ROW_KIND.printedName }),
      source("Word", "a ".repeat(300), 9),
    ]);
    expect(jace).toMatchObject({
      nameLength: 23,
      faceLength: 23,
      acronyms: ["jtms"],
      wordCount: 4,
      theStripped: null,
    });
    expect(unranked!.acronyms).toEqual([]);
    expect(face).toMatchObject({ acronyms: [], theStripped: "onering", wordCount: 3 });
    expect(alias).toMatchObject({ acronyms: [], theStripped: "flashoflightning" });
    expect(many!.wordCount).toBe(255);
    expect(indexRows([source("A\u{1F600}", "A\u{1F600}", 1)])[0]!.nameLength).toBe(2);
  });
});

describe("vocabOf", () => {
  it("counts each word's rows and the cards whose names start with it, at their best prior", () => {
    const rows = indexRows([
      source("Sol Ring", "Sol Ring", 1),
      source("Sol Talisman", "Sol Talisman", 400),
      source("Ring of Three Wishes", "Ring of Three Wishes", 90_000),
      source("Fire // Ice", "Fire // Ice", 13268),
      source("Fire // Ice", "Fire", 13268, { facePlace: 1 }),
      source("Lightning Bolt", "Godzilla, King of the Monsters", 158, {
        rowKind: ROW_KIND.flavorName,
      }),
      source("Ring Ring", "Ring Ring", null),
    ]);
    const vocab = Object.fromEntries(vocabOf(rows).map(({ word, ...entry }) => [word, entry]));
    expect(Object.keys(vocab)).toEqual([
      ...["fire", "godzilla", "ice", "king", "monsters", "of"],
      ...["ring", "sol", "talisman", "the", "three", "wishes"],
    ]);
    expect(Object.values(vocab).map(({ wordId }) => wordId)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
    ]);
    expect(vocab.sol).toMatchObject({ docFreq: 2, firstCount: 2, firstMinPrior: 1 });
    expect(vocab.ring).toMatchObject({
      docFreq: 3,
      firstCount: 2,
      firstMinPrior: 65535,
      rowIds: [0, 2, 6],
    });
    expect(vocab.fire).toMatchObject({ docFreq: 2, firstCount: 1, firstMinPrior: 13268 });
    expect(vocab.godzilla).toMatchObject({ firstCount: 1, firstMinPrior: 10_000 });
    expect(vocab.king).toMatchObject({ docFreq: 1, firstCount: 0, firstMinPrior: 65535 });
  });
});
