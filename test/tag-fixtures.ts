import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { FakeRequest } from "./scryfall-fixtures";

const dir = "test/fixtures/scryfall-tags";

// Real lines from Scryfall's tag files of Oct 28, 2026 (still served on Nov 1), each
// set closed under its parent and child links. Function tags: sacrifice-matters
// (two aliases, no taggings of its own) and its three child tags, one of them with
// two annotated taggings, and trigger-once-each-turn (one annotated tagging). Art
// tags: the three-level chain echoverse > echoverse-arcavios > hexhaven-location
// (alias hexhaven), zircon (no taggings, no children) and elwing (an annotated
// tagging), plus two whose names aren't plain ASCII: doppelganger (label
// doppelgänger) and zettai-ryoiki (alias 絶対領域).
export const functionTagLines = lines("oracle-tags.jsonl");
export const artTagLines = lines("art-tags.jsonl");

// What those lines hold, counted by hand from the files.
export const FUNCTION_TAGS = 5;
export const FUNCTION_TAGGINGS = 156;
export const ART_TAGS = 7;
export const ART_TAGGINGS = 622;

export const tagIds = {
  sacrificeMatters: "22aee825-b6ba-4175-8056-5f88fce1205a",
  synergySacrificeSelf: "af82f37d-a37d-4363-8c1c-6be4fbe1830f",
  opponentSacrificeMatters: "0c9ec50d-e1f1-40e8-a862-14f40c4546b6",
  yourSacrificeMatters: "56d2e796-52d9-46e4-9df8-711b20e8661c",
  triggerOnceEachTurn: "d5a48f66-d43f-42b5-b632-b066dc562143",
  echoverse: "3391ffd9-73fc-4f0a-8bce-5f9b70f6e573",
  echoverseArcavios: "7d7ea2fd-4ad6-4842-b5c5-9d6702b25a68",
  hexhavenLocation: "9f830c73-db73-4e05-b0b5-669b14dda950",
  zircon: "4798a711-5c1a-458d-9211-055207e5d0fe",
  elwing: "bb7972cf-0abe-425b-a8b5-6e2dba91391c",
  doppelganger: "c75bcfff-b06a-4a73-92d0-c425f0546696",
  zettaiRyoiki: "4b766a07-b141-4cf0-a853-129e9a828d32",
} as const;

// The fixture line of the tag with this ID.
export function tagLine(id: string): string {
  const found = [...functionTagLines, ...artTagLines].find((line) => line.includes(`"id":"${id}"`));
  if (!found) throw new Error(`no fixture tag ${id}`);
  return found;
}

// That line with `changes` on top.
export function changedTagLine(id: string, changes: Record<string, unknown>): string {
  return JSON.stringify({ ...JSON.parse(tagLine(id)), ...changes });
}

export interface FakeTagFiles {
  // Each file's lines, by its bulk-data type.
  oracle_tags: string[];
  art_tags: string[];
  // A file's whole text instead, for a file that isn't JSON Lines at all.
  text?: Partial<Record<"oracle_tags" | "art_tags", string>>;
  // When the files were built, as Scryfall's bulk-data list gives it.
  updatedAt: string;
  // One file's build time instead, when the two differ.
  updatedAtOf?: Partial<Record<"oracle_tags" | "art_tags", string>>;
}

// A fetch that answers like Scryfall's bulk-data list and file host for the two tag
// files, from `state`. Change `state` between runs to simulate a new day's files.
export function fakeScryfallTags(overrides: Partial<FakeTagFiles> = {}) {
  const state: FakeTagFiles = {
    oracle_tags: functionTagLines,
    art_tags: artTagLines,
    updatedAt: "2026-10-28T21:00:39.000+00:00",
    ...overrides,
  };
  const requests: FakeRequest[] = [];
  const updatedAt = (type: "oracle_tags" | "art_tags") =>
    state.updatedAtOf?.[type] ?? state.updatedAt;
  const stamp = (type: "oracle_tags" | "art_tags") =>
    updatedAt(type).slice(0, 19).replace(/\D/g, "");
  const folder = (type: "oracle_tags" | "art_tags") => type.replace("_", "-");
  const fileUri = (type: "oracle_tags" | "art_tags") =>
    `https://data.scryfall.io/${folder(type)}/${folder(type)}-${stamp(type)}.jsonl.gz`;
  const file = (type: "oracle_tags" | "art_tags") =>
    gzipSync(state.text?.[type] ?? state[type].join("\n") + "\n");

  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    requests.push({ url, userAgent: headers.get("user-agent"), accept: headers.get("accept") });
    for (const type of ["oracle_tags", "art_tags"] as const) {
      if (url === `https://api.scryfall.com/bulk-data/${type}`) {
        return Response.json({
          object: "bulk_data",
          type,
          updated_at: updatedAt(type),
          jsonl_download_uri: fileUri(type),
          compressed_size: file(type).length,
        });
      }
      if (url === fileUri(type)) return new Response(file(type));
    }
    return new Response("not found", { status: 404 });
  };

  return { state, requests, fetch, fileUri, file };
}

function lines(name: string): string[] {
  return readFileSync(`${dir}/${name}`, "utf8").trim().split("\n");
}
