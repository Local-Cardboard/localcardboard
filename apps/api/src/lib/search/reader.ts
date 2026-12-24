import {
  leadingValue,
  readsAsName,
  resolveSearchWord,
  SEARCHED,
  type SearchWord,
  treatTerm,
  type Treatment,
} from "./words";

export type Comparison = ":" | "=" | "!=" | "<" | "<=" | ">" | ">=";

export interface Span {
  start: number;
  end: number;
}

export type SyntaxTerm = {
  type: "term";
  word: string;
  typed: string;
  comparison: Comparison;
  value: string;
  exact: boolean;
  negated: boolean;
  span: Span;
} & Written;

export type Term = SyntaxTerm & {
  treatment: Treatment;
};

type Quote = '"' | "'";
type Written = { form: "plain" | "regex" } | { form: "quoted"; quote: Quote };

export type Join = "and" | "or";

export interface Group {
  type: "group";
  join: Join;
  parts: Part[];
  negated: boolean;
  span: Span;
}

export type Part = Term | Group;

interface Skipped {
  text: string;
  span: Span;
  reason: string;
}

interface SyntaxGroup {
  type: "group";
  join: Join;
  parts: SyntaxPart[];
  negated: boolean;
  span: Span;
}

type SyntaxPart = SyntaxTerm | SyntaxGroup;

export interface SyntaxReading {
  ok: true;
  text: string;
  root: SyntaxPart | null;
  terms: SyntaxTerm[];
  skipped: readonly Skipped[];
  brackets: readonly Span[];
  unclosed: string;
}

export interface SearchReading {
  ok: true;
  text: string;
  root: Part | null;
  terms: Term[];
  skipped: readonly Skipped[];
  brackets: readonly Span[];
  unclosed: string;
}

interface Refused {
  ok: false;
  reason: "too-long" | "nul-character";
  message: string;
}

// Our own limit for a search, in characters. Scryfall's API docs state the
// same, but its search answered 1,100 characters on Nov 24, 2026 (#632).
const MAX_SEARCH_CHARACTERS = 1000;

export function readSearch(text: string): SearchReading | Refused {
  // Scryfall refuses a search with a NUL character in it (#551), and PostgreSQL text
  // can't hold one. Checked first, as Scryfall answers a long text with a NUL as it
  // answers any NUL.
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

const NO_OPENING_BRACKET = "has no opening bracket";

export type UnpairedBracket = "(" | ")";

export function unpairedBracket(
  reading: Pick<SyntaxReading, "skipped" | "unclosed">,
): UnpairedBracket | undefined {
  if (reading.skipped.some(({ reason }) => reason === NO_OPENING_BRACKET)) return ")";
  return reading.unclosed.endsWith(")") ? "(" : undefined;
}

export function readAnyLength(text: string): SearchReading {
  return readInternal(text, true);
}

export function readSyntax(text: string): SyntaxReading {
  return readInternal(text, false);
}

// What closes the quote and brackets the text leaves open.
export function unclosedOf(text: string): string {
  return readSyntax(text).unclosed;
}

function readInternal(text: string, withTreatment: true): SearchReading;
function readInternal(text: string, withTreatment: false): SyntaxReading;
function readInternal(text: string, withTreatment: boolean): SearchReading {
  const reader = new Reader(textAsRead(text), withTreatment);
  const root = reader.read();
  // Each stretch as typed, which a non-breaking hyphen read as a hyphen isn't (#179).
  const skipped = reader.skipped
    .sort((a, b) => a.span.start - b.span.start)
    .map(({ span, reason }) => ({ text: text.slice(span.start, span.end), span, reason }));
  return {
    ok: true,
    text,
    root,
    terms: reader.terms,
    skipped,
    brackets: reader.brackets,
    unclosed: (reader.openQuote ? '"' : "") + ")".repeat(reader.openBrackets),
  };
}

// Scryfall reads a typed non-breaking hyphen (U+2011) as a hyphen wherever it stands,
// and no other dash: `t:goblin ‑c:r` is `t:goblin -c:r` (#616). It reads two typed
// hyphens as an em dash first, so a non-breaking hyphen never pairs with a hyphen into
// one: `o:"-‑"` finds nothing, where `o:"--"` finds 43 cards (LOC-27). So one beside a
// hyphen stays, a hyphen that pairs with none (isLoneHyphen), and the words module reads
// it as a hyphen after pairing (research note §2, "A non-breaking hyphen").
function textAsRead(text: string): string {
  return text.replace(/(?<![-\u2011])\u2011(?![-\u2011])/g, "-");
}

function isLoneHyphen(text: string, i: number): boolean {
  return text[i] === "\u2011" || (text[i] === "-" && text[i + 1] !== "-");
}

// `++` and `@@`, Scryfall's old spellings of unique:prints and unique:art, typed alone:
// each with the term it is read as.
export const SHORTHANDS: ReadonlyMap<string, { readonly word: string; readonly value: string }> =
  new Map([
    ["++", { word: "unique", value: "prints" }],
    ["@@", { word: "unique", value: "art" }],
  ]);

// A space: what `\s` matches, and a zero-width space (U+200B), which Scryfall reads as
// a space: bo U+200B lt finds the 60 cards of bo lt (LOC-31). Not U+0085, which Scryfall
// reads as one too (Nov 24, 2026, #633, not followed).
export const SPACE = /[\s\u200b]/;
// What ends a plain value: a space or a bracket.
const PLAIN_END = /[\s\u200b()]/;
const WORD_CHAR = /[A-Za-z_]/;
const COMPARISON = /^(?:[<>!]=|:(?!:)|[=<>])/;
const DOUBLE_QUOTES = '"“”';
const SINGLE_QUOTES = "'‘’";

function endsBareTerm(char: string): boolean {
  return char === "/" || PLAIN_END.test(char);
}

// Where a name word read on from `from` ends: at the next space, slash or closing bracket.
// Scryfall ends a search word's value, an exact name and a quoted phrase at an opening
// bracket too, but not a name word: dra(gon and dragon( are dragon, dragon(t:legendary) is
// refused, the ) after the name word closing nothing (LOC-32), and !(fire/ice is fire and
// ice (LCB-221). An em dash right before the bracket, typed or as two hyphens, still ends
// it there (Nov 24, 2026, #610, not followed).
function nameWordEnd(text: string, from: number): number {
  let end = from;
  for (; end < text.length; end += 1) {
    const char = text.charAt(end);
    if (char === "(" ? emDashBefore(text, end) : endsBareTerm(char)) break;
  }
  return end;
}

function emDashBefore(text: string, i: number): boolean {
  if (text.charAt(i - 1) === "—") return true;
  let hyphens = 0;
  while (text.charAt(i - 1 - hyphens) === "-") hyphens += 1;
  return hyphens > 0 && hyphens % 2 === 0;
}

function shorthandAt(text: string, pos: number): string | undefined {
  for (const typed of SHORTHANDS.keys()) {
    const end = pos + typed.length;
    if (text.startsWith(typed, pos) && (end === text.length || endsBareTerm(text.charAt(end)))) {
      return typed;
    }
  }
  return undefined;
}

// The quote marks of the kind `char` opens, as Scryfall reads them (research note §2,
// "Quote marks"): a value opened with any mark of a kind closes at the next mark of the
// same kind, so `!“Lightning Bolt"` is an exact name and `!'Urza's Saga'` ends after
// Urza. A mark of the other kind is part of the value, and a mark no mark of its kind
// follows is part of a plain value: `'cause or bolt` is `'cause` or `bolt`.
function quotesOf(char: string): string | undefined {
  if (char === "") return undefined;
  if (DOUBLE_QUOTES.includes(char)) return DOUBLE_QUOTES;
  return SINGLE_QUOTES.includes(char) ? SINGLE_QUOTES : undefined;
}

// Where the quote opened at `start` closes, or -1.
function closingQuote(text: string, start: number, quotes: string): number {
  for (let i = start + 1; i < text.length; i += 1) {
    if (quotes.includes(text.charAt(i))) return i;
  }
  return -1;
}

// Where an is:, has: or not: value ends, as Scryfall reads it: after letters, digits,
// `_` and `-` but two together, which it reads as an em dash. Any other character ends
// the value and starts more search text: is:b.a.b is is:b and the name .a.b, and
// is:surgefoil. and is:surgefoil-- are is:surgefoil. A value that starts with such a
// character is ignored whole (is:.surgefoil, "Unknown keyword “is”").
function isValueEnd(value: string): number {
  let end = 0;
  while (/[A-Za-z0-9_]/.test(value.charAt(end)) || isLoneHyphen(value, end)) end += 1;
  return end === 0 ? value.length : end;
}

// Scryfall reads a word it doesn't know, then < or > with no = after it, as part of a
// name word: drag<on, dragon> and drag<"on" are dragon, where drag:on is ignored,
// "Unknown keyword “drag”", and drag<=on finds nothing (#650).
function readsAsNameWord(comparison: Comparison, spec: SearchWord | undefined): boolean {
  return (comparison === "<" || comparison === ">") && spec === undefined;
}

// Where a value a comparison makes a name word ends: at a slash, or with the name word
// when the value runs into a bracket.
function comparedNameEnd(
  text: string,
  start: number,
  end: number,
  spec: SearchWord | undefined,
  comparison: Comparison,
): number {
  if (comparison === ":" || comparison === "=") return end;
  const slash = text.indexOf("/", start);
  const valueEnd = slash !== -1 && slash < end ? slash : end;
  if (
    (valueEnd === end && text.charAt(end) !== "(") ||
    !readsAsName(spec, text.slice(start, valueEnd), "plain", comparison)
  ) {
    return end;
  }
  return valueEnd < end ? valueEnd : nameWordEnd(text, end);
}

function isNegatingWord(typed: string, comparison: Comparison): boolean {
  return (comparison === ":" || comparison === "=") && /^not$/i.test(typed);
}

type Item = Part | { type: "connector"; connector: Join; span: Span };

class Reader {
  pos = 0;
  readonly terms: Term[] = [];
  readonly skipped: Omit<Skipped, "text">[] = [];
  readonly brackets: Span[] = [];
  openQuote = false;
  openBrackets = 0;
  // Where the double quote mark stands that closed the quoted value of a comparison now read
  // as a name word, when that word ends before it. With no mark of its kind after it, it
  // opens no quote: it is a space, or part of the value it starts, as in `-"` and `o:"`.
  private strayQuote = -1;
  private valueForm: Term["form"] = "plain";
  private valueQuote: Quote = '"';

  constructor(
    private readonly text: string,
    private readonly withTreatment: boolean,
  ) {}

  // Each open bracket waits in `open`, not on the call stack, so brackets nest to any depth.
  read(): Part | null {
    const { text } = this;
    const open: { start: number; negated: boolean; items: Item[] }[] = [];
    let items: Item[] = [];
    for (;;) {
      this.skipSpaces();
      const atEnd = this.pos >= text.length;
      if (atEnd || text.charAt(this.pos) === ")") {
        const bracket = open.pop();
        if (bracket) {
          const part = this.unary(bracket.start, bracket.negated, this.combine(items));
          items = bracket.items;
          if (part) items.push(part);
        } else if (atEnd) {
          return this.combine(items);
        } else {
          this.skip(this.pos, this.pos + 1, NO_OPENING_BRACKET);
          this.pos += 1;
        }
        continue;
      }
      const start = this.pos;
      const negated = isLoneHyphen(text, start);
      if (text.charAt(negated ? start + 1 : start) === "(") {
        open.push({ start, negated, items });
        items = [];
        this.pos = negated ? start + 2 : start + 1;
        continue;
      }
      const item = this.item();
      if (item) items.push(item);
    }
  }

  private skipSpaces(): void {
    const { text } = this;
    for (; this.pos < text.length; this.pos += 1) {
      const char = text.charAt(this.pos);
      const unpairedQuote =
        this.pos === this.strayQuote &&
        char === '"' &&
        closingQuote(text, this.pos, DOUBLE_QUOTES) === -1;
      if (char !== "/" && !SPACE.test(char) && !unpairedQuote) return;
    }
  }

  // For the name word that ends at `pos` and holds a comparison whose value starts at `start`.
  private noteStrayQuote(start: number): void {
    const { text } = this;
    if (quotesOf(text.charAt(start)) !== DOUBLE_QUOTES) return;
    const close = closingQuote(text, start, DOUBLE_QUOTES);
    if (this.pos <= close) this.strayQuote = close;
  }

  private item(): Item | null {
    const { text } = this;
    const start = this.pos;
    // Two hyphens together are no minus sign: Scryfall reads them as an em dash, so
    // `--blex` is a name word, as `—blex` is. A non-breaking hyphen pairs with none, so it
    // is a minus sign, and a hyphen before one too: `‑‑blex` and `-‑blex` are `-blex`.
    let negated = false;
    if (isLoneHyphen(text, this.pos)) {
      negated = true;
      this.pos += 1;
    }
    const first = text.charAt(this.pos);
    // Nothing after a lone minus sign is a name word of nothing, negated, which matches
    // no name, as on Scryfall: `- dragon` and `(dragon -)` find nothing (#620).
    if (first === "") {
      return this.makeTerm(start, "name", "", ":", "", "plain", '"', false, true, SEARCHED);
    }
    if (WORD_CHAR.test(first) || isLoneHyphen(text, this.pos)) return this.wordTerm(start, negated);
    return this.nonWordTerm(start, negated, first);
  }

  private combine(items: Item[]): Part | null {
    let alternatives: Part[] | undefined;
    let current: Part[] = [];
    let lastOr: Span | undefined;
    let pendingAnd: Span | undefined;

    for (const item of items) {
      if (item.type !== "connector") {
        current.push(item);
        pendingAnd = undefined;
      } else if (item.connector === "and") {
        if (current.length === 0 || pendingAnd) {
          this.skip(item.span.start, item.span.end, "has nothing on one side");
        } else {
          pendingAnd = item.span;
        }
      } else {
        if (pendingAnd) {
          this.skip(pendingAnd.start, pendingAnd.end, "has nothing on one side");
          pendingAnd = undefined;
        }
        if (current.length === 0) {
          this.skip(item.span.start, item.span.end, "has nothing on one side");
        } else {
          (alternatives ??= []).push(group("and", current)!);
          current = [];
          lastOr = item.span;
        }
      }
    }
    if (pendingAnd) {
      this.skip(pendingAnd.start, pendingAnd.end, "has nothing on one side");
    }
    if (!alternatives) return group("and", current);
    if (current.length > 0) alternatives.push(group("and", current)!);
    else if (lastOr) {
      this.skip(lastOr.start, lastOr.end, "has nothing on one side");
    }
    return group("or", alternatives);
  }

  private unary(start: number, negated: boolean, inner: Part | null): Part | null {
    if (this.text.charAt(this.pos) === ")") this.pos += 1;
    else this.openBrackets += 1;
    if (!inner) return this.skip(start, this.pos, "has nothing inside");
    const span = { start, end: this.pos };
    this.brackets.push(span);
    inner.negated = inner.negated !== negated;
    inner.span = span;
    return inner;
  }

  private makeTerm(
    start: number,
    word: string,
    typed: string,
    comparison: Comparison,
    value: string,
    form: Term["form"],
    quote: Quote,
    exact: boolean,
    negated: boolean,
    treatment: Treatment,
  ): Term {
    const span: Span = { start, end: this.pos };
    const term: Term =
      form === "quoted"
        ? {
            type: "term",
            word,
            typed,
            comparison,
            value,
            exact,
            negated,
            form,
            quote,
            span,
            treatment,
          }
        : { type: "term", word, typed, comparison, value, exact, negated, form, span, treatment };
    this.terms.push(term);
    return term;
  }

  // A search word and its comparison, e.g. `usd>=`, or a name word. A hyphen after the
  // word's first character is part of it, as on Scryfall: `flavor-text:x` is `ft:x`, and
  // `colo-r:b` an unknown word (the words module says which words drop it). Two together
  // aren't: `flavor--text:x` is a name. A lone hyphen starts a word only after a minus
  // sign, a non-breaking hyphen: `‑‑t:legendary` is `-t:legendary` (LOC-27).
  private wordTerm(start: number, negated: boolean): Item | null {
    const { text } = this;
    const pos = this.pos;
    let wordEnd = pos + 1;
    while (WORD_CHAR.test(text.charAt(wordEnd)) || isLoneHyphen(text, wordEnd)) wordEnd += 1;
    const typed = text.slice(pos, wordEnd);
    const after = text.charAt(wordEnd);
    if (!negated && /^(?:or|and)$/i.test(typed) && (after === "" || endsBareTerm(after))) {
      this.pos = wordEnd;
      const connector = typed.length === 2 ? "or" : "and";
      return { type: "connector", connector, span: { start: pos, end: wordEnd } };
    }
    // Two colons together are no comparison: name::dragon and c::r are name words (#651).
    const op = COMPARISON.exec(text.slice(wordEnd, wordEnd + 2))?.[0] as Comparison | undefined;
    const spec = op === undefined ? undefined : resolveSearchWord(typed);
    if (op === undefined || readsAsNameWord(op, spec)) {
      this.pos = nameWordEnd(text, wordEnd);
      if (op !== undefined) this.noteStrayQuote(wordEnd + op.length);
      const value = text.slice(pos, this.pos);
      return this.makeTerm(start, "name", "", ":", value, "plain", '"', false, negated, SEARCHED);
    }
    const word = spec ? spec.word : typed.toLowerCase();
    return this.keyed(start, pos, wordEnd + op.length, negated, typed, spec, word, op);
  }

  private keyed(
    start: number,
    pos: number,
    opEnd: number,
    negated: boolean,
    typed: string,
    spec: SearchWord | undefined,
    word: string,
    comparison: Comparison,
  ): Term | null {
    const { text } = this;
    this.pos = opEnd;
    const openQuote = this.openQuote;
    let value = this.value(!spec?.plainValue);
    let form = this.valueForm;
    const quote = this.valueQuote;
    if (form === "quoted" && readsAsName(spec, value, form, comparison)) {
      // The value is a name word, which runs on through the quote marks.
      this.openQuote = openQuote;
      this.pos = nameWordEnd(text, opEnd);
      this.noteStrayQuote(opEnd);
      value = text.slice(opEnd, this.pos);
      form = "plain";
    } else if (form === "regex" && readsAsName(spec, "", "plain", comparison)) {
      this.pos = opEnd;
      value = "";
      form = "plain";
    }
    // A word and a colon with nothing after them is a name word, as on Scryfall:
    // `protection: red` is `protection red`, `goblin t:` is `goblin t` (#184). With a
    // comparison that makes the term a name word (readsAsName) it is the name word of
    // the word and comparison: `t>` is the name word t (LOC-167). With another it is
    // skipped, as goblin t= finds nothing. Each runs on through a bracket right after it,
    // as a name word does: t:( is t, and t:(t:legendary) is refused (LOC-32).
    if (value === "" && form === "plain") {
      if (text.charAt(this.pos) === "(") this.pos = nameWordEnd(text, this.pos);
      if (comparison !== ":") {
        const runOn = text.slice(opEnd, this.pos);
        if (!readsAsName(spec, runOn, "plain", comparison)) {
          return this.skip(start, this.pos, "has no value");
        }
        return this.makeTerm(
          start,
          word,
          typed,
          comparison,
          runOn,
          "plain",
          quote,
          false,
          negated,
          SEARCHED,
        );
      }
      const name = text.slice(pos, this.pos);
      return this.makeTerm(start, "name", "", ":", name, "plain", '"', false, negated, SEARCHED);
    }
    // Empty quotes or slashes are no value either, except in a term the words module reads
    // as a name word: pow>"" is the name word pow, as pow>"." is, and pow:"", t:"" and
    // date>"" are ignored (LOC-70, LOC-138).
    if (value === "" && !readsAsName(spec, value, form, comparison)) {
      return this.skip(start, this.pos, "has no value");
    }
    // A number word's plain value ends early (leadingValue), as Scryfall's reader ends
    // it, and what follows is read as more search text: `cn:84a` is `cn:84 a`, `pow=0-1`
    // is `pow=0 -1`, and `pow>toux` is `pow>tou x`. Scryfall keeps every other word's
    // value whole (`s:10e`, `m:3ww`), and a number word's after its own minus sign
    // (`-cn:84a`) (research note §2, "Where a number word's value ends").
    const leading =
      form === "plain" && !negated && spec?.comparesNumbers ? leadingValue(value) : undefined;
    if (leading !== undefined) {
      this.pos -= value.length - leading.length;
      value = leading;
    } else if (form === "plain") {
      const end = comparedNameEnd(text, opEnd, this.pos, spec, comparison);
      if (end !== this.pos) {
        this.pos = end;
        value = text.slice(opEnd, end);
      }
    }
    let flipped = negated;
    if (word === "is" && (comparison === ":" || comparison === "=")) {
      if (isNegatingWord(typed, comparison)) flipped = !negated;
      const end = form === "plain" ? isValueEnd(value) : value.length;
      if (end !== value.length) {
        this.pos -= value.length - end;
        // A non-breaking hyphen the cut leaves with no hyphen beside it is a hyphen, as
        // anywhere else: is:x‑-- is is:x- and the name word -- (LOC-27).
        value = textAsRead(value.slice(0, end));
      }
    }
    const treatment = this.withTreatment
      ? treatTerm(word, spec, comparison, value, form)
      : SEARCHED;
    return this.makeTerm(
      start,
      word,
      typed,
      comparison,
      value,
      form,
      quote,
      false,
      flipped,
      treatment,
    );
  }

  private nonWordTerm(start: number, negated: boolean, first: string): Term | null {
    const { text } = this;
    const pos = this.pos;

    // A lone `!` is a name word of nothing, which matches every name, as on Scryfall:
    // (! or t:legendary) finds every card. It ignores `!""` (#620). With a bracket right
    // after it, it is a name word that runs on through it: !(dragon is dragon, and
    // !(t:legendary) is refused (LOC-32).
    if (first === "!") {
      this.pos = pos + 1;
      if (text.charAt(this.pos) === "(") {
        this.pos = nameWordEnd(text, this.pos);
        const value = text.slice(pos, this.pos);
        return this.makeTerm(start, "name", "", ":", value, "plain", '"', false, negated, SEARCHED);
      }
      const value = this.value(false);
      if (value === "" && this.valueForm === "quoted") {
        return this.skip(start, this.pos, "has no name after it");
      }
      const { valueForm, valueQuote } = this;
      return this.makeTerm(
        start,
        "name",
        "",
        ":",
        value,
        valueForm,
        valueQuote,
        true,
        negated,
        SEARCHED,
      );
    }

    const shorthand = shorthandAt(text, pos);
    if (shorthand !== undefined) {
      this.pos = pos + shorthand.length;
      const { word, value } = SHORTHANDS.get(shorthand)!;
      return this.makeTerm(
        start,
        word,
        shorthand,
        ":",
        value,
        "plain",
        '"',
        false,
        negated,
        SEARCHED,
      );
    }

    let value = this.value(false);
    if (value === "" && this.valueForm === "quoted") return this.skip(start, this.pos, "is empty");
    if (this.valueForm === "plain") {
      this.pos = nameWordEnd(text, pos);
      value = text.slice(pos, this.pos);
    }
    const { valueForm, valueQuote } = this;
    return this.makeTerm(
      start,
      "name",
      "",
      ":",
      value,
      valueForm,
      valueQuote,
      false,
      negated,
      SEARCHED,
    );
  }

  // The value at `pos`: quoted, a pattern between slashes when `patterns`, or plain text
  // up to a space or bracket. A double quote mark `"` no mark of its kind closes runs to
  // the end of the text, which leaves the quote open, unless it is strayQuote.
  private value(patterns: boolean): string {
    const { text } = this;
    const start = this.pos;
    const first = text.charAt(start);
    const quotes = quotesOf(first);
    if (quotes !== undefined) {
      const close = closingQuote(text, start, quotes);
      if (close !== -1 || (first === '"' && start !== this.strayQuote)) {
        if (close === -1) this.openQuote = true;
        this.pos = close === -1 ? text.length : close + 1;
        this.valueForm = "quoted";
        this.valueQuote = quotes === DOUBLE_QUOTES ? '"' : "'";
        return text.slice(start + 1, close === -1 ? text.length : close);
      }
    }
    if (patterns && first === "/") {
      for (let i = start + 1; i < text.length; i += text.charAt(i) === "\\" ? 2 : 1) {
        if (text.charAt(i) === "/") {
          this.pos = i + 1;
          this.valueForm = "regex";
          return text.slice(start + 1, i);
        }
      }
    }
    let end = start;
    while (end < text.length && !PLAIN_END.test(text.charAt(end))) end += 1;
    this.pos = end;
    this.valueForm = "plain";
    return text.slice(start, end);
  }

  private skip(start: number, end: number, reason: string): null {
    this.skipped.push({ span: { start, end }, reason });
    return null;
  }
}

function group(join: Join, parts: Part[]): Part | null {
  if (parts.length <= 1) return parts[0] ?? null;
  const span = { start: parts[0]!.span.start, end: parts[parts.length - 1]!.span.end };
  return { type: "group", join, parts, negated: false, span };
}
