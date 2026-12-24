import { expect, it } from "vitest";
import { placeLines } from "@/tools/place-file";

function row(columns: Record<number, string>) {
  return Array.from({ length: 19 }, (_, k) => columns[k] ?? "");
}

function point(name: string, people: number, at: [number, number], more = {}) {
  return row({
    1: name,
    4: String(at[0]),
    5: String(at[1]),
    6: "P",
    7: "PPL",
    8: "US",
    10: "OK",
    11: "143",
    14: String(people),
    ...more,
  });
}

function zip(code: string, city: string, state: string, county: string, more = {}) {
  return row({
    0: "US",
    1: code,
    2: city,
    4: state,
    5: county,
    6: "143",
    9: "1",
    10: "2",
    ...more,
  });
}

async function build(sources: Partial<Parameters<typeof placeLines>[0]>) {
  const { lines, towns, zips } = await placeLines({
    points: [],
    zips: [],
    states: [
      ["US.OK", "Oklahoma"],
      ["US.TN", "Tennessee"],
      ["PR.001", "Adjuntas"],
    ],
    counties: [["US.OK.143", "Tulsa County"]],
    censusPlaces: [],
    censusZips: [],
    censusCounties: [],
    ...sources,
  });
  const places = lines
    .slice(2)
    .map((line) => (JSON.parse(line) as { content: [Record<string, unknown>] }).content[0]);
  expect(places).toHaveLength(towns + zips);
  return places;
}

const names = (places: Awaited<ReturnType<typeof build>>) =>
  places.map((place) => (place.name as { name: string }).name);

it("writes a town with its state code, county and size", async () => {
  const tulsa = point("Tulsa", 413_066, [36.15398, -95.99277], { 3: "Tullahassee,Tъlsa,TUL" });
  expect(await build({ points: [tulsa] })).toEqual([
    {
      place_id: "2",
      osm_key: "place",
      osm_value: "town",
      categories: ["osm.place.town"],
      address_type: "city",
      importance: 0.7178,
      name: { name: "Tulsa", alt_name: "Tullahassee;TUL" },
      address: { state: "Oklahoma", other: ["US-OK", "OK"], county: "Tulsa County" },
      extra: { st: "OK" },
      country_code: "us",
      centroid: [-95.99277, 36.15398],
    },
  ]);
});

it("leaves out rows that aren't towns, repeats nearby and places outside the states", async () => {
  const places = await build({
    points: [
      point("St. Louis", 10, [35, -96]),
      point("Saint Louis", 500, [35.01, -96]),
      point("Saint Louis", 5, [36, -96], { 11: "021" }),
      point("Saint Louis", 5, [37, -96]),
      point("Ghost", 0, [35, -96], { 7: "PPLH" }),
      point("Tulsa County", 0, [35, -96], { 6: "A" }),
      point("Oak Mobile Home Park", 0, [35, -96]),
      point("Base", 50, [35, -96], { 10: "AE" }),
    ],
  });
  expect(names(places)).toEqual(["Saint Louis", "Saint Louis"]);
});

it("adds the Census places GeoNames lacks, with their county", async () => {
  const census = (state: string, id: string, name: string, lat: string, lng: string) =>
    row({ 0: state, 1: id, 3: name, 10: lat, 11: lng });
  const places = await build({
    points: [
      point("Nashville", 689_447, [36.16, -86.78], { 10: "TN", 11: "037" }),
      point("Caney Ridge", 0, [35.8, -94.8]),
      point("Red Bird", 137, [35.88, -95.59], { 3: "Redbird,Rotvogel" }),
    ],
    censusPlaces: [
      census(
        "TN",
        "4752006",
        "Nashville-Davidson metropolitan government (balance)",
        "36.17",
        "-86.78",
      ),
      census("OK", "4011500", "Caney CDP", "35.8", "-94.81"),
      census("OK", "4062450", "Redbird town", "35.88", "-95.59"),
      census("OK", "4062451", "Red Bird Farms CDP", "35.9", "-95.6"),
      census("OK", "4011510", "Caney Ridge CDP", "35.8", "-94.8"),
      census("OK", "4011520", "Caney Ridge Village CDP", "35.81", "-94.8"),
    ],
    censusCounties: [["OK", "40", "021", "Cherokee County", "11500"]],
  });
  expect(places.map((place) => place.name)).toEqual([
    { name: "Nashville", alt_name: "Nashville-Davidson" },
    { name: "Red Bird", alt_name: "Redbird" },
    { name: "Caney Ridge" },
    { name: "Caney" },
    { name: "Red Bird Farms" },
    { name: "Caney Ridge Village" },
  ]);
  expect(places[3]!.address).toMatchObject({ county: "Cherokee County" });
});

it("lists a big city once when Census puts its middle far from downtown", async () => {
  const places = await build({
    points: [point("Tulsa", 413_066, [36.15, -95.99])],
    censusPlaces: [row({ 0: "OK", 1: "4075000", 3: "Tulsa city", 10: "36.35", 11: "-95.99" })],
    censusCounties: [["OK", "40", "143", "Tulsa County", "75000"]],
  });
  expect(names(places)).toEqual(["Tulsa"]);
});

it("lists a name in a county once, also when only Census has it, twice", async () => {
  const oakhurst = (id: string, kind: string, lat: string) =>
    row({ 0: "OK", 1: id, 3: `Oakhurst ${kind}`, 10: lat, 11: "-96" });
  const places = await build({
    censusPlaces: [
      oakhurst("4000001", "city", "36"),
      oakhurst("4000002", "CDP", "36.2"),
      // In another county, and in two whose county Census doesn't give.
      oakhurst("4000003", "CDP", "35"),
      oakhurst("4000004", "town", "34"),
      oakhurst("4000005", "CDP", "34.5"),
    ],
    censusCounties: [
      ["OK", "40", "143", "Tulsa County", "00001"],
      ["OK", "40", "143", "Tulsa County", "00002"],
      ["OK", "40", "021", "Cherokee County", "00003"],
    ],
  });
  expect(places.map((place) => (place.centroid as [number, number])[1])).toEqual([
    36, 35, 34, 34.5,
  ]);
});

it("gives each ZIP code its city and the middle of its Census area", async () => {
  const places = await build({
    zips: [
      zip("74104", "Tulsa", "OK", "Tulsa"),
      zip("74101", "Tulsa", "OK", "Tulsa"),
      zip("00601", "Adjuntas", "001", "", { 0: "PR", 6: "" }),
      zip("09001", "APO", "AE", ""),
    ],
    censusZips: [row({ 0: "74104", 5: "36.14624", 6: "-95.954196" })],
  });
  expect(names(places)).toEqual(["74104", "74101", "00601"]);
  expect(places.map((place) => place.centroid)).toEqual([
    [-95.954196, 36.14624],
    [2, 1],
    [2, 1],
  ]);
  expect(places[0]!.address).toMatchObject({ city: "Tulsa", county: "Tulsa County" });
  expect(places[2]!.address).toMatchObject({ state: "Puerto Rico", county: "Adjuntas Municipio" });
});
