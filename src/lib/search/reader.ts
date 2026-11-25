import { canonicalWord, leadingValue, readsPlainValue, treatTerm, type Treatment } from "./words";

// Reads search text into parts: terms, joined into groups by "and" and "or", each
// remembering the stretch of text it came from, so the writer can change one part
// and leave the player's own typing alone (decisions 61 and 73). As on Scryfall,
// spaces mean "and", which binds tighter than "or", and a minus sign negates.

export type Comparison = ":" | "=" | "!=" | "<" | "<=" | ">" | ">=";

// A stretch of the search text, from `start` up to but not including `end`.
export interface Span {
  start: number;
  end: number;
}

export type Term = {
  type: "term";
  // The canonical search word (`t` for `type:`), or the word as typed when we don't
  // know it. Plain words, quoted phrases and exact names are `name`.
  word: string;
  // The word as typed: "" for a plain word, quoted phrase or exact name.
  typed: string;
  comparison: Comparison;
  // Without its quotes or slashes. A pattern keeps its escapes, such as `\/`.
  value: string;
  // `!` before a name: the whole name, not a part of it.
  exact: boolean;
  negated: boolean;
  span: Span;
  treatment: Treatment;
} & Written;

// How a term's value was written. A quoted value keeps its kind of quote mark, as its
// straight mark (`"` or `'`), for the writer to write it back with.
type Written = { form: "plain" | "regex" } | { form: "quoted"; quote: Quote };
const PLAIN: Written = { form: "plain" };

export type Join = "and" | "or";

export interface Group {
  type: "group";
  join: Join;
  parts: Part[];
  negated: boolean;
  span: Span;
}

export type Part = Term | Group;

// A stretch the reader couldn't make sense of, such as a stray bracket, and why.
interface Skipped {
  text: string;
  span: Span;
  reason: string;
}

export interface SearchReading {
  ok: true;
  text: string;
  // Null when the text holds no term at all.
  root: Part | null;
  // Every term, in the order of the text.
  terms: Term[];
  skipped: Skipped[];
  // The stretch of each bracketed part, from its minus sign or opening bracket to its
  // closing one.
  brackets: Span[];
  // What the text leaves open at its end, as the characters that would close it:
  // a quote, brackets, or both.
  unclosed: string;
}

export interface Refused {
  ok: false;
  reason: "too-long" | "nul-character";
  message: string;
}

// Our own limit for a search (decision 71), in characters. Scryfall's API docs state the
// same, but its search answered 1,100 characters on Nov 24, 2026 (#632).
const MAX_SEARCH_CHARACTERS = 1000;

export function readSearch(text: string): SearchReading | Refused {
  // Scryfall refuses a search with a NUL character in it, HTTP 400 (measured Nov 23,
  // 2026, #551), and PostgreSQL text can't hold one. Checked first, so a text over the
  // limit that holds a NUL is refused for the NUL, as Scryfall answers 1,000 characters
  // then a NUL with the page it gives any NUL (Nov 24, 2026).
  if (text.includes("\0")) {
    return {
      ok: false,
      reason: "nul-character",
      message: "A search can't include a NUL character (U+0000); this one does.",
    };
  }
  const characters = [...text].length;
  if (characters > MAX_SEARCH_CHARACTERS) {
    return {
      ok: false,
      reason: "too-long",
      message: `A search can be up to ${MAX_SEARCH_CHARACTERS.toLocaleString("en-US")} characters; this one has ${characters.toLocaleString("en-US")}.`,
    };
  }
  return readAnyLength(text);
}

// The reader without the length limit, for the writer.
export function readAnyLength(text: string): SearchReading {
  const reader = new Reader(textAsRead(text));
  const root = reader.level(0);
  const terms: Term[] = [];
  const collect = (part: Part | null) => {
    if (part?.type === "term") terms.push(part);
    else part?.parts.forEach(collect);
  };
  collect(root);
  return {
    ok: true,
    text,
    root,
    terms,
    skipped: reader.skipped.sort((a, b) => a.span.start - b.span.start),
    brackets: reader.brackets,
    unclosed: (reader.openQuote ? '"' : "") + ")".repeat(reader.openBrackets),
  };
}

// Scryfall reads a typed non-breaking hyphen (U+2011) as a hyphen wherever it stands,
// and no other dash: `t:goblin ‑c:r` finds the 65 cards of `t:goblin -c:r`, and
// `o:non‑human date<2026-11-01` the 33 of `o:non-human`, where `t:goblin ‐c:r`
// (U+2010), `‒c:r` (U+2012) and `−c:r` (U+2212) find nothing (Nov 24, 2026, #616). Nor
// does it pair with a hyphen into an em dash, as two hyphens do: `t:dragon o:"‑‑"` and
// `o:"-‑"` find nothing, where `o:"--"` finds 43 cards. Ours reads any two hyphens as an
// em dash, so one beside a hyphen stays a mark of its own (research note §2, "A
// non-breaking hyphen"; #642).
const NON_BREAKING_HYPHEN = /(?<![-\u2011])\u2011(?![-\u2011])/g;

export function textAsRead(text: string): string {
  return text.replace(NON_BREAKING_HYPHEN, "-");
}

// A search word and its comparison, e.g. `usd>=`. A hyphen after the word's first
// character is part of it, as on Scryfall: `flavor-text:x` is `ft:x`, and `colo-r:b` an
// unknown word (Nov 23, 2026; the words module says which words drop it). Two together
// aren't: Scryfall reads `--` as an em dash, so `flavor--text:x` is a name (Nov 24).
const SEARCH_WORD = /^([A-Za-z_](?:[A-Za-z_]|-(?!-))*)(!=|<=|>=|:|=|<|>)/;
// "or" and "and" as words of their own, not the start of a longer word.
const CONNECTOR = /^(or|and)(?=[\s()]|$)/i;
// `++` and `@@`, Scryfall's old spellings of unique:prints and unique:art, typed alone.
const SHORTHAND = /^(\+\+|@@)(?=[\s()]|$)/;
export const SHORTHANDS = new Map([
  ["++", "prints"],
  ["@@", "art"],
]);
const SPACE = /\s/;
// The two kinds of quote mark, as Scryfall reads them (measured Nov 23, 2026, research
// note §2, "Quote marks"): a value opened with any mark of a kind closes at the next
// mark of the same kind, so `!“Lightning Bolt"` is an exact name and `!'Urza's Saga'`
// ends after Urza. A mark of the other kind is part of the value, and a mark no mark of
// its kind follows is part of a plain value: `'cause or bolt` is `'cause` or `bolt`.
const QUOTES = [
  ['"', '"“”'],
  ["'", "'‘’"],
] as const;
type Quote = (typeof QUOTES)[number][0];

// What an is:, has: or not: value holds, as Scryfall reads it: letters, digits, `_` and
// `-` but two together, which it reads as an em dash. Any other character ends the value
// and starts more search text: t:dragon date<2026-11-01 is:b.a.b is is:b and the name
// .a.b, ignoring is:b and giving .a.b's 7 cards; is:surgefoil., is:surgefoil-- and
// -is:surgefoil. are is:surgefoil's 11 and -is:surgefoil's 467; and is:zz+, is:zzé
// and is:zz★ ignore is:zz (Nov 24, 2026). A value that starts with such a character
// is ignored whole (is:.surgefoil, "Unknown keyword “is”").
const IS_VALUE = /^(?:[A-Za-z0-9_]|-(?!-))+/;

// `not:x` is `-is:x`, so the word itself negates the term.
export function isNegatingWord(typed: string): boolean {
  return typed.toLowerCase() === "not";
}

type Item = Part | { connector: Join; span: Span };

class Reader {
  pos = 0;
  skipped: Skipped[] = [];
  brackets: Span[] = [];
  openQuote = false;
  openBrackets = 0;

  constructor(private readonly text: string) {}

  // Parts up to the end of the text, or the `)` that closes the current bracket.
  level(depth: number): Part | null {
    const items: Item[] = [];
    for (;;) {
      this.skipSpaces();
      if (this.pos >= this.text.length) break;
      if (this.text[this.pos] === ")") {
        if (depth > 0) break;
        this.skip(this.pos, this.pos + 1, "has no opening bracket");
        this.pos += 1;
        continue;
      }
      const connector = CONNECTOR.exec(this.text.slice(this.pos));
      if (connector) {
        const span = { start: this.pos, end: this.pos + connector[0].length };
        items.push({ connector: connector[1]!.toLowerCase() as Join, span });
        this.pos = span.end;
        continue;
      }
      const part = this.unary(depth);
      if (part) items.push(part);
    }
    return this.combine(items);
  }

  // "or" splits the items into alternatives; within one, parts are joined by "and".
  // A connector with nothing on one side is skipped.
  private combine(items: Item[]): Part | null {
    const alternatives: Part[][] = [];
    let current: Part[] = [];
    let lastOr: Span | undefined;
    let pendingAnd: Span | undefined;
    const dangling = (span: Span) => this.skip(span.start, span.end, "has nothing on one side");

    for (const item of items) {
      if (!("connector" in item)) {
        current.push(item);
        pendingAnd = undefined;
      } else if (item.connector === "and") {
        if (current.length === 0 || pendingAnd) dangling(item.span);
        else pendingAnd = item.span;
      } else {
        if (pendingAnd) dangling(pendingAnd);
        pendingAnd = undefined;
        if (current.length === 0) {
          dangling(item.span);
        } else {
          alternatives.push(current);
          current = [];
          lastOr = item.span;
        }
      }
    }
    if (pendingAnd) dangling(pendingAnd);
    if (current.length > 0) alternatives.push(current);
    else if (lastOr) dangling(lastOr);

    return group(
      "or",
      alternatives.map((parts) => group("and", parts)!),
    );
  }

  private unary(depth: number): Part | null {
    const start = this.pos;
    let negated = false;
    // Two hyphens together are no minus sign: Scryfall reads them as an em dash, so
    // `--blex` is a name word, as `—blex` is (Nov 24, 2026).
    if (this.text[this.pos] === "-" && this.text[this.pos + 1] !== "-") {
      negated = true;
      this.pos += 1;
    }
    if (this.text[this.pos] !== "(") return this.term(start, negated);

    this.pos += 1;
    const inner = this.level(depth + 1);
    if (this.text[this.pos] === ")") this.pos += 1;
    else this.openBrackets += 1;
    if (!inner) {
      this.skip(start, this.pos, "has nothing inside");
      return null;
    }
    // The brackets and the minus sign belong to the part's stretch of text.
    const span = { start, end: this.pos };
    this.brackets.push(span);
    return { ...inner, negated: inner.negated !== negated, span };
  }

  private makeTerm(
    start: number,
    word: string,
    typed: string,
    comparison: Comparison,
    value: string,
    written: Written,
    exact: boolean,
    negated: boolean,
  ): Term {
    const span: Span = { start, end: this.pos };
    const treatment = treatTerm({ word, comparison, value, form: written.form });
    if (written.form === "quoted") {
      return {
        type: "term",
        word,
        typed,
        comparison,
        value,
        exact,
        negated,
        form: "quoted",
        quote: written.quote,
        span,
        treatment,
      };
    }
    return {
      type: "term",
      word,
      typed,
      comparison,
      value,
      exact,
      negated,
      form: written.form,
      span,
      treatment,
    };
  }

  private term(start: number, negated: boolean): Term | null {
    const rest = this.text.slice(this.pos);

    // A lone `!` is a name word of nothing, which matches every name, as on Scryfall:
    // t:dragon date<2026-11-01 (! or t:legendary) gives its 428 cards. It ignores `!""`
    // (Nov 24, 2026; #620).
    if (rest.startsWith("!")) {
      this.pos += 1;
      const read = this.value(false);
      if (read.value === "" && read.form === "quoted") {
        return this.skip(start, this.pos, "has no name after it");
      }
      return this.makeTerm(start, "name", "", ":", read.value, read, true, negated);
    }

    const shorthand = SHORTHAND.exec(rest);
    if (shorthand) {
      const typed = shorthand[1]!;
      this.pos += typed.length;
      const value = SHORTHANDS.get(typed)!;
      return this.makeTerm(start, "unique", typed, ":", value, PLAIN, false, negated);
    }

    const keyed = SEARCH_WORD.exec(rest);
    if (keyed) {
      const typed = keyed[1]!;
      this.pos += keyed[0].length;
      const word = canonicalWord(typed) ?? typed.toLowerCase();
      const read = this.value(!readsPlainValue(word));
      // A word and a colon with nothing after them is a name word, as on Scryfall:
      // `protection: red` is `protection red`, `goblin t:` is `goblin t` (measured Nov 4,
      // 2026, #184). With another comparison Scryfall finds nothing, so it is skipped.
      if (read.value === "" && read.form === "plain" && keyed[2] === ":") {
        return this.makeTerm(start, "name", "", ":", keyed[0], PLAIN, false, negated);
      }
      if (read.value === "") return this.skip(start, this.pos, "has no value");
      const { form } = read;
      // A number word's plain value ends early (leadingValue), as Scryfall's reader ends
      // it, and what follows is read as more search text: `cn:84a` is `cn:84 a`,
      // `pow=0-1` is `pow=0 -1`, `pow=xx` is `pow=x x`, and `pow>toux` is `pow>tou x`.
      // Scryfall keeps every other word's value whole (`s:10e`, `date=2011e`, `m:3ww`),
      // and a number word's after its own minus sign (`-cn:84a`). Measured Oct 30 and
      // Nov 24, 2026 (research note §2, "Sets, collector numbers, set types and oracle
      // IDs" and "Where a number word's value ends").
      const leading = form === "plain" && !negated ? leadingValue(word, read.value) : undefined;
      if (leading !== undefined) this.pos -= read.value.length - leading.length;
      const value = leading ?? read.value;
      const flipped = isNegatingWord(typed) ? !negated : negated;
      const comparison = keyed[2] as Comparison;
      // With any other comparison Scryfall's is: finds nothing, so where its value ends
      // can't be seen: (is>zz. or t:legendary) gives t:legendary's 137 cards.
      const cut = word === "is" && form === "plain" && (comparison === ":" || comparison === "=");
      const kept = cut ? (IS_VALUE.exec(value)?.[0] ?? value) : value;
      this.pos -= value.length - kept.length;
      return this.makeTerm(start, word, typed, comparison, kept, read, false, flipped);
    }

    // Nothing but quotes is no word, and nothing after a lone minus sign a name word of
    // nothing, negated, which matches no name, as on Scryfall: t:dragon date<2026-11-01
    // `- dragon` and `(dragon -)` find nothing (Nov 24, 2026; #620).
    const read = this.value(false);
    if (read.value === "" && read.form === "quoted") return this.skip(start, this.pos, "is empty");
    return this.makeTerm(start, "name", "", ":", read.value, read, false, negated);
  }

  // A value: in quotes, a pattern between slashes (where `patterns` allows one), or
  // everything up to the next space or bracket.
  private value(patterns: boolean): { value: string } & Written {
    const { text } = this;
    const kind = QUOTES.find(([, marks]) => marks.includes(text[this.pos]!));
    if (kind) {
      const [quote, marks] = kind;
      let close = this.pos + 1;
      while (close < text.length && !marks.includes(text[close]!)) close += 1;
      // Unlike any other mark, a `"` with none of its kind after it runs to the end of the
      // text, which the writer and the display options module close (#165).
      if (close < text.length || text[this.pos] === '"') {
        const value = text.slice(this.pos + 1, close);
        if (close === text.length) this.openQuote = true;
        this.pos = Math.min(close + 1, text.length);
        return { value, form: "quoted", quote };
      }
    }
    if (patterns && text[this.pos] === "/") {
      // `\` escapes the next character, so `\/` doesn't end the pattern.
      for (let i = this.pos + 1; i < text.length; i += text[i] === "\\" ? 2 : 1) {
        if (text[i] !== "/") continue;
        const value = text.slice(this.pos + 1, i);
        this.pos = i + 1;
        return { value, form: "regex" };
      }
    }
    const start = this.pos;
    while (this.pos < text.length && !/[\s()]/.test(text[this.pos]!)) this.pos += 1;
    return { value: text.slice(start, this.pos), form: "plain" };
  }

  private skipSpaces(): void {
    while (this.pos < this.text.length && SPACE.test(this.text[this.pos]!)) this.pos += 1;
  }

  private skip(start: number, end: number, reason: string): null {
    this.skipped.push({ text: this.text.slice(start, end), span: { start, end }, reason });
    return null;
  }
}

// Parts joined into a group; a single part stands alone, and none makes nothing.
function group(join: Join, parts: Part[]): Part | null {
  if (parts.length <= 1) return parts[0] ?? null;
  const span = { start: parts[0]!.span.start, end: parts.at(-1)!.span.end };
  return { type: "group", join, parts, negated: false, span };
}
