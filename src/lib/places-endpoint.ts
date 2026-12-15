import { readFileSync } from "node:fs";
import { join } from "node:path";
import { placesRequest, type Place, type PlacesResponse } from "./contract";
import { readJsonBody } from "./json-body";
import { refuse } from "./refusal";
import type { Answer } from "./request-log";

function key(text: string) {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(".", "")
    .replaceAll(",", " ")
    .trim()
    .replaceAll(/\s+/g, " ");
}

// Group by the first two characters so a keystroke scans only a small part of the file.
const groups = new Map<string, { name: string; place: Place }[]>();
const data = readFileSync(join(process.cwd(), "data/places.tsv"), "utf8");
for (const line of data.trimEnd().split("\n")) {
  const [name, state, lat, lng] = line.split("\t");
  const place: Place = {
    name: name!,
    state: state || null,
    kind: state ? "city" : "zip",
    lat: Number(lat),
    lng: Number(lng),
  };
  const normalized = key(place.name);
  const prefix = normalized.slice(0, 2);
  const group = groups.get(prefix) ?? [];
  group.push({ name: normalized, place });
  groups.set(prefix, group);
}

function matches(query: string) {
  const exact: Place[] = [];
  const partial: Place[] = [];
  for (const { name, place } of groups.get(query.slice(0, 2)) ?? []) {
    if (name === query || (place.state && name + " " + place.state.toLowerCase() === query)) {
      exact.push(place);
      if (exact.length === 8) break;
    } else if (partial.length < 8 && name.startsWith(query)) partial.push(place);
  }
  return exact.length ? exact : partial;
}

export async function answerPlaces(request: Request): Promise<Answer> {
  const input = await readJsonBody(request, 4096);
  if (input.kind === "too-large")
    return refuse({ refusal: "too-large", message: "Send at most 4096 bytes." });
  const asked = placesRequest.safeParse(input.kind === "json" ? input.value : undefined);
  if (!asked.success || new URL(request.url).search)
    return refuse({ refusal: "bad-request", message: "Send only q as text in the JSON body." });
  const text = asked.data.q;
  if (
    text.length > 100 ||
    text.includes("\u0000") ||
    text.includes("\uFFFD") ||
    !/\p{L}|^[0-9]{1,5}$/u.test(text.trim())
  ) {
    return refuse({
      refusal: "unreadable-place",
      message: "Enter a city or ZIP code in 100 characters or fewer.",
    });
  }
  const body: PlacesResponse = { ok: true, places: matches(key(text)) };
  return {
    response: Response.json(body, { headers: { "Cache-Control": "no-store" } }),
    late: false,
  };
}
