import {
  displayOptionsOf,
  withoutDisplayOptions,
  type DisplayOptions,
} from "@/lib/search/display-options";
import {
  readSearch,
  SHORTHANDS,
  unpairedBracket,
  type Part,
  type SearchReading,
  type UnpairedBracket,
} from "@/lib/search/reader";
import type { SearchResult, SearchWarning } from "./engine";

type Refused = Extract<SearchResult, { ok: false }>;

export type ReadText = { reading: SearchReading; displayOptions: DisplayOptions } | Refused;

// The search as read, with any display option a later one replaces marked so, or the
// reader's refusal. Postgres and the search daemon both start here.
export function readText(text: string): ReadText {
  const reading = readSearch(text);
  if (!reading.ok) {
    return { ok: false, refusal: reading.reason, message: reading.message, warnings: [] };
  }
  const displayOptions = displayOptionsOf(reading);
  for (const term of displayOptions.replaced) {
    term.treatment = { kind: "replaced", reason: `a later ${term.word}: replaces it` };
  }
  return { reading, displayOptions };
}

export function searchedPart(
  reading: SearchReading,
  displayOptions: DisplayOptions,
  warnings: SearchWarning[],
): Part | Refused {
  const refuse = (refusal: Refused["refusal"], message: string): Refused => ({
    ok: false,
    refusal,
    message,
    warnings,
  });
  const [bracketedOption] = displayOptions.bracketed;
  if (bracketedOption) {
    const { typed } = bracketedOption;
    const named = SHORTHANDS.has(typed) ? typed : `${typed.toLowerCase()}:`;
    return refuse("option-in-brackets", `${named} may not be used inside brackets.`);
  }
  // Then brackets that don't pair, as on Scryfall, which names a display option inside a
  // `(` left open first.
  const unpaired = unpairedBracket(reading);
  if (unpaired) return refuse("unpaired-bracket", unpairedMessage(unpaired, reading.unclosed));
  // After syntax checks, warn and skip terms the catalogue can't answer.
  // The rest of a pasted search can still find local copies.
  const filter = withoutIgnored(withoutDisplayOptions(reading.root));
  if (!filter && warnings.length > 0) {
    return refuse(
      "all-ignored",
      "Every search word was ignored, so there's nothing to search for.",
    );
  }
  return filter ?? refuse("empty", "Type something to search for.");
}

export function timedOut(warnings: SearchWarning[]): Refused {
  return {
    ok: false,
    refusal: "timed-out",
    message: "This search took too long. Narrow your search and try again.",
    warnings,
  };
}

function unpairedMessage(bracket: UnpairedBracket, unclosed: string): string {
  if (bracket === ")") return "This search has a ) that closes no bracket.";
  const quote = unclosed.startsWith('"')
    ? ': a " with no " after it takes in the rest of the search'
    : "";
  return `This search has a ( that no ) closes${quote}.`;
}

export function warningsFor(reading: SearchReading, kept: SearchWarning[]): SearchWarning[] {
  const found: SearchWarning[] = [...kept];
  for (const { span, treatment } of reading.terms) {
    if (treatment.kind === "searched") continue;
    const text = reading.text.slice(span.start, span.end);
    found.push({ text, ...treatment, span });
  }
  for (const { span, text, reason } of reading.skipped) {
    found.push({ text, kind: "skipped", reason, span });
  }
  return found.sort((a, b) => a.span.start - b.span.start);
}

function withoutIgnored(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") return part.treatment.kind === "searched" ? part : null;
  const parts = part.parts.map(withoutIgnored).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}
