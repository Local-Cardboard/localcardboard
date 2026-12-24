import { describe, expect, it } from "vitest";
import { KEY_KIND, KeyPostings, suggestKey } from "@/lib/search/suggest-keys";
import { placeLines } from "@/tools/place-file";

// Claim: two towns in the place index read alike only when their rows give a player nothing
// to tell them apart by, and every name key's rows go in one insert.
// Stands for readTowns behind placeLines (src/tools/place-file.ts) and KeyPostings.parts
// (src/lib/search/suggest-keys.ts).
// Bounds: each test names its own. LCB_PROOFS=full widens them (about fifteen seconds).

const full = process.env.LCB_PROOFS === "full";
const TIMEOUT = { timeout: 600_000 };

// A row of a GeoNames or Census file, by column number.
const row = (columns: Record<number, string>) =>
  Array.from({ length: 19 }, (_, column) => columns[column] ?? "");

const SPOTS = { here: 35, "3 miles off": 35.04, "7 miles off": 35.1, "70 miles off": 36 };
type Spot = keyof typeof SPOTS;
type Town = { county: "A" | "B" | undefined; spot: Spot };
const options = ([undefined, "A", "B"] as const).flatMap((county) =>
  (Object.keys(SPOTS) as Spot[]).map((spot): Town => ({ county, spot })),
);
const lists = (longest: number) => {
  let last: Town[][] = [[]];
  const all = [...last];
  for (let length = 1; length <= longest; length++) {
    last = last.flatMap((list) => options.map((town) => [...list, town]));
    all.push(...last);
  }
  return all;
};

// The towns the index holds for one name in one state, from each file's rows for it.
async function townsFrom(geoNames: Town[], census: Town[]) {
  const { lines, towns } = await placeLines({
    points: geoNames.map(({ county, spot }, i) =>
      row({
        1: "Springfield",
        4: String(SPOTS[spot]),
        5: "-96",
        6: "P",
        7: "PPL",
        8: "US",
        10: "OK",
        11: county ?? "",
        14: String(100 - i),
      }),
    ),
    zips: [],
    states: [["US.OK", "Oklahoma"]],
    counties: [
      ["US.OK.A", "A County"],
      ["US.OK.B", "B County"],
    ],
    censusPlaces: census.map(({ spot }, i) =>
      row({ 0: "OK", 1: `40${i}`, 3: "Springfield CDP", 10: String(SPOTS[spot]), 11: "-96" }),
    ),
    censusZips: [],
    censusCounties: census.flatMap(({ county }, i) =>
      county ? [["OK", "40", "", `${county} County`, String(i)]] : [],
    ),
  });
  return lines.slice(-towns).map((line) => {
    const place = (JSON.parse(line) as { content: [Place] }).content[0];
    // GeoNames gives its towns' people here, and a Census place has none.
    const from: "GeoNames" | "Census" = place.importance > 0.1 ? "GeoNames" : "Census";
    return { from, county: place.address.county, lat: place.centroid[1] };
  });
}
interface Place {
  importance: number;
  address: { county?: string };
  centroid: [number, number];
}

describe("two towns with one name and state", () => {
  it(
    "read alike only when neither has a county, or both come from the Census",
    TIMEOUT,
    async () => {
      // Up to 2 rows (in full, 3 from GeoNames and 2 from the Census). A row has one of two
      // counties or none, at 4 spots: 5 and 8 miles are where the code calls two rows one town.
      // So a player can tell all places apart as long as the files have no two rows of one
      // name and state that both lack a county, whichever file each is from, no two Census
      // rows of one name and county, and no ZIP twice (ZIP rows aren't compared at all).
      const seen = {
        indexes: 0,
        "no county": { GeoNames: 0, "one of each": 0, Census: 0 },
        "one county": { GeoNames: 0, "one of each": 0, Census: 0 },
      };
      const censuses = lists(2);
      for (const points of lists(full ? 3 : 2)) {
        for (const census of censuses) {
          if (!full && points.length + census.length > 2) continue;
          seen.indexes++;
          if (points.length + census.length === 0) continue;
          const towns = await townsFrom(points, census);
          for (const [i, a] of towns.entries()) {
            for (const b of towns.slice(i + 1)) {
              if (a.county !== b.county) continue;
              const both = a.from === b.from ? a.from : "one of each";
              seen[a.county === undefined ? "no county" : "one county"][both]++;
              // GeoNames lists some towns twice, a little apart. Those are one town here.
              const least = { GeoNames: 5, "one of each": 8, Census: 0 }[both];
              const apart = Math.abs(a.lat - b.lat) * 69;
              expect(apart, JSON.stringify({ points, census })).toBeGreaterThanOrEqual(least);
            }
          }
        }
      }
      expect(seen).toEqual({
        indexes: full ? 295_945 : 457,
        "no county": full
          ? { GeoNames: 28_574, "one of each": 10_600, Census: 1_854 }
          : { GeoNames: 8, "one of each": 6, Census: 16 },
        "one county": { GeoNames: 0, "one of each": 0, Census: full ? 2_116 : 32 },
      });
    },
  );
});

describe("the rows of a name key", () => {
  it("are all in one part, in any number of parts", () => {
    const kinds = Object.values(KEY_KIND);
    const pairs = Array.from({ length: 900 }, (_, i) => ({
      kind: kinds[i % kinds.length]!,
      // Every key has 3 rows, far apart.
      text: `word${i % 300}`,
      id: i,
    }));
    const postings = new KeyPostings();
    for (const { kind, text, id } of pairs) postings.add(kind, text, id, id + 1);
    const expected = pairs.map(({ kind, text, id }) => `${suggestKey(kind, text)} ${id} ${id + 1}`);
    // 1 to 50 parts in full.
    for (const count of full ? Array.from({ length: 50 }, (_, i) => i + 1) : [1, 2, 7, 50]) {
      const parts = [...postings.parts(pairs.length / count)];
      expect(parts.length).toBeLessThanOrEqual(count);
      const found = parts.flatMap(({ keys, ids, ranks }) =>
        keys.map((key, i) => `${key} ${ids[i]} ${ranks[i]}`),
      );
      expect(found.toSorted()).toEqual(expected.toSorted());
      const distinct = parts.map(({ keys }) => new Set(keys).size);
      expect(distinct.reduce((sum, size) => sum + size, 0)).toBe(
        new Set(expected.map((pair) => pair.split(" ")[0])).size,
      );
    }
  });
});
