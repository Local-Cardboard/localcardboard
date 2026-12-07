import type { DisplayOptions } from "@/lib/search/display-options";
import { withoutDisplayOptions } from "@/lib/search/display-options";
import {
  SHORTHANDS,
  unpairedBracket,
  type Part,
  type SearchReading,
  type UnpairedBracket,
} from "@/lib/search/reader";
import type { SearchResult, SearchWarning } from "./engine";

// What a search answers before it finds any card, whether Postgres or the search daemon
// (decision 159) finds them: its warnings, and the refusals.

type Refused = Extract<SearchResult, { ok: false }>;

// The part the search finds cards with: the search without its display options and
// ignored terms. Or the refusal, when a display option sits inside brackets, a bracket
// doesn't pair, or nothing is left to search for.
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
  // A display option inside brackets refuses the whole search, as on Scryfall.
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

// The part without its ignored terms; null when nothing is left. An ignored term
// drops out of an "or" as well as an "and", as on Scryfall.
function withoutIgnored(part: Part | null): Part | null {
  if (!part) return null;
  if (part.type === "term") return part.treatment.kind === "searched" ? part : null;
  const parts = part.parts.map(withoutIgnored).filter((kept) => kept !== null);
  return parts.length > 0 ? { ...part, parts } : null;
}
