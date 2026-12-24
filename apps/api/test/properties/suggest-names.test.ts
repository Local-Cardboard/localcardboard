import { sql } from "drizzle-orm";
import fc from "fast-check";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { suggestFromDaemon, suggestWhileTyping } from "@/db/search/suggest";
import type { SuggestResponse } from "@/lib/search/suggest-types";
import { openTestDatabase, resetScryfall, resetShops, type TestDatabase } from "../db";
import {
  closeDaemonDatabase,
  daemonTestGate,
  startSearchDaemon,
  verified,
  type RunningDaemon,
} from "../search-daemon-fixture";
import { syntheticId } from "../scryfall-fixtures";
import { editedLine, importSnapshot, suggestCardLines, suggestSetLines } from "../search-fixtures";
import { runs } from "./runs";

// What autocomplete lists for a card name typed in part or with a slip, on 1,359 real cards.
// Each text is asked of Postgres and of the search daemon, which must answer alike.

const daemonAvailability = daemonTestGate("test/properties/suggest-names.test.ts");

// Made-up cards whose two faces start with the same word and are as long as each other.
const TWINS = ["Wuxavel", "Kyzorim", "Jubbaxo", "Quozzeck", "Vyxilon", "Fozhuwa"];
const twinFace = (start: string, side: string) => `${start} ${side}`;
const bolt = suggestCardLines.find((line) => JSON.parse(line).name === "Lightning Bolt")!;
const twinLines = TWINS.map((start, n) =>
  editedLine(bolt, 700 + n, {
    oracle_id: syntheticId(7000 + n),
    // The back face comes first by its letters.
    name: `${twinFace(start, "Sun")} // ${twinFace(start, "Fog")}`,
    edhrec_rank: 100 + n,
  }),
);

type ListedName = { name: string; face: string; folded: string; spaced: string; own: boolean };

describe.skipIf(daemonAvailability.skip)("the names listed for a typed name", () => {
  let database: TestDatabase | undefined;
  let running: RunningDaemon | undefined;
  let listed: ListedName[] = [];

  beforeAll(async () => {
    const binary = daemonAvailability.requireBinary();
    database = await openTestDatabase();
    await resetShops(database);
    await resetScryfall(database);
    const printings = [...suggestCardLines, ...twinLines];
    await importSnapshot(database, { sets: suggestSetLines, printings });
    running = await startSearchDaemon(binary, "lcb-suggest-names-");
    await verified(database, running.checkedGeneration());
    // A card's own names, not its flavour names or those printed in other languages.
    listed = await database.rows<ListedName>(
      sql`SELECT name, face, folded, spaced, row_kind <= 1 AS own FROM card_name_index`,
    );
  });

  beforeEach(() => {
    vi.stubEnv("LCB_SEARCH_SOCKET", running!.socket);
    vi.stubEnv("LCB_SEARCH_FALLBACK", "off");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  afterAll(async () => {
    try {
      await running?.stop();
    } finally {
      await closeDaemonDatabase(database);
    }
  });

  // Checks Postgres's answer and the daemon's, then that they are the same.
  async function eachAnswer(text: string, check: (answer: SuggestResponse) => void) {
    const { db } = database!;
    const fromPostgres = await suggestWhileTyping(db, text);
    const fromDaemon = await suggestFromDaemon(db, text, performance.now() + 5_000);
    check(fromPostgres);
    check(fromDaemon!);
    expect(fromDaemon, text).toEqual(fromPostgres);
  }

  // Texts with the word or in them are left to the test below.
  const typedNames = () =>
    listed.filter(({ own, spaced }) => own && !/\b(?:or|and)\b/.test(spaced));

  const holds = ({ folded }: ListedName, letters: string) => folded.includes(letters);

  function othersThan(card: ListedName): ListedName[] {
    return listed.filter(({ name, face }) => name !== card.name && face !== card.face);
  }

  const isListedAs = (card: ListedName) => (row: { name: string; face: string }) =>
    row.name === card.name || row.face === card.face;

  function named(answer: SuggestResponse, text: string) {
    if (answer.mode !== "name") throw new Error(`${text} reads as search syntax`);
    return answer;
  }

  // #907: `briansotrm` shares too few three-letter runs with Brainstorm, so it gave no names.
  it("hold the card typed with one slip, or two swapped vowels, unless another name holds the text", async () => {
    const card = fc.constantFrom(...typedNames().filter(({ folded }) => folded.length >= 7));
    const typed = card.chain((card) => {
      const text = card.spaced;
      const places = [...text].flatMap((_, at) => (isInsideWord(text, at) ? [at] : []));
      const swaps = places.filter((at) => isLetter(text[at + 1]) && text[at + 1] !== text[at]);
      // Swapping two consonants twice, or parting an h from its consonant, can leave no key
      // the names share: `comamdneer` doesn't find Commandeer.
      const vowels = swaps.filter((at) => /^(?:[aeiou][^hwy]|[^hwy][aeiou])/.test(text.slice(at)));
      const one = fc
        .tuple(fc.constantFrom(...places), fc.constantFrom(dropped, doubled))
        .map(([at, slip]) => slip(text, at));
      const swap = fc.constantFrom(...(swaps.length > 0 ? swaps : [0]));
      const pairs = vowels.flatMap((a) => vowels.filter((b) => b > a + 1).map((b) => [a, b]));
      return fc.record({
        card: fc.constant(card),
        text: fc.oneof(
          one,
          swap.map((at) => swapped(text, at)),
          ...(pairs.length > 0
            ? [
                {
                  weight: 4,
                  arbitrary: fc.constantFrom(...pairs).map((p) => p.reduce(swapped, text)),
                },
              ]
            : []),
        ),
      });
    });
    const example = (text: string, name: string) => [
      { card: listed.find((row) => row.name === name)!, text },
    ];
    await fc.assert(
      fc.asyncProperty(typed, async ({ card, text }) => {
        const letters = text.replaceAll(" ", "");
        fc.pre(!othersThan(card).some((other) => holds(other, letters)));
        await eachAnswer(text, (answer) => {
          const { names } = named(answer, text);
          expect(names.some(isListedAs(card)), `${text} lists ${card.name}`).toBe(true);
        });
      }),
      {
        ...runs(120),
        examples: [
          example("briansotrm", "Brainstorm"),
          example("thoguhtsezie", "Thoughtseize"),
        ] as [{ card: ListedName; text: string }][],
      },
    );
  }, 60_000);

  // #907: `brainstrom` and `blance` listed Brainstorm and Balance first but weren't sure.
  it("start with the card a slip away, surely meant, when no other name is near", async () => {
    const card = fc.constantFrom(...typedNames().filter(({ folded }) => folded.length >= 6));
    const typed = card.chain((card) => {
      const text = card.spaced;
      const places = [...text].flatMap((_, at) =>
        isInsideWord(text, at) && isLetter(text[at + 1]) ? [at] : [],
      );
      return fc.record({
        card: fc.constant(card),
        slip: fc.constantFrom<"swap" | "drop">("swap", "drop"),
        at: fc.constantFrom(...(places.length > 0 ? places : [0])),
      });
    });
    let sure = 0;
    let tried = 0;
    await fc.assert(
      fc.asyncProperty(typed, async ({ card, slip, at }) => {
        const text = (slip === "swap" ? swapped : dropped)(card.spaced, at);
        const letters = text.replaceAll(" ", "");
        fc.pre(letters !== card.folded && letters.length >= 5);
        const others = othersThan(card);
        tried++;
        // Near names: whole ones, and each word of them when a single word was typed.
        const words = text.includes(" ")
          ? []
          : others.flatMap(({ spaced }) => spaced.split(" ").filter((word) => word.length > 2));
        const alone =
          !others.some(
            (other) => holds(other, card.folded) || card.folded.includes(other.folded),
          ) && !others.some((other) => holds(other, letters));
        const none = (within: number) =>
          alone &&
          ![...others.map(({ folded }) => folded), ...words].some(
            (other) => slipsBetween(letters, other, within) <= within,
          );
        const isFirst = none(2);
        // A dropped letter leaves less to go on than a swap, which keeps them all.
        const isSure = slip === "swap" ? isFirst : none(4);
        sure += Number(isSure);
        await eachAnswer(text, (answer) => {
          const { names, confident } = named(answer, text);
          if (isFirst) {
            expect(names[0], text).toSatisfy(isListedAs(card), `${card.name}, listed first`);
          }
          if (isSure) expect(confident, `${text} surely means ${card.name}`).toBe(true);
        });
      }),
      runs(80),
    );
    expect(sure / tried).toBeGreaterThan(0.3);
    for (const [text, name] of [
      ["brainstrom", "Brainstorm"],
      ["blance", "Balance"],
    ] as const) {
      await eachAnswer(text, (answer) => {
        const { names, confident } = named(answer, text);
        expect([names[0]?.name, confident]).toEqual([name, true]);
      });
    }
  }, 60_000);

  // LOC-100: `fact or fiction`, `fact or f` and `exotic or` gave no names.
  it("answer a text with the word or in it only when a name holds it where a word starts", async () => {
    // Each start of each name that reaches past an or which starts a word: "exotic or".
    const starts = listed
      .filter(({ own }) => own)
      .flatMap(({ spaced }) =>
        [...spaced.matchAll(/ or/g)].flatMap(({ index }) =>
          Array.from({ length: spaced.length - index - 2 }, (_, n) =>
            spaced.slice(0, index + 3 + n),
          ),
        ),
      )
      .filter((text) => / or(?: |$)/.test(text));
    const words = [...new Set(listed.flatMap(({ spaced }) => spaced.split(" ")))];
    const pair = fc
      .array(fc.constantFrom(...words), { minLength: 1, maxLength: 3 })
      .chain((some) =>
        fc.nat({ max: some.length }).map((at) => some.toSpliced(at, 0, "or").join(" ")),
      );
    const texts = fc
      .tuple(
        fc.oneof(
          { weight: 3, arbitrary: fc.constantFrom(...starts) },
          pair,
          // An or more, a word less, or a name's end alone.
          fc.constantFrom(...starts).map((text) => text.replace(" or", " or or")),
          fc.constantFrom(...starts).map((text) => text.replace(/^\S+ /, "")),
          fc.constantFrom(...starts).map((text) => text.replace(" or", " xor")),
        ),
        fc.constantFrom(
          (text: string) => text,
          capitalized,
          (text: string) => text.toUpperCase(),
        ),
      )
      .map(([text, inCapitals]) => ({ text: text.trim(), typed: inCapitals(text) }))
      .filter(({ text }) => /\bor\b/.test(text) && text !== "or");
    const seen = { name: 0, syntax: 0 };
    await fc.assert(
      fc.asyncProperty(texts, async ({ text, typed }) => {
        const fitting = listed.filter(({ spaced }) => ` ${spaced}`.includes(` ${text}`));
        const cards = new Set(fitting.map(({ name }) => name));
        seen[cards.size > 0 ? "name" : "syntax"]++;
        await eachAnswer(typed, (answer) => {
          expect(answer.mode, typed).toBe(cards.size > 0 ? "name" : "syntax");
          if (answer.mode === "syntax") return;
          for (const { name } of answer.names) expect(cards, typed).toContain(name);
          expect(answer.names.length, typed).toBe(Math.min(cards.size, 10));
        });
      }),
      {
        ...runs(150),
        examples: ["fact or fiction", "fact or f", "exotic or", "bolt or shock", "m or e"].map(
          (text) => [{ text, typed: text }] as [{ text: string; typed: string }],
        ),
      },
    );
    expect(Math.min(seen.name, seen.syntax)).toBeGreaterThan(20);
  });

  // LOC-140: `inv` listed Invert // Invent by either face.
  it("show a two-faced card by its front face when both faces fit as well", async () => {
    const texts = fc.constantFrom(...TWINS).chain((start) => {
      const word = start.toLowerCase();
      const place = fc.integer({ min: 2, max: word.length - 2 });
      return fc
        .oneof(
          fc.integer({ min: 3, max: word.length }).map((end) => word.slice(0, end)),
          place.map((at) => swapped(word, at)),
          place.map((at) => dropped(word, at)),
        )
        .map((text) => ({ start, text }));
    });
    await fc.assert(
      fc.asyncProperty(texts, async ({ start, text }) => {
        await eachAnswer(text, (answer) => {
          const { names } = named(answer, text);
          const faces = names.filter(({ face }) => face.startsWith(start)).map(({ face }) => face);
          expect(faces, text).toEqual([twinFace(start, "Sun")]);
        });
      }),
      runs(60),
    );
  });
});

const capitalized = (text: string) => text.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

const isLetter = (character: string | undefined) => /^[a-z]$/.test(character ?? "");
const isInsideWord = (text: string, at: number) => isLetter(text[at - 1]) && isLetter(text[at]);

const swapped = (text: string, at: number) =>
  text.slice(0, at) + text.charAt(at + 1) + text.charAt(at) + text.slice(at + 2);
const dropped = (text: string, at: number) => text.slice(0, at) + text.slice(at + 1);
const doubled = (text: string, at: number) => text.slice(0, at) + text.charAt(at) + text.slice(at);

// How many letters dropped, added, changed or swapped with the next turn one text into
// another, or most + 1 when it is more than `most`.
function slipsBetween(from: string, to: string, most: number): number {
  if (Math.abs(from.length - to.length) > most) return most + 1;
  let older: number[] = [];
  let above = Array.from({ length: to.length + 1 }, (_, j) => j);
  for (let i = 1; i <= from.length; i++) {
    const row = [i];
    for (let j = 1; j <= to.length; j++) {
      const change = above[j - 1]! + Number(from[i - 1] !== to[j - 1]);
      const isSwap = i > 1 && j > 1 && from[i - 1] === to[j - 2] && from[i - 2] === to[j - 1];
      row.push(
        Math.min(above[j]! + 1, row[j - 1]! + 1, change, isSwap ? older[j - 2]! + 1 : Infinity),
      );
    }
    if (Math.min(...row) > most && Math.min(...above) > most) return most + 1;
    [older, above] = [above, row];
  }
  return above[to.length]!;
}
