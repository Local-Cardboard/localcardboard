import { describe, expect, it } from "vitest";
import { WORD_GROUPS } from "@/db/search/engine";
import { representativeOrder } from "@/db/search/representative";
import { displayOptionsOf } from "@/lib/search/display-options";
import { readAnyLength, readSearch } from "@/lib/search/reader";
import {
  everyBuiltListedValue,
  everyWordSearch,
  searchWords,
  type ValueSpec,
} from "@/lib/search/words";

function entries(): [string, ValueSpec][] {
  return Object.entries(searchWords).flatMap(([word, spec]) => [
    ...(!spec.values || spec.otherValues ? [[word, spec] as [string, ValueSpec]] : []),
    ...Object.entries(spec.values ?? {}).map(
      ([value, valueSpec]) => [`${word}:${value}`, valueSpec] as [string, ValueSpec],
    ),
  ]);
}

describe("the search word list", () => {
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

  // CI's database has no shop stock, so a search that shows only in-stock cards finds 0
  // cards there, and --every-word would time the word on no cards (LCB-269).
  it("runs each built listed value on include:unstocked for --every-word, and nothing more", () => {
    const searches = everyWordSearch();
    expect(searches).toEqual(
      everyBuiltListedValue().map((value) =>
        value.startsWith("game:paper include:unstocked ") ? value : `${value} include:unstocked`,
      ),
    );
    for (const search of searches) {
      expect(displayOptionsOf(readAnyLength(search)).unstockedShown, search).toBe(true);
    }
    expect(searches).toContain("st:core include:unstocked");
    expect(searches).toContain("game:paper include:unstocked order:cmc");
  });

  it("routes each built is: word to the one word group that answers it", () => {
    const built = Object.entries(searchWords.is?.values ?? {})
      .filter(([, spec]) => spec.built)
      .map(([value]) => value);
    const answering = WORD_GROUPS.flatMap((group) =>
      Object.keys({ ...group.isWords, ...group.copyIsWords }),
    );
    expect(answering.toSorted()).toEqual(built.toSorted());
  });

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

  // engine.ts joins the word groups with Object.assign, where a second builder for a
  // word would silently replace the first.
  it("routes each word, and each word's value check, to one word group", () => {
    const kinds = [
      ["conditions", "copyConditions"],
      ["checks"],
      ["isWords", "copyIsWords"],
      ["keptWarnings"],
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
