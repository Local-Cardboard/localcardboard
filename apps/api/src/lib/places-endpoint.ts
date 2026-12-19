import type { Responses } from "@lcb/contracts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { placesRequest, type Place, type PlacesResponse } from "./contract";
import { readJsonBody } from "./json-body";
import { refuse, refuseTooLarge } from "./refusal";
import type { Answer } from "./request-log";

function key(text: string) {
  return text
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .replaceAll(".", "")
    .replaceAll(/[‘’]/g, "'")
    .replaceAll(/[,\p{Pd}]/gu, " ")
    .replaceAll(/\s+/g, " ");
}

// Group by the first two characters so a keystroke scans only a small part of the file.
const groups = new Map<string, { name: string; label: string; place: Place }[]>();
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
  const label = state ? normalized + " " + state.toLowerCase() : normalized;
  group.push({ name: normalized, label, place });
  groups.set(prefix, group);
}

const maxPlaces = 8;

function matches(text: string) {
  const comma = text.indexOf(",");
  const wholeName = comma < 0 ? undefined : key(text.slice(0, comma));
  const query = key(text);
  const exact: Place[] = [];
  const partial: Place[] = [];
  for (const { name, label, place } of groups.get(query.slice(0, 2)) ?? []) {
    if (wholeName !== undefined && name !== wholeName) continue;
    if (query === name || query === label) exact.push(place);
    else if (label.startsWith(query)) partial.push(place);
  }
  return [...exact, ...partial].slice(0, maxPlaces);
}

export async function answerPlaces(request: Request): Promise<Answer> {
  const input = await readJsonBody(request, 4096);
  if (input.kind === "too-large") return refuseTooLarge("Send at most 4096 bytes.", input);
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
  const body: PlacesResponse & Responses["POST /api/places"][200] = {
    ok: true,
    places: matches(text),
  };
  return {
    response: Response.json(body, { headers: { "Cache-Control": "no-store" } }),
    late: false,
  };
}
