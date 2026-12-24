import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { search } from "@/db/search/engine";
import { resetScryfall, resetShops, openTestDatabase, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import { loadPrintings, loadSets, setListLines } from "../search-fixtures";
import { runs } from "./runs";
import { madeUp, onDaemon, onPostgres, type Path } from "./sql-words-a-cards";

// What a name word, an exact name, a quoted phrase and a: find, against a second reading
// of the same rules written out here, on Postgres and on the search daemon alike.

const daemon = daemonTestGate("test/properties/sql-words-a-names.test.ts");

// Each letter as a name word reads it, capitals too, and the marks it drops (research note
// §2, "Marks in a name word"). Any other character must be in the name.
const LETTERS: Record<string, string> = {
  ...{ æ: "ae", ð: "d", đ: "d", ø: "o", þ: "th", ß: "ss", ħ: "h", ı: "i", ĳ: "ij", ĸ: "k" },
  ...{ ŀ: "l", ł: "l", ŉ: "n", ŋ: "ng", œ: "oe", ŧ: "t", é: "e", û: "u", ó: "o", ż: "z", ç: "c" },
  ...{ Æ: "ae", Ð: "d", Đ: "d", Ø: "o", Þ: "th", ẞ: "ss", Ħ: "h", İ: "i", Ĳ: "ij", Ŀ: "l", Ł: "l" },
  ...{ Ŋ: "ng", Œ: "oe", Ŧ: "t", É: "e", Û: "u", Ó: "o", Ż: "z", Ç: "c" },
};
const DROPPED = [..." !\"$%&'()*,-./:;<>?@[\\]_`{|}…«»¿¡®꞉、–—‘’“”\u2011"];
const KEPT = [..."#+=^~★†×½"];

function reading(text: string): string {
  return [...text.normalize("NFC")]
    .map((character) =>
      DROPPED.includes(character) ? "" : (LETTERS[character] ?? character.toLowerCase()),
    )
    .join("");
}

const lettersAndDigits = (text: string) => reading(text).replace(/[^a-z0-9]/g, "");

interface MadeUpNames {
  faces: string[];
  // The card's own flavour name, or one for each face.
  flavor?: string | (string | undefined)[];
  artist: string;
}

const wholeName = ({ faces }: MadeUpNames) => faces.join(" // ");
const wholeFlavor = ({ flavor }: MadeUpNames) =>
  Array.isArray(flavor)
    ? flavor.filter((name) => name !== undefined).join(" // ") || undefined
    : flavor;
const frontFlavor = ({ flavor }: MadeUpNames) => (Array.isArray(flavor) ? flavor[0] : flavor);

const syllable = fc.oneof(
  { weight: 5, arbitrary: fc.constantFrom("bo", "l", "tan", "dr", "ag", "on", "x", "thor", "aes") },
  { weight: 3, arbitrary: fc.constantFrom(...Object.keys(LETTERS)) },
  { weight: 1, arbitrary: fc.constantFrom("Bo", "L", "TH", "2", "7", "ΑΣ") },
);
// No odd space and no accent apart from its letter: an exact name or a quoted phrase misses a
// stored name with one. Nor an empty flavour name, which hides the faces' own. No card is
// known to have any.
const word = fc.string({ unit: syllable, minLength: 1, maxLength: 4 });
const between = fc.oneof(
  { weight: 4, arbitrary: fc.constant(" ") },
  fc.constantFrom("-", "'s ", ", ", " & ", ": ", "...", " — ", ' "', "! ", "®"),
  fc.constantFrom("+", " #", "★", " × "),
);
const name = fc
  .tuple(word, fc.array(fc.tuple(between, word), { maxLength: 2 }))
  .map(([first, rest]) => first + rest.flat().join(""));

// A face of an art card can hold " // " itself (#858).
const faceName = fc.oneof(
  { weight: 5, arbitrary: name },
  { weight: 1, arbitrary: fc.tuple(name, name).map((parts) => parts.join(" // ")) },
);
const printedNames: fc.Arbitrary<MadeUpNames> = fc
  .array(faceName, { minLength: 1, maxLength: 3 })
  .chain((faces) =>
    fc.record({
      faces: fc.constant(faces),
      flavor: fc.oneof(
        { weight: 2, arbitrary: fc.constant(undefined) },
        name,
        fc.tuple(...faces.map(() => fc.option(name, { nil: undefined, freq: 1 }))),
      ),
      artist: name,
    }),
  );

const ROOM = "Mirror Room // Fractured Realm";
const ARTIST = "Bartłomiej Gaweł";
// The names behind the fixes, then others made up from one seed, so a failure's own seed
// is enough to repeat it.
const CARDS: MadeUpNames[] = [
  { faces: ["Bolt"], artist: ARTIST },
  { faces: ["Lim-Dûl's Hex"], artist: "Bjórn Þór & Æ. Straße" },
  { faces: ["Waste Land"], artist: "Ørn" },
  { faces: ["Bjørn"], flavor: "Þór, the Straße", artist: "Łuk Œuvre" },
  { faces: ["Fire", "Ice"], artist: "" },
  { faces: ["Sword of Fire and Ice"], artist: "A. B" },
  { faces: [ROOM, ROOM], artist: ARTIST },
  { faces: ["Zilortha, Strength Incarnate"], flavor: "Godzilla, King of the Monsters", artist: "" },
  { faces: ["Dawn", "Dusk"], flavor: [undefined, "Secret Backside"], artist: "x" },
  { faces: ["Swallow", "Nest"], flavor: ["African Swallow", "European Swallow"], artist: "y" },
  { faces: ["+2 Mace"], flavor: "X", artist: "z" },
  { faces: ["R&D", "Bo & Co.", "X..."], artist: "Ŋ" },
  { faces: ["Greek ΑΣ"], artist: "ΑΣ" },
  ...fc.sample(printedNames, { seed: 806, numRuns: 60 }),
];

const objects = CARDS.map(({ faces, flavor, artist }, n) => {
  const [text, cmc] = ["", 1];
  const perFace = Array.isArray(flavor) ? flavor : [];
  const faced = faces.length > 1 || Array.isArray(flavor);
  return madeUp(n, {
    name: faces.join(" // "),
    artist,
    cmc,
    ...(typeof flavor === "string" && { flavor_name: flavor }),
    ...(faced && {
      layout: "split",
      card_faces: faces.map((face, i) => ({
        name: face,
        type_line: "Instant",
        oracle_text: text,
        flavor_name: perFace[i],
      })),
    }),
  });
});

const numbersOf = (holds: (card: MadeUpNames) => boolean) =>
  CARDS.flatMap((card, n) => (holds(card) ? [n] : []));

let database: TestDatabase;
let running: RunningDaemon;
let paths: [string, Path][];

beforeAll(async () => {
  if (daemon.skip) return;
  const binary = daemon.requireBinary();
  database = await openTestDatabase();
  await resetShops(database);
  await resetScryfall(database);
  await loadSets(database, setListLines);
  await loadPrintings(
    database,
    objects.map((object) => JSON.stringify(object)),
  );
  running = await startSearchDaemon(binary, "lcb-properties-names-");
  await verified(database, running.checkedGeneration());
  vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
  vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  paths = [
    ["Postgres", onPostgres(database)],
    ["the search daemon", onDaemon(database)],
  ];
});

afterAll(async () => {
  vi.unstubAllEnvs();
  try {
    await running?.stop();
  } finally {
    await closeDaemonDatabase(database);
  }
});

// The search finds these printings and its negation every other one, on both paths, with
// no warning.
async function expectSplit(text: string, expected: number[]) {
  for (const [path, find] of paths) {
    for (const typed of [text, `-${text}`]) {
      const { found, warnings } = await find(typed);
      const wanted = CARDS.map((_, n) => expected.includes(n) === (typed === text));
      const named = (keep: (n: number) => boolean) =>
        CARDS.flatMap((card, n) => (keep(n) ? [`${n}: ${JSON.stringify(card)}`] : []));
      expect({
        ...{ path, typed, warnings },
        missed: named((n) => wanted[n]! && !found.includes(n)),
        extra: named((n) => !wanted[n]! && found.includes(n)),
      }).toEqual({ path, typed, warnings: [], missed: [], extra: [] });
    }
  }
}

const printed = CARDS.flatMap((card) =>
  [...card.faces, wholeName(card), wholeFlavor(card), frontFlavor(card)].filter(
    (text) => text !== undefined,
  ),
);

const pieceOf = (texts: readonly string[], maxLength: number) =>
  fc
    .tuple(fc.constantFrom(...texts), fc.nat(), fc.integer({ min: 1, max: maxLength }))
    .map(([text, from, length]) => {
      const characters = [...text];
      const start = from % characters.length;
      return characters.slice(start, start + length);
    });

// The spellings a player can give a letter that read as the letters it holds.
const SPELLINGS = new Map<string, string[]>();
for (const [letter, read] of Object.entries(LETTERS)) {
  SPELLINGS.set(read, [...(SPELLINGS.get(read) ?? []), letter, letter.normalize("NFD")]);
}

// A piece of a name typed again: each letter as it stands, read as ASCII, in another
// spelling or in capitals, and marks put in or left out.
const retyped = (characters: string[]) =>
  fc
    .tuple(
      ...characters.map((character) => {
        const read = reading(character);
        return fc.oneof(
          { weight: 4, arbitrary: fc.constant(character) },
          { weight: 2, arbitrary: fc.constant(read) },
          { weight: 2, arbitrary: fc.constantFrom(read, ...(SPELLINGS.get(read) ?? [])) },
          { weight: 1, arbitrary: fc.constant(character.toUpperCase()) },
          { weight: 1, arbitrary: fc.constantFrom(...DROPPED).map((mark) => character + mark) },
        );
      }),
      fc.oneof(
        { weight: 12, arbitrary: fc.constant("") },
        fc.constantFrom(...KEPT),
        fc.constantFrom("z", "q", "ø"),
      ),
    )
    .map((pieces) => pieces.join(""))
    .filter((text) => text !== "");

const marksAlone = fc.string({ unit: fc.constantFrom(...DROPPED), minLength: 1, maxLength: 3 });

const typedName = (maxLength: number) =>
  fc.oneof(
    { weight: 9, arbitrary: pieceOf(printed, maxLength).chain(retyped) },
    { weight: 1, arbitrary: marksAlone },
  );

// What `name:` reads as one plain word: no space or bracket, and no mark that opens a
// quote or a pattern. Two colons together stay in a word, and no name holds them (#651).
const plainWord = (text: string) => {
  const typed = text.replace(/[\s()]/g, "").replace(/^["“”'‘’/:]+/, "");
  return typed.includes("::") || typed === "" ? "&" : typed;
};
const inQuotes = (text: string) =>
  /["“”]/.test(text) ? `'${text.replace(/['‘’]/g, "")}'` : `"${text}"`;

const holdsWord = (text: string | undefined, typed: string) => {
  if (text === undefined) return false;
  const read = reading(typed);
  return /^[a-z0-9]*$/.test(read)
    ? lettersAndDigits(text).includes(read)
    : reading(text).includes(read);
};

describe.skipIf(daemon.skip)("a name word", () => {
  it("finds the printings whose name or flavour name holds it, whatever its letters, capitals and marks", async () => {
    await fc.assert(
      fc.asyncProperty(typedName(8).map(plainWord), (typed) =>
        expectSplit(
          `name:${typed}`,
          numbersOf(
            (card) => holdsWord(wholeName(card), typed) || holdsWord(wholeFlavor(card), typed),
          ),
        ),
      ),
      {
        ...runs(35),
        // A typed ø (#652), a stored ø and þ (LOC-84), marks alone (#184) and a back face's
        // flavour name (#614).
        examples: [["bølt"], ["bjorn"], ["þór"], ["&"], ["…"], ["backside"], ["ΑΣ"]],
      },
    );
  });

  it("finds a card by its whole name typed as plain words", async () => {
    const readable = CARDS.flatMap((card, n) => {
      const words = wholeName(card).split(" ");
      // Marks and words the search syntax reads for itself.
      const syntax = /["“”'‘’():=<>!\\]|^-|^(?:and|or)$|--/i;
      return words.some((typed) => syntax.test(typed)) ? [] : [{ n, words }];
    });
    expect(readable.filter(({ words }) => words.includes("//")).length).toBeGreaterThan(5);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...readable), async ({ n, words }) => {
        for (const [path, find] of paths) {
          expect({ path, ...(await find(words.join(" "))) }).toEqual({
            ...{ path, warnings: [], found: expect.arrayContaining([n]) },
          });
        }
      }),
      runs(20),
    );
  });
});

describe.skipIf(daemon.skip)("an exact name", () => {
  // The whole name, each face's, each part between separators and the whole flavour name.
  const exactNames = (card: MadeUpNames) =>
    [wholeName(card), ...card.faces, ...wholeName(card).split(" // "), wholeFlavor(card)].filter(
      (text) => text !== undefined,
    );
  const everyExactName = CARDS.flatMap(exactNames);
  const wholeOnes = fc.constantFrom(...everyExactName).map((text) => [...text]);

  it("finds the printings with that whole name, face's name or flavour name, spaces and marks aside", async () => {
    const typed = fc.oneof(
      { weight: 8, arbitrary: wholeOnes.chain(retyped) },
      { weight: 1, arbitrary: pieceOf(everyExactName, 6).chain(retyped) },
      { weight: 1, arbitrary: marksAlone },
    );
    await fc.assert(
      fc.asyncProperty(typed, (text) => {
        const read = reading(text);
        const matches = (card: MadeUpNames) => exactNames(card).some((n) => reading(n) === read);
        // Two colons together stay in the typed name, and no name holds them (#651).
        const never = text.includes("::");
        return expectSplit(
          `!${inQuotes(text)}`,
          numbersOf((card) => !never && (read === "" || matches(card))),
        );
      }),
      {
        ...runs(35),
        // Spaces and marks (#617), a face that holds " // " itself (#858), a flavour name
        // of one letter (LOC-156) and one face's flavour name, which is no whole one (#614).
        examples: [
          ["lim dul's hex"],
          ["wasteland"],
          [ROOM],
          ["x"],
          ["Godzilla, King of the Monsters"],
          ["African Swallow"],
          ["African Swallow // European Swallow"],
          ["GREEK ΑΣ"],
        ],
      },
    );
  });
});

describe.skipIf(daemon.skip)("a quoted phrase", () => {
  // Each capital lowered on its own, and Æ read as ae, on both sides.
  const lowered = (text: string) =>
    [...text].map((letter) => (letter === "İ" ? "i" : letter.toLowerCase())).join("");
  const capitalsAside = (text: string) => lowered(text).replaceAll("æ", "ae");
  const SPACES = [" ", "\t", "\u00a0", "\u3000", "\u200b"];
  const asPhrase = (text: string) =>
    capitalsAside(
      text
        .normalize("NFC")
        .replace(/[‘’]/g, "'")
        .replace(/–|--/g, "—")
        .replaceAll("\u2011", "-")
        .replace(new RegExp(`[${SPACES.join("")}]+`, "g"), " "),
    );

  // A piece of a name as written, then often with its capitals, spaces, or one mark or
  // accent changed.
  const behindFront = CARDS.filter((card) => frontFlavor(card) === undefined).flatMap(
    (card) => wholeFlavor(card) ?? [],
  );
  const phrase = fc
    .oneof(
      { weight: 5, arbitrary: pieceOf(printed, 14) },
      { weight: 1, arbitrary: pieceOf(behindFront, 14) },
    )
    .map((characters) => characters.join("").replaceAll("\\", ""))
    .chain((text) =>
      fc.oneof(
        { weight: 3, arbitrary: fc.constant(text) },
        fc.constant(text.toUpperCase()),
        fc.constant(text.normalize("NFD").replace(/[\u0300-\u036f]/g, "")),
        fc.constant(text.replace(/[-',.&:]/, "")),
        fc.constant(text.replace("-", "\u2011")),
        fc.constant(text.replace("—", "--").replace("'", "’")),
        fc.constantFrom(...SPACES).map((space) => text.replace(" ", space)),
        fc.constantFrom(...SPACES).map((space) => text.replace(" ", ` ${space}`)),
        fc.constant(reading(text)),
      ),
    )
    .filter((text) => text !== "");
  const spacesAlone = fc.string({
    unit: fc.constantFrom(...SPACES),
    minLength: 1,
    maxLength: 5,
  });

  it("finds the printings whose name or front flavour name holds it as written, capitals aside", async () => {
    await fc.assert(
      fc.asyncProperty(phrase, (text) => {
        const typed = inQuotes(text);
        const read = asPhrase(typed.slice(1, -1));
        const holds = (written = "") => capitalsAside(written).includes(read);
        return expectSplit(
          `name:${typed}`,
          numbersOf(
            (card) => read.trim() === "" || holds(wholeName(card)) || holds(frontFlavor(card)),
          ),
        );
      }),
      {
        ...runs(40),
        // Accents and marks kept (#617), and a back face's flavour name alone, whose
        // printing the negated phrase must keep (#617).
        examples: [
          ["lim-dûl"],
          ["lim-dul"],
          ["limdul"],
          ["secret backside"],
          ["african swallow"],
          ["european swallow"],
        ],
      },
    );
  });

  it("changes nothing when it holds spaces alone, and their order neither", async () => {
    const answers = async (text: string) => {
      const request = { text: `${text} include:unstocked`, pageSize: 1_000 };
      const byDaemon = await search(database.db, request);
      vi.stubEnv("LCB_SEARCH_SOCKET", "");
      try {
        return [byDaemon, await search(database.db, request)];
      } finally {
        vi.stubEnv("LCB_SEARCH_SOCKET", running.socket);
      }
    };
    const others = fc.constantFrom("bo", "!wasteland", "t:instant -bo", "r:uncommon", "(x or l)");
    await fc.assert(
      fc.asyncProperty(others, spacesAlone, async (text, spaces) => {
        const [byDaemon, byPostgres] = await answers(`${text} "${spaces}"`);
        const alone = await answers(text);
        expect(byDaemon).toEqual(alone[0]);
        expect(byPostgres).toEqual(alone[1]);
        expect(byPostgres).toMatchObject({
          ok: true,
          warnings: [],
          cards: { length: expect.any(Number) },
        });
      }),
      // A zero-width space, which JavaScript's trim() keeps (LCB-151).
      { ...runs(10), examples: [["bo", "\u200b"]] },
    );
  });
});

describe.skipIf(daemon.skip)("a name pattern", () => {
  // Only ASCII capitals, as the piece holds no other letter, and a pattern keeps accents.
  const asciiLowered = (text: string) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

  it("reads the name alone, never a flavour name", async () => {
    const piece = pieceOf(printed, 6)
      .map((characters) => characters.join("").replace(/[^A-Za-z0-9 ]/g, ""))
      .filter((text) => text !== "");
    await fc.assert(
      fc.asyncProperty(piece, (text) =>
        expectSplit(
          `name:/${text}/`,
          numbersOf((card) => asciiLowered(wholeName(card)).includes(asciiLowered(text))),
        ),
      ),
      { ...runs(25), examples: [["godzilla"], ["swallow"]] },
    );
  });
});

describe.skipIf(daemon.skip)("a:", () => {
  it("finds the printings whose artist holds the typed letters and digits, each letter read as it is in a name", async () => {
    const credits = CARDS.map(({ artist }) => artist).filter((artist) => artist !== "");
    const typed = pieceOf(credits, 12).chain(retyped);
    await fc.assert(
      fc.asyncProperty(typed, (text) => {
        const inQuotesText = inQuotes(text);
        const read = lettersAndDigits(inQuotesText);
        return expectSplit(
          `a:${inQuotesText}`,
          numbersOf(({ artist }) => lettersAndDigits(artist).includes(read)),
        );
      }),
      {
        ...runs(35),
        // ł reads as l, where it was dropped (#843).
        examples: [["bartlomiej gawel"], ["bartomiej gawe"], ["Gaweł"], ["thor"]],
      },
    );
  });
});
