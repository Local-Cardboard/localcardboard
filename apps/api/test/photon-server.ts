import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { vi } from "vitest";

interface Known {
  name: string;
  state: string;
  lat: number;
  lng: number;
  city?: string;
  county?: string;
}

export const OWASSO = { name: "Owasso", state: "OK", lat: 36.26954, lng: -95.85471 };
export const OKLAHOMA_CITY = { name: "Oklahoma City", state: "OK", lat: 35.46756, lng: -97.51643 };
export const TULSA_ZIP = {
  name: "74104",
  state: "OK",
  lat: 36.14624,
  lng: -95.954196,
  city: "Tulsa",
  county: "Tulsa County",
};
export const ADJUNTAS_ZIP = {
  name: "00601",
  state: "PR",
  lat: 18.180555,
  lng: -66.749961,
  city: "Adjuntas",
  county: "Adjuntas Municipio",
};

// The fields Photon 1.3.0 sends for a build from src/tools/places-index.ts.
function feature({ name, state, lat, lng, city, county }: Known) {
  return {
    type: "Feature",
    properties: {
      osm_key: "place",
      osm_value: city ? "postcode" : "town",
      type: city ? "other" : "city",
      name,
      city,
      county,
      country: "United States",
      countrycode: "US",
      extra: { st: state },
    },
    geometry: { type: "Point", coordinates: [lng, lat] },
  };
}

/**
 * Stands in for Photon and points LCB_PHOTON_URL at itself. `places` says what each typed text
 * finds. Anything else finds nothing. Set `body` or `status` to break every reply.
 */
export async function startPhoton(places: Record<string, Known[]> = {}) {
  const photon = {
    asked: [] as Record<string, string>[],
    body: undefined as string | undefined,
    status: 200,
    async stop() {
      vi.unstubAllEnvs();
      if (!server.listening) return;
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://127.0.0.1");
    response.writeHead(photon.status, { "Content-Type": "application/json" });
    if (url.pathname === "/status") {
      response.end(photon.body ?? '{"status":"Ok"}');
      return;
    }
    const query = Object.fromEntries(url.searchParams);
    photon.asked.push(query);
    const features = (places[query.q!] ?? []).map(feature);
    response.end(photon.body ?? JSON.stringify({ type: "FeatureCollection", features }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  vi.stubEnv("LCB_PHOTON_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  return photon;
}
