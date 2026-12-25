import { mapConcurrent } from "@/lib/concurrency";
import { inPaper, readUnique, type SearchAnswer, type Unique } from "@/lib/scryfall/search";
import { unclosedOf } from "@/lib/search/reader";
import { isKeptWarning, type SearchResult } from "./engine";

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
  ours: (text: string) => Promise<SearchResult>;
  scryfall: (
    query: string,
    options: { unique?: Unique; includeExtras: boolean },
  ) => Promise<SearchAnswer>;
}

function ourSearchText({ query, unique, includeExtras }: ListedSearch): string {
  const words = ["include:unstocked"];
  if (includeExtras) words.push("include:extras");
  if (unique) words.push(`unique:${unique}`);
  const ourWords = words.join(" ");
  return unclosedOf(query) ? `${ourWords} ${query}` : `${query} ${ourWords}`;
}

export async function runSideBySide(
  searches: ListedSearch[],
  sides: Sides,
  print: (line: string) => void,
  ranAt = new Date(),
  concurrency = 1,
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
  // Only our local search runs concurrently. Scryfall stays strictly serial and paced.
  const ourResults = await mapConcurrent(searches, concurrency, (listed) =>
    sides.ours(ourSearchText(listed)),
  );
  let different = 0;
  let refused = 0;
  for (const [index, listed] of searches.entries()) {
    const ours = ourResults[index]!;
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

export async function runOursOnly(
  searches: ListedSearch[],
  ours: Sides["ours"],
  print: (line: string) => void,
  concurrency = 1,
): Promise<void> {
  if (searches.length === 0) return;
  const labelWidth = Math.max(...searches.map(({ label }) => label.length));
  const results = await mapConcurrent(searches, concurrency, (listed) =>
    ours(ourSearchText(listed)),
  );
  for (const [index, listed] of searches.entries()) {
    const result = results[index]!;
    const answer = result.ok ? count(result.total) : `refused (${result.refusal})`;
    print(`${listed.label.padEnd(labelWidth)}  ${answer}`);
  }
}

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
