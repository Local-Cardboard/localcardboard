import { readAnyLength, type SearchReading, type Term } from "./reader";
import { canonicalValue, isDisplayOption } from "./words";

// The display options in a search text (spec #174): the search words that change how
// results are shown, not which cards match (GLOSSARY.md, "Display option"). Beside the
// reader and writer, and like them with no database, so the search page's controls
// (M5) read them in the browser as the search engine does on the server.

export interface DisplayOptions {
  // Whether cards no shop has are shown (decision 60): by include:unstocked, wherever
  // it sits, after an `or` too. -include:unstocked is off.
  unstockedShown: boolean;
  // Whether extras are shown by include:extras (decision 59), wherever it sits.
  // Scryfall reads -include:extras as include:extras, with no warning (Oct 30, 2026).
  extrasShown: boolean;
  // The display option terms inside brackets, in the order of the text, which refuse
  // the whole search, as on Scryfall: at any depth, negated or not, whatever the value,
  // by an alias or shorthand too (`sort:`, `++`). Not one typed with another comparison
  // than :, which Scryfall doesn't read as one (Nov 2, 2026), nor cheapest:, a test of
  // the printing.
  bracketed: Term[];
}

export function readDisplayOptions(text: string): DisplayOptions {
  const reading = readAnyLength(text);
  const unstocked = includes(reading, "unstocked");
  return {
    unstockedShown: unstocked.some((term) => !term.negated),
    extrasShown: includes(reading, "extras").length > 0,
    bracketed: reading.terms.filter(
      (term) => isDisplayOption(term.word) && term.comparison === ":" && isBracketed(reading, term),
    ),
  };
}

// The search's include: terms with the value, by any of its spellings, with a minus
// sign or without.
function includes(reading: SearchReading, value: string): Term[] {
  return reading.terms.filter(
    (term) =>
      term.word === "include" &&
      term.treatment.kind === "searched" &&
      canonicalValue("include", term.value) === value,
  );
}

function isBracketed(reading: SearchReading, term: Term): boolean {
  return reading.brackets.some(
    ({ start, end }) => start <= term.span.start && term.span.end <= end,
  );
}
