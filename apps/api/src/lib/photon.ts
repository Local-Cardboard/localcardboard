import { z } from "zod";
import type { Place } from "./contract";

// A 2 s limit leaves the player time to try again. Photon normally answers in under 50 ms.
const LIMIT_MS = 2_000;

const reply = z.object({
  features: z.array(
    z.object({
      geometry: z.object({ coordinates: z.tuple([z.number(), z.number()]) }),
      properties: z.object({
        osm_value: z.enum(["town", "postcode"]),
        name: z.string().min(1),
        city: z.string().optional(),
        county: z.string().optional(),
        extra: z.object({ st: z.string().length(2) }),
      }),
    }),
  ),
});

/** Asks our own Photon server for up to eight places. src/tools/places-index.ts builds its data. */
export async function findPlaces(
  photon: string,
  text: string,
  signal?: AbortSignal,
): Promise<Place[]> {
  const url = new URL("/api", photon);
  // Lean towards Tulsa, the pilot area, so a short or shared name offers nearby towns first.
  url.search = new URLSearchParams({
    q: text,
    lat: "36.15",
    lon: "-95.99",
    zoom: "8",
    location_bias_scale: "0.4",
    limit: "8",
    countrycode: "US",
    lang: "en",
  }).toString();
  const timeout = AbortSignal.timeout(LIMIT_MS);
  const response = await fetch(url, {
    cache: "no-store",
    redirect: "error",
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { features } = reply.parse(await response.json());
  const label = ({ properties: { name, extra } }: (typeof features)[number]) =>
    `${name}, ${extra.st}`;
  const labels = features.map(label);
  return features.map((feature) => {
    const { osm_value, name, city, county, extra } = feature.properties;
    const [lng, lat] = feature.geometry.coordinates;
    const shared = labels.filter((other) => other === label(feature)).length > 1;
    return {
      name,
      state: extra.st,
      kind: osm_value === "postcode" ? "zip" : "city",
      city: osm_value === "postcode" ? (city ?? null) : null,
      county: shared ? (county ?? null) : null,
      lat,
      lng,
    };
  });
}

/** Whether Photon is up and can read its index. */
export async function photonReady(photon: string): Promise<boolean> {
  const response = await fetch(new URL("/status", photon), {
    cache: "no-store",
    signal: AbortSignal.timeout(LIMIT_MS),
  });
  const { status } = z.object({ status: z.string() }).parse(await response.json());
  return response.ok && status === "Ok";
}
