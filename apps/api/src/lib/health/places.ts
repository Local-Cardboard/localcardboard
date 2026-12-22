import { getPhotonUrl } from "@/lib/env";
import { photonReady } from "@/lib/photon";
import type { HealthCheck } from "./index";

export function placesCheck(): HealthCheck {
  const name = "places";
  return {
    name,
    unusedWhenPostgresDown: false,
    async run() {
      const photon = getPhotonUrl();
      if (!photon) return [{ name, status: "unused" }];
      return [{ name, status: (await photonReady(photon)) ? "ok" : "failed" }];
    },
  };
}
