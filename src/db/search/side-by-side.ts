import { inPaper, readUnique, type SearchAnswer, type Unique } from "@/lib/scryfall/search";
import { unclosedOf } from "@/lib/search/reader";
import { isKeptWarning, type SearchResult } from "./engine";

// The test searches run on our side and on Scryfall's (decision 67), as listed in
// src/tools/side-by-side.txt: one a line, a label, then any of Scryfall's options as
// `npm run scryfall:search` takes them (--extras, --unique prints|art), then the search.
// Lines starting with # are comments.

export interface ListedSearch {
  label: string;
  query: string;
  unique?: Unique;
  includeExtras: boolean;
}

export function readSearchList(text: string): ListedSearch[] {
  const searches: ListedSearch[] = [];
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const where = `line ${index + 1}`;
    const listed = readLine(line, where);
    if (searches.some(({ label }) => label === listed.label)) {
      throw new Error(`${where}: ${listed.label} is listed twice`);
    }
    searches.push(listed);
  });
  return searches;
}

// The search is kept as written, spaces inside quotes and all.
function readLine(line: string, where: string): ListedSearch {
  const words = [...line.matchAll(/\S+/g)];
  const listed: ListedSearch = { label: words.shift()![0], query: "", includeExtras: false };
  while (words[0]?.[0].startsWith("--")) {
    const option = words.shift()![0];
    if (option === "--extras") listed.includeExtras = true;
    else if (option === "--unique") {
      try {
        listed.unique = readUnique(words.shift()?.[0]);
      } catch (error) {
        throw new Error(`${where}: ${(error as Error).message}`);
      }
    } else throw new Error(`${where}: ${option} isn't an option`);
  }
  if (words[0] === undefined) throw new Error(`${where} has a label but no search`);
  listed.query = line.slice(words[0].index);
  return listed;
}

export interface Sides {
  // Our search on the full card database, in an area holding no shop.
  ours: (text: string) => Promise<SearchResult>;
  // Scryfall's search, one request at a time, each in the machine's turn (decision 139).
  scryfall: (
    query: string,
    options: { unique?: Unique; includeExtras: boolean },
  ) => Promise<SearchAnswer>;
}

// Our side counts the printings alone, as Scryfall does (include:unstocked, with the
// area holding no shop), and counts the way the line's options make Scryfall count. The
// words go after the search, or before it when it leaves a bracket or quote open at its
// end, where they would land inside it: in an open `(` the search would be refused for
// a display option in brackets instead of for its brackets (LOC-183).
function ourSearchText({ query, unique, includeExtras }: ListedSearch): string {
  const words = ["include:unstocked"];
  if (includeExtras) words.push("include:extras");
  if (unique) words.push(`unique:${unique}`);
  const ourWords = words.join(" ");
  return unclosedOf(query) ? `${ourWords} ${query}` : `${query} ${ourWords}`;
}

// Runs each search on both sides and prints one line for it as it goes: label, search,
// our count, Scryfall's, and ours less Scryfall's; then what either side ignored or
// warned about, to explain a difference.
export async function runSideBySide(
  searches: ListedSearch[],
  sides: Sides,
  print: (line: string) => void,
  ranAt = new Date(),
): Promise<void> {
  const width = Math.max("search".length, ...searches.map((listed) => shown(listed).length));
  const labelWidth = Math.max("label".length, ...searches.map(({ label }) => label.length));
  const row = (label: string, search: string, ours: string, theirs: string, difference: string) =>
    [
      label.padEnd(labelWidth),
      search.padEnd(width),
      ours.padStart(8),
      theirs.padStart(8),
      difference.padStart(10),
    ]
      .join("  ")
      .trimEnd();

  print(`Run on ${localTime(ranAt)}`);
  print(row("label", "search", "ours", "Scryfall", "difference"));
  let different = 0;
  let refused = 0;
  for (const listed of searches) {
    const ours = await sides.ours(ourSearchText(listed));
    const { unique, includeExtras } = listed;
    const theirs = await sides.scryfall(inPaper(listed.query), { unique, includeExtras });
    const difference = ours.ok && !theirs.refused ? ours.total - theirs.total : undefined;
    if (difference === undefined) refused += 1;
    else if (difference !== 0) different += 1;

    print(
      row(
        listed.label,
        shown(listed),
        ours.ok ? count(ours.total) : "refused",
        theirs.refused ? "refused" : count(theirs.total),
        difference === undefined ? "" : signed(difference),
      ),
    );
    for (const note of notes(ours, theirs)) print(`${" ".repeat(labelWidth)}  ${note}`);
  }
  const same = searches.length - different - refused;
  const total = `${searches.length} ${searches.length === 1 ? "search" : "searches"}`;
  print(`${total}: ${same} the same, ${different} different, ${refused} refused`);
}

// Runs each search on our side alone and prints its label and our count, or its
// refusal: no date and no times, so a run before a change and one after diff cleanly
// when the change should keep every count (a refactor's "same counts as main").
export async function runOursOnly(
  searches: ListedSearch[],
  ours: Sides["ours"],
  print: (line: string) => void,
): Promise<void> {
  const labelWidth = Math.max(...searches.map(({ label }) => label.length));
  for (const listed of searches) {
    const result = await ours(ourSearchText(listed));
    const answer = result.ok ? count(result.total) : `refused (${result.refusal})`;
    print(`${listed.label.padEnd(labelWidth)}  ${answer}`);
  }
}

// A search as its line lists it, options first.
function shown({ query, unique, includeExtras }: ListedSearch): string {
  return [includeExtras ? "--extras" : "", unique ? `--unique ${unique}` : "", query]
    .filter(Boolean)
    .join(" ");
}

function notes(ours: SearchResult, theirs: SearchAnswer): string[] {
  const ourNotes = ours.warnings.map(
    (warning) =>
      `ours ${isKeptWarning(warning) ? "matches nothing" : "ignored"}: ${warning.text} (${warning.reason})`,
  );
  if (!ours.ok) ourNotes.unshift(`ours refused (${ours.refusal}): ${ours.message}`);
  const theirNotes = theirs.warnings.map((warning) => `Scryfall warned: ${warning}`);
  if (theirs.details) theirNotes.push(`Scryfall: ${theirs.details}`);
  return [...ourNotes, ...theirNotes];
}

const count = (total: number) => total.toLocaleString("en-US");
const signed = (difference: number) => (difference > 0 ? "+" : "") + count(difference);

function localTime(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  return `${day} ${two(date.getHours())}:${two(date.getMinutes())} (this machine's time)`;
}
