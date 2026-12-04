import { describe, expect, it } from "vitest";
import { WORD_GROUPS } from "@/db/search/engine";
import { representativeOrder } from "@/db/search/representative";
import { readSearch } from "@/lib/search/reader";
import { everyBuiltListedValue, searchWords, type ValueSpec } from "@/lib/search/words";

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

describe("the search word list", () => {
  // Search answers every word and value our data can, so none is left unmarked.
  it("marks every word and value either built or as having no data", () => {
    const marked = entries().map(([entry, spec]) => [entry, spec.built === true, !!spec.noData]);
    expect(marked.filter(([, built, noData]) => built === noData)).toEqual([]);
  });

  it("gives each built listed value as one search, and no other value", () => {
    const searches = everyBuiltListedValue();
    const built = entries().filter(([entry, spec]) => entry.includes(":") && spec.built);
    const isOption = (entry: string) =>
      searchWords[entry.split(":")[0]!]?.kind === "display-option";
    expect(new Set(searches).size).toBe(searches.length);
    expect(searches.toSorted()).toEqual(
      built
        .map(([entry]) => (isOption(entry) ? `game:paper include:unstocked ${entry}` : entry))
        .toSorted(),
    );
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

  // termCondition throws for a built word no group gives a condition. is: goes by its value
  // (the test above), and a display option changes how results show, not which are found.
  it("gives each built word a word group's condition, and no other word one", () => {
    const answerable = Object.entries(searchWords)
      .filter(([word, spec]) => word !== "is" && spec.kind !== "display-option")
      .filter(([, spec]) => spec.built || Object.values(spec.values ?? {}).some((v) => v.built))
      .map(([word]) => word);
    const conditioned = WORD_GROUPS.flatMap((group) =>
      Object.keys({ ...group.conditions, ...group.copyConditions }),
    );
    const checked = WORD_GROUPS.flatMap((group) => Object.keys(group.checks ?? {}));
    expect(answerable.filter((word) => !conditioned.includes(word))).toEqual([]);
    expect([...conditioned, ...checked].filter((word) => !answerable.includes(word))).toEqual([]);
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
});
