import { placeLines, type PlaceSources } from "@/tools/place-file";

// Builds the place file from made-up rows, as the property tests of its lines and of the lookup
// that reads it do.

export const STATES: Record<string, string> = {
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
export const MUNICIPALITIES = { "001": "Adjuntas", "127": "San Juan" };

export interface Place {
  osm_value: string;
  name: { name: string; alt_name?: string };
  address: { state: string; other: string[]; county?: string; city?: string };
  extra: { st: string };
  importance: number;
  centroid: [number, number];
}

export const columns = (values: Record<number, string>) =>
  Array.from({ length: 19 }, (_, n) => values[n] ?? "");

export async function places(sources: Partial<PlaceSources>): Promise<Place[]> {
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
