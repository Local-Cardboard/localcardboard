import { readFileSync } from "node:fs";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { placeLines, type PlaceSources } from "@/tools/place-file";
import { runs } from "./runs";

const STATES: Record<string, string> = {
  ...{ AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California" },
  ...{ CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia" },
  ...{ FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana" },
  ...{ IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland" },
  ...{ MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri" },
  ...{ MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey" },
  ...{ NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio" },
  ...{ OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", PR: "Puerto Rico", RI: "Rhode Island" },
  ...{ SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah" },
  ...{ VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin" },
  WY: "Wyoming",
};
// Puerto Rico's towns come with their municipality where others have their state.
const MUNICIPALITIES = { "001": "Adjuntas", "127": "San Juan" };

interface Row {
  kind: "town" | "zip";
  name: string;
  state: string;
  municipality: keyof typeof MUNICIPALITIES;
  people: number;
}

interface Place {
  name: { name: string; alt_name?: string };
  address: { state: string; other: string[]; county?: string; city?: string };
  extra: { st: string };
  importance: number;
}

const columns = (values: Record<number, string>) =>
  Array.from({ length: 19 }, (_, n) => values[n] ?? "");

function townRow({ name, state, municipality, people }: Row, lat: number) {
  const area = state === "PR" ? { 8: "PR", 10: municipality } : { 8: "US", 10: state };
  return columns({ 1: name, 4: `${lat}`, 5: "-95", 6: "P", 7: "PPL", 14: `${people}`, ...area });
}

function zipRow({ name, state, municipality }: Row, code: number) {
  const area = state === "PR" ? { 0: "PR", 4: municipality } : { 0: "US", 4: state };
  return columns({ 1: `${10_000 + code}`, 2: name, 9: "35", 10: "-95", ...area });
}

async function places(sources: Partial<PlaceSources>): Promise<Place[]> {
  const { lines } = await placeLines({
    ...{ points: [], zips: [], counties: [], censusPlaces: [], censusZips: [], censusCounties: [] },
    states: [
      ...Object.entries(STATES).map(([code, name]) => [`US.${code}`, name]),
      ...Object.entries(MUNICIPALITIES).map(([code, name]) => [`PR.${code}`, name]),
    ].filter(([code]) => code !== "US.PR"),
    ...sources,
  });
  return lines.slice(2).map((line) => (JSON.parse(line) as { content: [Place] }).content[0]);
}

// places-index.ts gives Photon its synonyms, but runs only with the whole country's downloads.
// So read the two lists it starts Photon with.
function searchSynonyms(): string[][] {
  const path = join(import.meta.dirname, "../../src/tools/places-index.ts");
  const source = readFileSync(path, "utf8");
  const list = (name: string) => {
    const [, written] = new RegExp(`const ${name}\\b[^=]*= (\\[[^\\]]*\\]);`).exec(source) ?? [];
    return JSON.parse(written ?? `"places-index.ts has no list named ${name}"`) as string[];
  };
  expect(list("args")).toEqual(expect.arrayContaining(["-synonym-file", "synonyms.json"]));
  return list("synonyms").map((line) => line.split(","));
}

const letters = (text: string) =>
  text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** Whether a place has every word typed, the last one perhaps unfinished, as Photon looks. */
function finds(place: Place, typed: string, synonyms: string[][]): boolean {
  const { name, address } = place;
  const known = [name.name, name.alt_name, address.state, address.county, address.city]
    .concat(address.other)
    .flatMap((text) => letters(text ?? ""));
  const typedWords = letters(typed);
  return typedWords.every((word, n) => {
    const same = synonyms.find((group) => group.includes(word)) ?? [word];
    const last = n === typedWords.length - 1;
    return known.some((one) => same.includes(one) || (last && one.startsWith(word)));
  });
}

describe("a place's state in the place file", () => {
  const twoWords = Object.keys(STATES).filter((code) => STATES[code]!.includes(" "));
  const row = fc.record<Row>({
    kind: fc.constantFrom("town", "zip"),
    name: fc.constantFrom("Cleveland", "Springfield", "San Juan", "Virginia", "Oklahoma City"),
    state: fc.oneof(
      ...[fc.constantFrom(...Object.keys(STATES)), fc.constantFrom(...twoWords, "PR", "VA")],
      // Military mail and territories, which have no state here.
      fc.constantFrom("AE", "GU"),
    ),
    municipality: fc.constantFrom("001", "127"),
    people: fc.integer({ min: 1, max: 1_000_000 }),
  });

  // The file keeps one of two towns that share a name and a county.
  const rowsApart = fc.uniqueArray(row, {
    ...{ minLength: 1, maxLength: 12 },
    selector: ({ kind, name, state, municipality }) => [kind, name, state, municipality].join(),
  });

  // Bug: only the two-letter code was there, so "Cleveland, Oklahoma" found nothing (LCB-419).
  it("is its full name, its code and US- with its code, so each finds the place", async () => {
    await fc.assert(
      fc.asyncProperty(rowsApart, async (rows) => {
        const inStates = rows.filter(({ state }) => STATES[state]);
        const made = await places({
          points: rows.flatMap((one, n) => (one.kind === "town" ? [townRow(one, 20 + n)] : [])),
          zips: rows.flatMap((one, n) => (one.kind === "zip" ? [zipRow(one, n)] : [])),
        });
        expect(made.map(({ extra }) => extra.st).sort()).toEqual(
          inStates.map(({ state }) => state).sort(),
        );
        for (const place of made) {
          const { st } = place.extra;
          expect(place.address.state).toBe(STATES[st]);
          expect(place.address.other.toSorted()).toEqual([st, `US-${st}`].sort());
          const { name } = place.name;
          const state = STATES[st]!;
          for (const typed of [st, `US-${st}`, state, state.toUpperCase(), state.slice(0, 3)])
            expect(finds(place, `${name}, ${typed}`, []), `${name}, ${typed}`).toBe(true);
        }
      }),
      {
        ...runs(100),
        examples: [
          [[{ kind: "town", name: "Cleveland", state: "OK", municipality: "001", people: 3 }]],
          [[{ kind: "town", name: "San Juan", state: "PR", municipality: "127", people: 9 }]],
        ],
      },
    );
  });
});

describe("a town whose name has a short form", () => {
  const PAIRS = [
    ["Saint", "St"],
    ["Sainte", "Ste"],
    ["Fort", "Ft"],
    ["Mount", "Mt"],
  ] as const;
  const plain = fc.constantFrom("Port", "East", "Louis", "Lucie", "Smith", "Pleasant", "Genevieve");
  // The words around one with a short form, and how two sources write that one.
  const town = fc.record({
    before: fc.array(plain, { maxLength: 1 }),
    pair: fc.constantFrom(...PAIRS),
    after: fc.array(plain, { minLength: 1, maxLength: 2 }),
  });
  const writing = fc.record({
    form: fc.constantFrom(0, 1),
    dot: fc.boolean(),
    letters: fc.constantFrom("as is", "lower", "upper"),
  });
  type Writing = { form: number; dot: boolean; letters: string };
  const write = (
    { before, pair, after }: { before: string[]; pair: readonly string[]; after: string[] },
    { form, dot, letters: which }: Writing,
  ) => {
    const word = `${pair[form]!}${form === 1 && dot ? "." : ""}`;
    const name = [...before, word, ...after].join(" ");
    return which === "lower" ? name.toLowerCase() : which === "upper" ? name.toUpperCase() : name;
  };
  const at = (name: string, people: number, lat = 35) =>
    townRow({ kind: "town", name, state: "OK", municipality: "001", people }, lat);

  // Bug: "Saint Louis" found no St. Louis, nor Fort Ft., Mount Mt. or Sainte Ste. (LCB-418).
  it("is found by either form, wherever it stands in the name", async () => {
    const synonyms = searchSynonyms();
    await fc.assert(
      fc.asyncProperty(town, writing, writing, async (name, stored, typed) => {
        const [place] = await places({ points: [at(write(name, stored), 10)] });
        const search = `${write(name, typed)}, OK`;
        expect(finds(place!, search, synonyms), `${search} for ${place!.name.name}`).toBe(true);
      }),
      runs(150),
    );
  });

  it("is one town in the file when two sources write it differently, and keeps the bigger", async () => {
    await fc.assert(
      fc.asyncProperty(town, writing, writing, fc.boolean(), async (name, one, other, census) => {
        const [first, second] = [write(name, one), write(name, other)];
        const made = await places(
          census
            ? {
                points: [at(first, 10)],
                censusPlaces: [
                  columns({ 0: "OK", 1: "4012345", 3: `${second} city`, 10: "35", 11: "-95" }),
                ],
              }
            : { points: [at(second, 5), at(first, 10, 35.01)] },
        );
        expect(made.map((place) => place.name)).toEqual([{ name: first }]);
      }),
      runs(150),
    );
  });

  it("stays apart from a town whose word only starts the same", async () => {
    const LONGER = ["Stonewall", "Steele", "Fortuna", "Mountain View", "Stanton", "Saints Rest"];
    const near = LONGER.map((name) =>
      name.replace(/^(?:Saint|Fort|Mount|Ste|St)/, (start) => {
        const pair = PAIRS.find((forms) => (forms as readonly string[]).includes(start))!;
        return start === pair[0] ? pair[1] : pair[0];
      }),
    );
    const names = fc.shuffledSubarray([...LONGER, ...near], { minLength: 2 });
    await fc.assert(
      fc.asyncProperty(names, async (written) => {
        const made = await places({ points: written.map((name, n) => at(name, n + 1)) });
        expect(made.map((place) => place.name.name).sort()).toEqual(written.toSorted());
      }),
      runs(40),
    );
  });
});
