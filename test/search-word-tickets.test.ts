import { describe, expect, it } from "vitest";
import { WORD_GROUPS } from "@/db/search/engine";
import { representativeOrder } from "@/db/search/representative";
import { readSearch } from "@/lib/search/reader";
import { searchWords, type ValueSpec } from "@/lib/search/words";
import { ticketWords } from "./search-words";

// Every entry in the word list whose treatment search can reach: each word, unless
// all its values come from its list, and each listed value.
function entries(): [string, ValueSpec][] {
  return Object.entries(searchWords).flatMap(([word, spec]) => [
    ...(!spec.values || spec.otherValues ? [[word, spec] as [string, ValueSpec]] : []),
    ...Object.entries(spec.values ?? {}).map(
      ([value, valueSpec]) => [`${word}:${value}`, valueSpec] as [string, ValueSpec],
    ),
  ]);
}

// M8's tickets: #37–#50, the three parts #38 was split into, the six #39 was, and
// the five #40 was.
const M8_TICKETS = [
  ...Array.from({ length: 14 }, (_, i) => 37 + i),
  ...[55, 56, 57],
  ...[63, 64, 65, 66, 67, 68],
  ...[70, 71, 72, 73, 74],
];

describe("each unbuilt search word names its ticket", () => {
  it("names an M8 ticket on every unbuilt word and value, and on no other", () => {
    for (const [entry, spec] of entries()) {
      if (spec.built || spec.noData) {
        expect(spec.ticket, entry).toBeUndefined();
      } else {
        expect(M8_TICKETS, entry).toContain(spec.ticket);
      }
    }
  });

  it("names the ticket that lists the word", () => {
    const expected = Object.entries(ticketWords).flatMap(([ticket, list]) =>
      list
        .trim()
        .split(/\s+/)
        .map((entry): [string, number] => [entry, Number(ticket)]),
    );
    const tagged = entries()
      .filter(([, spec]) => spec.ticket !== undefined)
      .map(([entry, spec]): [string, number] => [entry, spec.ticket!]);
    expect(Object.fromEntries(tagged)).toEqual(Object.fromEntries(expected));
  });

  // Many groups add is: words, so two could claim one value, and one group's condition
  // would quietly replace the other's.
  it("routes each built is: word to the one word group that answers it", () => {
    const built = Object.entries(searchWords.is?.values ?? {})
      .filter(([, spec]) => spec.built)
      .map(([value]) => value);
    const answering = WORD_GROUPS.flatMap((group) =>
      Object.keys({ ...group.isWords, ...group.copyIsWords }),
    );
    expect(answering.toSorted()).toEqual(built.toSorted());
  });

  it("routes each word, and each word's value check, to one word group", () => {
    // A copy word's conditions are a word's conditions, and a copy is: word's an is: word's.
    const kinds = [
      ["conditions", "copyConditions"],
      ["checks"],
      ["isWords", "copyIsWords"],
    ] as const;
    for (const kind of kinds) {
      const listed = WORD_GROUPS.flatMap((group) =>
        kind.flatMap((entries) => Object.keys(group[entries] ?? {})),
      );
      const twice = listed.filter((key, index) => listed.indexOf(key) !== index);
      expect(twice, kind.join(" and ")).toEqual([]);
    }
  });

  it("ignores is:englishart for lack of every-language data, like the languages", () => {
    const reading = readSearch("is:englishart in:ru");
    if (!reading.ok || reading.root?.type !== "group") throw new Error("didn't read two terms");
    const [englishart, russian] = reading.root.parts.map((part) =>
      part.type === "term" ? part.treatment : undefined,
    );
    expect(englishart?.kind).toBe("no-data");
    expect(englishart).toEqual(russian);
  });

  it("gives each built prefer: value a pick, and no other", () => {
    for (const [value, spec] of Object.entries(searchWords.prefer?.values ?? {})) {
      if (spec.built) expect(() => representativeOrder(value), value).not.toThrow();
      else expect(() => representativeOrder(value), value).toThrow();
    }
  });

  // Every word and value that still names a ticket, so building one never breaks a
  // fixed list of examples.
  it("still shows an unbuilt word as not built yet", () => {
    const unbuilt = entries()
      .filter(([, spec]) => spec.ticket !== undefined)
      .map(([entry]) => {
        if (entry.includes(":")) return entry;
        const comparison = searchWords[entry]?.comparisons?.[0] ?? ":";
        return `${entry}${comparison}x`;
      });
    for (const text of unbuilt) {
      const reading = readSearch(text);
      if (!reading.ok || reading.root?.type !== "term") throw new Error(text);
      expect(reading.root.treatment, text).toEqual({ kind: "not-built", reason: "not built yet" });
    }
  });
});
