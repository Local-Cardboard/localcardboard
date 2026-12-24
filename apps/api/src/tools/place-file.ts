// Turns GeoNames and Census rows into the file Photon imports. places-index.ts runs it.

// Rows of tab-separated columns, as https://download.geonames.org/export/dump/readme.txt and
// https://download.geonames.org/export/zip/readme.txt describe them.
type Rows = Iterable<string[]> | AsyncIterable<string[]>;

export interface PlaceSources {
  // GeoNames: every named point in the US and in Puerto Rico, ZIP codes, and state and
  // county names by code.
  points: Rows;
  zips: Rows;
  states: Rows;
  counties: Rows;
  // Census Gazetteer: places and ZIP areas without their heading rows, and the
  // pipe-separated table of the counties each place is in.
  censusPlaces: Rows;
  censusZips: Rows;
  censusCounties: Rows;
}

interface Town {
  name: string;
  otherNames: string[];
  state: string;
  county: string | undefined;
  lat: number;
  lng: number;
  people: number;
}

// Not towns a player lives in: historical, abandoned and destroyed places, former capitals and
// sections of a town.
const LEFT_OUT = new Set(["PPLH", "PPLQ", "PPLW", "PPLCH", "PPLX"]);
const HOUSING =
  /\b(?:Mobile Home|Trailer|Mobile Estates|Subdivision|Manufactured|RV Park|Condominium|Apartments)\b/;
// Keep the actual name in Oklahoma City city and the like.
const CENSUS_ENDING =
  /(?: (?:city and borough|city|town|village|borough|CDP|municipality|comunidad|zona urbana|metro township|corporation|unified government|consolidated government|urban county|metropolitan government|metro government))?(?: \(balance\))?$/;
const SHORT: Record<string, string> = { saint: "st", sainte: "ste", fort: "ft", mount: "mt" };

function words(name: string): string[] {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replaceAll(/[\p{M}.'‘’]/gu, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => SHORT[word] ?? word);
}

function miles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const north = (a.lat - b.lat) * 69;
  return Math.hypot(north, (a.lng - b.lng) * 69 * Math.cos((a.lat * Math.PI) / 180));
}

async function readTowns(sources: PlaceSources, counties: Map<string, string>): Promise<Town[]> {
  const found: Town[] = [];
  for await (const row of sources.points) {
    if (row[6] !== "P" || LEFT_OUT.has(row[7]!)) continue;
    const people = Number(row[14]);
    if (!people && HOUSING.test(row[1]!)) continue;
    const puertoRico = row[8] === "PR";
    found.push({
      name: row[1]!,
      otherNames: row[3]!.split(","),
      state: puertoRico ? "PR" : row[10]!,
      county: counties.get(puertoRico ? `PR.${row[10]}` : `US.${row[10]}.${row[11]}`),
      lat: Number(row[4]),
      lng: Number(row[5]),
      people,
    });
  }

  // GeoNames lists some towns twice. Keep the one with more people. A second place in the same
  // county goes too, however far away, because a player couldn't tell the two apart.
  const byName = new Map<string, Town[]>();
  type Spot = Pick<Town, "state" | "county" | "lat" | "lng">;
  const near = (name: string, spot: Spot, within: number) =>
    byName.get(name)?.find((town) => town.state === spot.state && miles(town, spot) < within);
  const inCounty = (name: string, { state, county }: Spot) =>
    byName.get(name)?.find((town) => county && town.state === state && town.county === county);
  const file = (name: string, town: Town) => {
    if (!name) return; // Written in another script.
    const others = byName.get(name);
    if (others) others.push(town);
    else byName.set(name, [town]);
  };
  const towns: Town[] = [];
  for (const town of found.sort((a, b) => b.people - a.people)) {
    const name = words(town.name).join(" ");
    if (near(name, town, 5) || inCounty(name, town)) continue;
    file(name, town);
    towns.push(town);
  }
  for (const town of towns) {
    for (const name of town.otherNames) file(words(name).join(" "), town);
    // Other names such as OKC help for big cities. For small towns they mostly add noise.
    if (town.people < 100_000) town.otherNames = [];
  }

  // Add the Census places GeoNames lacks. Census writes Nashville as "Nashville-Davidson", Ventura
  // as "San Buenaventura (Ventura)" and Boise as "Boise City". A nearby town with such a shorter
  // name is the same place and keeps both names. Jupiter Farms is not Jupiter, and Tonawanda Town
  // is not Tonawanda, because Census lists both.
  const censusCounties = new Map<string, string>();
  for await (const [, state, , county, place] of sources.censusCounties) {
    const code = `${state}${place}`;
    if (county && !censusCounties.has(code)) censusCounties.set(code, county);
  }
  const places: Omit<Town, "otherNames" | "people">[] = [];
  for await (const row of sources.censusPlaces)
    places.push({
      name: row[3]!.replace(CENSUS_ENDING, ""),
      state: row[0]!,
      county: censusCounties.get(row[1]!),
      lat: Number(row[10]),
      lng: Number(row[11]),
    });
  const id = (name: string, { state, county }: Spot) => [...words(name), state, county].join(" ");
  const listed = new Set(places.map((place) => id(place.name, place)));
  const added = new Set<string>();
  for (const place of places) {
    const { name } = place;
    const whole = words(name).join(" ");
    const same =
      inCounty(whole, place) ??
      near(whole, place, 8) ??
      [name, name.split(/[-/,(]/)[0]!, /\((.+)\)/.exec(name)?.[1] ?? name]
        .flatMap((part) => [part, part.trim().replace(/ (?:City|Town|Village)$/, "")])
        .filter((part) => !listed.has(id(part, place)))
        .map((part) => near(words(part).join(" "), place, 8))
        .find(Boolean);
    if (same) {
      if (words(same.name).join(" ") !== whole) same.otherNames.push(name);
      continue;
    }
    // Census can list a city and a CDP by one name. Within a county, keep one here too.
    if (place.county && added.has(id(name, place))) continue;
    added.add(id(name, place));
    towns.push({ ...place, otherNames: [], people: 0 });
  }
  return towns;
}

async function namesByCode(rows: Rows): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for await (const [code, name] of rows) names.set(code!, name!);
  return names;
}

/** The lines of a Photon import file, with how many towns and ZIP codes they hold. */
export async function placeLines(sources: PlaceSources) {
  const states = await namesByCode(sources.states);
  const counties = await namesByCode(sources.counties);
  // GeoNames counts each Puerto Rico municipality as a state.
  for (const [code, name] of states)
    if (code.startsWith("PR.")) counties.set(code, `${name} Municipio`);
  const stateName = (code: string) => (code === "PR" ? "Puerto Rico" : states.get(`US.${code}`));

  const lines = [
    {
      type: "NominatimDumpFile",
      content: {
        version: "0.1.0",
        generator: "localcardboard",
        data_timestamp: new Date().toISOString(),
        features: { sorted_by_country: true, has_addresslines: false },
      },
    },
    {
      type: "CountryInfo",
      content: [{ country_code: "us", name: { name: "United States" } }],
    },
  ].map((line) => JSON.stringify(line));
  const headings = lines.length;

  function add(
    kind: "town" | "postcode",
    importance: number,
    place: Omit<Town, "people"> & { city?: string },
  ) {
    const state = stateName(place.state);
    // Military mail and the other territories have no state here, and no shops.
    if (!state) return;
    const otherNames = place.otherNames.filter((name) => /^[ -~]+$/.test(name));
    lines.push(
      JSON.stringify({
        type: "Place",
        content: [
          {
            place_id: String(lines.length),
            osm_key: "place",
            osm_value: kind,
            categories: [`osm.place.${kind}`],
            address_type: kind === "town" ? "city" : "other",
            importance,
            name: {
              name: place.name,
              ...(otherNames.length && { alt_name: otherNames.join(";") }),
            },
            // The codes let a player type OK for Oklahoma.
            address: {
              state,
              other: [`US-${place.state}`, place.state],
              county: place.county,
              city: place.city,
            },
            extra: { st: place.state },
            country_code: "us",
            centroid: [place.lng, place.lat],
          },
        ],
      }),
    );
  }

  for (const town of await readTowns(sources, counties)) {
    // A short or shared name offers bigger towns first.
    const importance = Number((0.1 + 0.11 * Math.log10(town.people + 1)).toFixed(4));
    add("town", importance, town);
  }
  const towns = lines.length - headings;

  // Census gives the middle of a ZIP area. GeoNames often gives its town's middle instead.
  const middles = new Map<string, { lat: number; lng: number }>();
  for await (const row of sources.censusZips)
    middles.set(row[0]!, { lat: Number(row[5]), lng: Number(row[6]) });
  for await (const row of sources.zips) {
    const [country, name, city, , code, county, countyCode] = row;
    const puertoRico = country === "PR";
    add("postcode", 0.12, {
      name: name!,
      otherNames: [],
      state: puertoRico ? "PR" : code!,
      city,
      county:
        counties.get(puertoRico ? `PR.${code}` : `US.${code}.${countyCode}`) ??
        (county || undefined),
      ...(middles.get(name!) ?? { lat: Number(row[9]), lng: Number(row[10]) }),
    });
  }
  return { lines, towns, zips: lines.length - headings - towns };
}
