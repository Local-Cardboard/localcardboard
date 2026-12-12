import { parseArea, type InvalidArea } from "@/db/geography";

export function readUrlArea(params: URLSearchParams) {
  return parseArea(params.get("place") ?? undefined, params.get("miles") ?? undefined);
}

export function areaError({ invalid, value }: InvalidArea, prefix = ""): string {
  if (invalid === "place") {
    if (value === undefined) return `${prefix}miles needs ${prefix}place`;
    return `${prefix}place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928, not ${value}`;
  }
  if (value === undefined) return `${prefix}place needs ${prefix}miles`;
  return `${prefix}miles takes a distance above 0, not ${value}`;
}
