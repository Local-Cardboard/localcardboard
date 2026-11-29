import { isStorableText, parseOrThrow, storableOrThrow } from "@/lib/parse";
import type { HttpClient } from "@/lib/http-client";
import {
  bulkListingShape,
  type BulkFileType,
  catalogShape,
  listPageShape,
  setShape,
  symbolShape,
  type BulkListing,
  type ListPage,
  type ScryfallSet,
  type ScryfallSymbol,
} from "./shapes";

const API = "https://api.scryfall.com";

// Where today's bulk file of this type (Default Cards, Oracle Tags, Art Tags) is, how
// big it is and when it was made.
export async function fetchBulkListing(
  client: HttpClient,
  type: BulkFileType,
): Promise<BulkListing> {
  const value = await client.getJson(`${API}/bulk-data/${type}`);
  const what = `Scryfall bulk listing${type === "default_cards" ? "" : ` for ${type}`}`;
  return parseOrThrow(bulkListingShape(type), value, what);
}

// Every set, digital-only sets left out. Any set that doesn't look as expected, or a
// paper one holding text Postgres can't store, fails the run: unlike the card file, the
// set list has no room for odd entries. So do a paper set listed twice, two with one
// code, and a code not in lower case, the form a code typed in a search is read in, as
// a code names one set Scryfall lists (decision 145).
export async function fetchSets(client: HttpClient): Promise<ScryfallSet[]> {
  const sets = await fetchList(client, `${API}/sets`, "Scryfall set list");
  const paper = sets.flatMap((value, index) => {
    const what = `Scryfall set list: ${label(value, index)}`;
    const set = parseOrThrow(setShape, value, what);
    return set.digital ? [] : [storableOrThrow(set, what)];
  });
  checkCodes(paper);
  return paper;
}

// Postgres reads a set ID in either case as the same one.
function checkCodes(sets: readonly ScryfallSet[]): void {
  const listed = new Set<string>();
  const idOfCode = new Map<string, string>();
  for (const { code, id } of sets) {
    const key = id.toLowerCase();
    if (listed.has(key)) throw new Error(`Scryfall set list: set ${id} is listed twice`);
    listed.add(key);
    const folded = code.toLowerCase();
    const other = idOfCode.get(folded);
    if (other !== undefined)
      throw new Error(`Scryfall set list: sets ${other} and ${id} both have code '${folded}'`);
    idOfCode.set(folded, id);
  }
  const notLower = sets.find(({ code }) => code !== code.toLowerCase());
  if (notLower)
    throw new Error(
      `Scryfall set list: set ${notLower.id} has code '${notLower.code}', not in lower case`,
    );
}

export async function fetchSymbols(client: HttpClient): Promise<ScryfallSymbol[]> {
  const symbols = await fetchList(client, `${API}/symbology`, "Scryfall symbol list");
  return symbols.map((value, index) => {
    const what = `Scryfall symbol list: ${label(value, index)}`;
    return storableOrThrow(parseOrThrow(symbolShape, value, what), what);
  });
}

// Scryfall's type catalogs, by name: every type it knows (its catalog docs, checked
// Nov 1, 2026). t: matches one of these only whole (research note §2).
export const TYPE_CATALOGS = [
  "card-types",
  "supertypes",
  "artifact-types",
  "battle-types",
  "creature-types",
  "enchantment-types",
  "land-types",
  "planeswalker-types",
  "spell-types",
] as const;
export type TypeCatalogName = (typeof TYPE_CATALOGS)[number];

export type TypeCatalogs = Record<TypeCatalogName, string[]>;

// Each type catalog's types. A catalog that is empty, lists a type twice or doesn't
// look as expected fails the run, as the set list does: like it, the catalogs have
// no room for odd entries (decision 39).
export async function fetchTypeCatalogs(client: HttpClient): Promise<TypeCatalogs> {
  const catalogs: Partial<TypeCatalogs> = {};
  for (const name of TYPE_CATALOGS) {
    const value = await client.getJson(`${API}/catalog/${name}`);
    catalogs[name] = parseOrThrow(catalogShape, value, `Scryfall type catalog ${name}`).data;
  }
  return catalogs as TypeCatalogs;
}

export function typeCounts(catalogs: TypeCatalogs): Record<string, number> {
  return Object.fromEntries(Object.entries(catalogs).map(([name, types]) => [name, types.length]));
}

// Every entry on a list's pages. A page whose next_page is one already read fails the
// run, naming the list, before that page is asked for again: following it never ends.
async function fetchList(client: HttpClient, url: string, what: string): Promise<unknown[]> {
  const items: unknown[] = [];
  const read = new Set<string>();
  let next: string | null | undefined = url;
  while (next) {
    const target = new URL(next);
    target.hash = "";
    // Node sends the same request path with or without a trailing empty query.
    if (!target.search) target.search = "";
    if (read.has(target.href))
      throw new Error(`${what}: page ${read.size} links back to ${target.href}, already read`);
    read.add(target.href);
    const page: ListPage = parseOrThrow(listPageShape, await client.getJson(target.href), what);
    items.push(...page.data);
    next = page.has_more ? page.next_page : null;
    if (page.has_more && !next)
      throw new Error(`${what}: has_more is set but next_page is missing`);
  }
  return items;
}

// "set 'blb'" or "symbol '{T}'" when the entry says what it is, else its position. A
// code or symbol Postgres can't store is written as JSON, so the run log can store it.
function label(value: unknown, index: number): string {
  const entry = value as { code?: unknown; symbol?: unknown } | null;
  const named = (text: string) => (isStorableText(text) ? `'${text}'` : JSON.stringify(text));
  if (typeof entry?.code === "string") return `set ${named(entry.code)}`;
  if (typeof entry?.symbol === "string") return `symbol ${named(entry.symbol)}`;
  return `entry ${index + 1}`;
}
