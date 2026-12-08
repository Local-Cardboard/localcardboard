import {
  escapesAsRead,
  foldAeLigature,
  holdsControlCharacter,
  marksAsRead,
  nameLettersAsRead,
  nameWordAsMatched,
  phraseAsMatched,
} from "@/db/fold";
import type { Area } from "@/db/geography";
import { isTimedOut } from "@/db/query";
import { readColours, readProducedMana, withoutMarks } from "@/lib/search/colours";
import { readDate } from "@/lib/search/dates";
import { displayOptionsOf, type DisplayOptions } from "@/lib/search/display-options";
import { ANY_LANGUAGE, readLanguage } from "@/lib/search/languages";
import { readManaCost } from "@/lib/search/mana";
import { postgresPattern } from "@/lib/search/patterns";
import { readValue } from "@/lib/search/read";
import {
  readSearch,
  type Join,
  type Part,
  type SearchReading,
  type Term,
} from "@/lib/search/reader";
import { readManaValue, readNumberValue, readStatValue } from "@/lib/search/stats";
import {
  asNameWord,
  canonicalValue,
  readsNoNumber,
  setsNamed,
  valueAsRead,
} from "@/lib/search/words";
import type { SearchDaemon, Send, Tables } from "./daemon-client";
import {
  blockRelated,
  CLOSED_WORDS,
  colourValueTest,
  COMPARE,
  compareSets,
  constant,
  copyWordOf,
  costOf,
  dayOfIso,
  F,
  foldLettersAndDigits,
  foldName,
  groupRelated,
  hasTrigram,
  MULTICOLOUR_AS_COUNT,
  NUL,
  NULL_DAY,
  numberOp,
  numberOrStat,
  type Op,
  otherPlaceNamed,
  popcount,
  priceOp,
  reMatcher,
  setIn,
  sideOp,
  similarity,
  squashTag,
  T,
  termKey,
  textMatcher,
  truthTable,
  unaccentedLower,
} from "./daemon-ops";
import { aSetNamed, extrasShow, setsOf } from "./daemon-sets";
import type { SearchCard, SearchRequest, SearchResult, SearchWarning } from "./engine";
import { correction, SUGGESTION_SIMILARITY, typedNameWords, type DidYouMean } from "./names";
import { searchedPart, timedOut, warningsFor } from "./refusals";
import { textPattern } from "./text";

// A search through the search daemon (decision 159): the search read by the repository's
// own reader, every term compiled into one op against the snapshot's tables, and the lot
// sent as one search op. What only the card data can say (which patterns read, which
// tags exist, how far each shop is) is asked first, a round trip each.

const METRES_PER_MILE = 1609.344;

const FINISH_BIT: Record<string, number> = { nonfoil: 1, foil: 2, etched: 4 };
const URZA = "urza";
const FOUND_BY_URZA = ["urza's", "urzan"];
const LEFT_OUT_SET_TYPES = new Set(["promo", "masterpiece", "from_the_vault", "memorabilia"]);

type Page = Required<Pick<SearchRequest, "text" | "page" | "pageSize">> & { area?: Area };

// A search the time limit stopped, even while it read the daemon's tables, is refused as
// timed out, as Postgres's are.
export async function searchWithDaemon(
  daemon: SearchDaemon,
  request: Page,
  hiddenTags: readonly string[],
  deadline: number,
): Promise<SearchResult> {
  try {
    return await daemon.withTables(deadline, (tables, send) =>
      new Query(tables, send, hiddenTags, request.area).run(request),
    );
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    // Out of time before the tables were read, so before any term was looked up.
    const read = readText(request.text);
    return "reading" in read ? timedOut(warningsFor(read.reading, [])) : read;
  }
}

type Read = { reading: SearchReading; displayOptions: DisplayOptions };

// The search as read, with each term a later display option replaces marked so before
// anything is looked up, as engine.ts marks them; or the refusal of a text it can't read.
function readText(text: string): Read | SearchResult {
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

// A leaf answers one term: p for each printing, and q for each stock line of a copy word.
interface Leaf {
  p: Op;
  q?: Op;
}
type Node = { l: number; n: boolean } | { j: Join; n: boolean; c: Node[] };

// The typed name words did-you-mean looks at, sent with the search as leaves.
interface TypedNames {
  words: Term[];
  leaves: number[];
  typed: string;
  folded: string;
}

class Query {
  private readonly today: number;
  private readonly leaves: Leaf[] = [];
  private readonly leafOf = new Map<string, number>();
  // Each shop's distance from the search area's place, in metres, when a shop: term needs it.
  private metres: number[] | undefined;

  constructor(
    private readonly tables: Tables,
    private readonly send: Send,
    private readonly hiddenTags: readonly string[],
    private readonly area: Area | undefined,
  ) {
    this.today = dayOfIso(tables.dateFormat.format(new Date()));
  }

  async run({ text, page, pageSize }: Page): Promise<SearchResult> {
    const read = readText(text);
    if (!("reading" in read)) return read;
    const { reading, displayOptions } = read;
    let kept: SearchWarning[] = [];
    try {
      await this.markIgnoredTerms(reading);
      kept = await this.keptWarnings(reading);
      const warnings = warningsFor(reading, kept);
      const filter = searchedPart(reading, displayOptions, warnings);
      if ("ok" in filter) return filter;

      const extrasAll = displayOptions.extrasShown || extrasShow(this.tables, filter);
      const tree = this.node(filter);
      const typedNames = this.typedNames(reading.root!);
      const area = this.area;
      const reply = await this.send({
        op: "search",
        today: this.today,
        hidden: this.hiddenTags,
        leaves: this.leaves,
        tree,
        copy: this.hasCopyWord(filter),
        extrasAll,
        unique: displayOptions.unique,
        order: displayOptions.order,
        desc: displayOptions.direction === "desc",
        ...(displayOptions.prefer !== undefined && { prefer: displayOptions.prefer }),
        unstocked: displayOptions.unstockedShown,
        page,
        pageSize,
        ...(area && { area: { lat: area.place.lat, lng: area.place.lng, miles: area.miles } }),
        dym: typedNames ? { words: typedNames.leaves, folded: typedNames.folded } : null,
      });
      const { slug, name } = this.tables.meta.shops;
      // The shops in the area, with their miles (null with no area).
      const distance = new Float64Array(slug.length).fill(NaN);
      for (const [k, miles] of reply.areaShops as [number, number | null][]) {
        if (miles !== null) distance[k] = miles;
      }
      const cards = (reply.rows as Row[]).map((row) => cardOf(row, slug, name, distance));
      const total = reply.total as number;
      const leftOut = reply.leftOut as number;
      const names = reply.dym as string[] | null | undefined;
      const didYouMean =
        total === 0 && leftOut === 0 && typedNames && Array.isArray(names)
          ? suggestCorrection(reading.root!, text, typedNames, names)
          : undefined;
      return {
        ok: true,
        cards,
        total,
        leftOut,
        page,
        pageSize,
        warnings,
        ...(didYouMean && { didYouMean }),
      };
    } catch (error) {
      if (!isTimedOut(error)) throw error;
      return timedOut(warningsFor(reading, kept));
    }
  }

  // The search as a tree of leaves, one leaf a term.
  private node(part: Part): Node {
    if (part.type === "term") return { l: this.leaf(asNameWord(part) ?? part), n: part.negated };
    // An "and" or "or" works its parts out cheap first; only the order depends on the cost.
    const parts = [...part.parts].sort((a, b) => costOf(a) - costOf(b));
    return { j: part.join, n: part.negated, c: parts.map((p) => this.node(p)) };
  }

  private leaf(term: Term): number {
    const key = termKey(term);
    const known = this.leafOf.get(key);
    if (known !== undefined) return known;
    const copy = !readsNoNumber(term) ? copyWordOf(term) : undefined;
    const leaf: Leaf = { p: this.printingOp(term) };
    if (copy) leaf.q = this.copyPairSide(term, copy);
    this.leaves.push(leaf);
    this.leafOf.set(key, this.leaves.length - 1);
    return this.leaves.length - 1;
  }

  private hasCopyWord(part: Part): boolean {
    if (part.type === "group") return part.parts.some((p) => this.hasCopyWord(p));
    return copyWordOf(asNameWord(part) ?? part) !== undefined;
  }

  // engine.ts termCondition, as an op.
  private printingOp(typed: Term): Op {
    const nameWord = asNameWord(typed);
    if (nameWord) return this.printingOp(nameWord);
    const term = typed;
    if (readsNoNumber(term)) return constant(F);
    const copy = copyWordOf(term);
    if (copy) return this.copyPrintingSide(term, copy);
    if (CLOSED_WORDS.has(term.word)) {
      const canonical = canonicalValue(term.word, term.value);
      const key = `${term.word}|${term.comparison === "=" ? ":" : term.comparison}|${canonical}`;
      const found = canonical === undefined ? undefined : this.tables.closedIndex.get(key);
      if (found === undefined) throw new Error(`the snapshot has no closed term ${key}`);
      return { op: "closed", k: found };
    }
    const make = this.conditions[term.word];
    if (!make) throw new Error(`the search daemon has no condition for ${term.word}:`);
    return make(term);
  }

  private readonly conditions: Record<string, (term: Term) => Op> = {
    name: (t) => this.nameCondition(t),
    t: (t) => this.typeCondition(t),
    o: (t) => this.rulesTextCondition(t),
    fo: (t) => this.rulesTextCondition(t),
    ft: (t) => this.flavourTextCondition(t),
    kw: (t) => {
      const folded = foldLettersAndDigits(nameLettersAsRead(t.value));
      if (folded === "") return constant(F);
      return { op: "strcol", col: "foldedKeywords", m: { k: "inc", s: `|${folded}|` } };
    },
    a: (t) => {
      if (holdsControlCharacter(t.value)) return constant(F);
      return { op: "strcol", col: "foldedArtist", m: { k: "inc", s: foldName(t.value) } };
    },
    artists: (t) => numberOp("artistCount", t.comparison, aNumber(t)),
    wm: (t) => ({ op: "tupleHas", col: "watermarks", s: foldAeLigature(t.value).toLowerCase() }),
    border: (t) => ({ op: "strcol", col: "border", m: { k: "eq", s: t.value.toLowerCase() } }),
    c: (t) => this.colourCondition(t),
    id: (t) => this.colourCondition(t),
    produces: (t) => this.producedManaCondition(t),
    m: (t) => {
      const wanted = readValue(readManaCost(t.value), "mana");
      return {
        op: "mana",
        cmp: t.comparison === ":" ? ">=" : t.comparison,
        generic: String(wanted.generic),
        symbols: Object.entries(wanted.symbols),
      };
    },
    mv: (t) => {
      const value = readValue(readManaValue(t.value, t.comparison), "mana value");
      if (value.kind === "number" || value.kind === "stat")
        return sideOp("mv", value, t.comparison);
      return { op: "mvParity", rem: value.kind === "even" ? 0 : 1, neg: t.comparison === "!=" };
    },
    pow: (t) => sideOp("pow", readValue(readStatValue(t.value, "pow"), "stat"), t.comparison),
    tou: (t) => sideOp("tou", readValue(readStatValue(t.value, "tou"), "stat"), t.comparison),
    loy: (t) => sideOp("loy", readValue(readStatValue(t.value, "loy"), "stat"), t.comparison),
    pt: (t) => sideOp("pt", readValue(readStatValue(t.value, "pt"), "stat"), t.comparison),
    year: (t) => {
      const year = readNumberValue(t.value);
      return year.ok ? numberOp("year", t.comparison, year.value) : constant(F);
    },
    date: (t) => this.dateCondition(t),
    cn: (t) => this.collectorNumberCondition(t),
    s: (t) => this.setCodeCondition(t),
    b: (t) =>
      setIn(
        setsOf(this.tables.meta.sets, [t.value], (m, n) =>
          blockRelated(this.tables.meta.sets, m, n),
        ),
      ),
    g: (t) =>
      setIn(
        setsOf(this.tables.meta.sets, [t.value], (m, n) =>
          groupRelated(this.tables.meta.sets, m, n),
        ),
      ),
    in: (t) => this.printedInCondition(t),
    prints: (t) => numberOp("printCount", t.comparison, aNumber(t)),
    paperprints: (t) => numberOp("paperPrintCount", t.comparison, aNumber(t)),
    sets: (t) => numberOp("setCount", t.comparison, aNumber(t)),
    papersets: (t) => numberOp("paperSetCount", t.comparison, aNumber(t)),
    illustrations: (t) => numberOp("illustrationCount", t.comparison, aNumber(t)),
    function: (t) => this.tagCondition("function", t),
    art: (t) => this.tagCondition("art", t),
    usdfoil: (t) => priceOp("priceFoil", t),
    oracleid: (t) => ({ op: "oracleId", want: t.value.toLowerCase() }),
  };

  // names.ts
  private nameCondition(term: Term): Op {
    const read = marksAsRead(term.value);
    if (term.exact) {
      const matched = nameWordAsMatched(read);
      if (matched === "") return constant(T);
      return { op: "nameExact", matched, folded: foldName(nameLettersAsRead(read)) };
    }
    if (term.form === "regex") {
      return { op: "strcol", col: "name", m: reMatcher(postgresPattern(read), false, false) };
    }
    const matched = nameWordAsMatched(read);
    if (term.form === "quoted") {
      const phrase = phraseAsMatched(read);
      if (phrase === null) return constant(F);
      if (phrase.trim() === "") return constant(T);
      return {
        op: "nameQuoted",
        folded: foldName(read),
        typed: phrase.toLowerCase().replaceAll("æ", "ae"),
        trigram: hasTrigram(matched),
      };
    }
    if (matched === "") return constant(T);
    if (holdsControlCharacter(read)) return constant(F);
    return {
      op: "namePlain",
      folded: foldName(nameLettersAsRead(read)),
      matched,
      more: /[^a-z0-9]/.test(matched),
      trigram: hasTrigram(matched),
    };
  }

  // text.ts: t:
  private typeCondition(term: Term): Op {
    const inside = (): Op => ({ op: "strcol", col: "typeLine", m: textMatcher(term) });
    if (term.form === "regex") return inside();
    const typed = escapesAsRead(foldAeLigature(marksAsRead(term.value)));
    if (typed === null) return constant(F);
    const type = typed.replace(/\s+/g, " ").trim().toLowerCase();
    if (!this.tables.cardTypes.has(type)) return inside();
    const types = type === URZA ? [type, ...FOUND_BY_URZA] : [type];
    const escaped = types.map((t) => t.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
    const alternation = `(${escaped.join("|")})`;
    return {
      op: "typeKnown",
      line: {
        ...reMatcher(`(^|\\s)${alternation}(\\s|$)`, true, false),
        ...(types.length === 1 && /^[\x20-\x7e]+$/.test(type) && { lit: type }),
      },
      given: reMatcher(
        `(^|\\n)~ is also an? ([^.\\n]*[ ,])?${alternation}([ ,.\\n]|$)`,
        true,
        false,
      ),
    };
  }

  // text.ts: o: and fo:
  private rulesTextCondition(term: Term): Op {
    const tilde = term.value.includes("~");
    const col =
      term.word === "fo" ? (tilde ? "fTildeFull" : "fFull") : tilde ? "fTilde" : "fOracle";
    return { op: "faces", col, m: textMatcher(term) };
  }

  // text.ts: ft:
  private flavourTextCondition(term: Term): Op {
    const m = textMatcher(term);
    return term.form === "regex" ? { op: "flavorRegex", m } : { op: "faces", col: "fFlavor", m };
  }

  // colours.ts: each colour value's answer, for all 256 of them.
  private colourCondition(term: Term): Op {
    const value = readValue(readColours(withoutMarks(term.value)), "colour");
    const colourCount = value.kind === "colours" || value.kind === "colourless";
    const asColon = term.word === "id" ? "<=" : value.kind === "colourless" ? "=" : ">=";
    const comparison = term.comparison === ":" && colourCount ? asColon : term.comparison;
    const table = truthTable(colourValueTest(comparison, value));
    return { op: term.word === "id" ? "colourId" : "colourFaces", table };
  }

  private producedManaCondition(term: Term): Op {
    const wanted = readValue(readProducedMana(withoutMarks(term.value)), "produced mana");
    const kinds = (v: number) => popcount(v & 63);
    let test: (v: number) => boolean;
    if (wanted.kind === "count") {
      test = (v) => COMPARE[term.comparison](kinds(v), wanted.count);
    } else if (wanted.kind === "multicolour") {
      const [asCmp, asCount] = MULTICOLOUR_AS_COUNT[term.comparison];
      test = (v) => COMPARE[asCmp](kinds(v), asCount) && v !== 0;
    } else {
      const comparison = term.comparison === ":" ? ">=" : term.comparison;
      const sets = compareSets(comparison, wanted.bits);
      test = comparison === "<" || comparison === "<=" ? (v) => sets(v) && v !== 0 : sets;
    }
    return { op: "produced", table: truthTable(test) };
  }

  // dates.ts
  private dateCondition(term: Term): Op {
    const period = readDate(term.value);
    if (period === "invalid") return constant(F);
    let first: number | null;
    let last: number | null;
    if (period === undefined) {
      const lowered = term.value.toLowerCase();
      first = last =
        lowered === "now" || lowered === "today" ? this.today : this.setReleaseDay(lowered);
    } else {
      first = dayOfIso(period.first);
      last = dayOfIso(period.last);
    }
    if (first === null || last === null) return constant(NUL);
    return { op: "date", cmp: term.comparison, first, last };
  }

  private setReleaseDay(code: string): number | null {
    const { sets } = this.tables.meta;
    let found: number | null = null;
    for (let k = 0; k < sets.code.length; k++) {
      if (sets.code[k] !== code || !sets.current[k]) continue;
      // As Postgres refuses a subquery that finds two rows.
      if (found !== null)
        throw new Error("more than one row returned by a subquery used as an expression");
      found = sets.released[k] === NULL_DAY ? null : sets.released[k]!;
    }
    return found;
  }

  // sets.ts: cn:
  private collectorNumberCondition(term: Term): Op {
    if (term.form === "plain") {
      const number = readNumberValue(term.value);
      if (number.ok) return numberOp("collectorValue", term.comparison, number.value);
    }
    const typed = escapesAsRead(term.value);
    if (typed === null) return constant(F);
    return { op: "strcol", col: "collectorNumber", m: { k: "cn", s: typed.toLowerCase() } };
  }

  // sets.ts: s:
  private setCodeCondition(term: Term): Op {
    const typed = readValue(setsNamed(term.value), "s");
    const values = typed.map((v) => foldAeLigature(valueAsRead("s", v)));
    const codes = new Set(values.map((v) => v.toLowerCase()));
    const { code } = this.tables.meta.sets;
    for (const named of setsOf(this.tables.meta.sets, values, (m, n) => code[m] === code[n]))
      codes.add(named);
    return setIn(codes);
  }

  // printed-in.ts: every printing of a card with a shown printing that passes.
  private printedInCondition(typed: Term): Op {
    const term = { ...typed, value: valueAsRead(typed.word, typed.value) };
    const { code } = this.tables.meta.sets;
    const inSet = () =>
      setIn(setsOf(this.tables.meta.sets, [term.value], (m, n) => code[m] === code[n]));
    const other = this.otherPlace(term);
    const sub =
      other === undefined || aSetNamed(this.tables.meta.sets, term.value) ? inSet() : other;
    return { op: "cardsWhose", sub };
  }

  private otherPlace(term: Term): Op | undefined {
    const game = canonicalValue("game", term.value);
    if (game !== undefined) return { op: "tupleHas", col: "games", s: game };
    const setType = canonicalValue("st", term.value);
    if (setType !== undefined)
      return { op: "ownSetIn", sets: this.setsOfType((t) => t === setType) };
    const rarity = canonicalValue("r", term.value);
    if (rarity !== undefined && rarity === term.value.toLowerCase()) {
      return { op: "rarityIn", rarity, leftOut: this.setsOfType((t) => LEFT_OUT_SET_TYPES.has(t)) };
    }
    return undefined;
  }

  private setsOfType(test: (type: string) => boolean): number[] {
    return this.tables.meta.sets.type.flatMap((type, k) =>
      type !== null && test(type) ? [k] : [],
    );
  }

  // tags.ts
  private tagCondition(kind: "function" | "art", term: Term): Op {
    if (holdsControlCharacter(term.value)) return constant(F);
    return { op: "tag", kind, key: `${kind}|${squashTag(term.value)}` };
  }

  // Copy words, which a shop's stock line answers (copies.ts).
  private copyPrintingSide(term: Term, copy: string): Op {
    if (copy === "is") {
      const canonical = canonicalValue("is", term.value);
      const found = this.tables.closedIndex.get(`is|:|${canonical}`);
      if (found === undefined) throw new Error(`the snapshot has no closed term is:${canonical}`);
      return { op: "closed", k: found };
    }
    if (copy === "usd") return priceOp("price", term);
    if (copy === "lang") {
      const code = readValue(readLanguage(term.value), "lang");
      return code === ANY_LANGUAGE ? constant(T) : { op: "lang", code };
    }
    // shopprice: and shop: need a copy (NEEDS_A_COPY).
    return constant(NUL);
  }

  // A copy word's side over stock lines.
  private copyPairSide(term: Term, copy: string): Op {
    if (copy === "is") return { op: "pFinish", bit: FINISH_BIT[canonicalValue("is", term.value)!] };
    if (copy === "lang") {
      const code = readValue(readLanguage(term.value), "lang");
      return code === ANY_LANGUAGE ? { op: "pLang" } : { op: "pLang", code };
    }
    if (copy === "usd" || copy === "shopprice") {
      const value = aNumber(term);
      return {
        op: copy === "usd" ? "pUsd" : "pShopPrice",
        cmp: term.comparison,
        ...numberOrStat(value),
      };
    }
    if (copy === "shop") return { op: "pShop", shops: this.shopsNamed(term.value) };
    throw new Error(`the search daemon has no stock line side for ${copy}:`);
  }

  // Shops, and the search area.
  private shopInArea(k: number, area: Area): boolean {
    return this.metres![k]! <= area.miles * METRES_PER_MILE;
  }

  // The listed shops a shop: value names: by slug, or by a piece of the name.
  private shopsNamed(value: string, inArea?: boolean): number[] {
    const { slug, name, listed } = this.tables.meta.shops;
    const lower = value.toLowerCase();
    const out: number[] = [];
    for (let k = 0; k < slug.length; k++) {
      if (!listed[k]) continue;
      if (!(slug[k]!.toLowerCase() === lower || name[k]!.toLowerCase().includes(lower))) continue;
      if (this.area && inArea !== undefined && this.shopInArea(k, this.area) !== inArea) continue;
      out.push(k);
    }
    return out;
  }

  // engine.ts markIgnoredTerms: whether each pattern reads, as the daemon's pattern engine
  // says, and whether each tag exists and isn't hidden, one round trip each.
  private async markIgnoredTerms(reading: SearchReading): Promise<void> {
    const tagKeys: string[] = [];
    const patterns = new Map<Term, string>();
    for (const term of reading.terms) {
      if (term.treatment.kind !== "searched") continue;
      if (term.form === "regex") {
        const pattern =
          term.word === "name" ? postgresPattern(marksAsRead(term.value)) : textPattern(term.value);
        patterns.set(term, pattern);
        continue;
      }
      const searched = asNameWord(term) ?? term;
      if (
        (searched.word === "function" || searched.word === "art") &&
        !holdsControlCharacter(searched.value)
      ) {
        tagKeys.push(`${searched.word}|${squashTag(searched.value)}`);
      }
    }
    const problems = new Map<Term, string>();
    if (patterns.size > 0) {
      const reply = await this.send({ op: "regex_check", patterns: [...patterns.values()] });
      const found = reply.problems as (string | null)[];
      [...patterns.keys()].forEach((term, k) => found[k] && problems.set(term, found[k]));
    }
    const tagCounts = new Map<string, [number, number]>();
    if (tagKeys.length > 0) {
      const reply = await this.send({ op: "tags", keys: tagKeys, hidden: this.hiddenTags });
      (reply.counts as [number, number][]).forEach((count, k) => tagCounts.set(tagKeys[k]!, count));
    }
    for (const term of reading.terms) {
      if (term.treatment.kind !== "searched") continue;
      if (term.form === "regex") {
        const problem = problems.get(term);
        if (problem) term.treatment = { kind: "invalid", reason: `invalid pattern: ${problem}` };
        continue;
      }
      const unknown = this.checks(asNameWord(term) ?? term, tagCounts).find(
        (check) => !check.known,
      );
      if (unknown) term.treatment = { kind: "unknown", reason: unknown.reason };
    }
  }

  // The word groups' checks.
  private checks(term: Term, tagCounts: Map<string, [number, number]>) {
    switch (term.word) {
      case "kw": {
        const folded = foldLettersAndDigits(nameLettersAsRead(term.value));
        const known =
          !holdsControlCharacter(term.value) && folded !== "" && this.tables.keywords.has(folded);
        return [{ known, reason: `unknown keyword "${term.value}"` }];
      }
      case "date": {
        if (
          readDate(term.value) !== undefined ||
          ["now", "today"].includes(term.value.toLowerCase())
        ) {
          return [];
        }
        const code = term.value.toLowerCase();
        const sets = this.tables.meta.sets;
        const known = sets.code.some((c, k) => c === code && sets.current[k] === 1);
        return [{ known, reason: `date: "${term.value}" isn't a date or a set code` }];
      }
      case "in": {
        const asRead = { ...term, value: valueAsRead(term.word, term.value) };
        if (otherPlaceNamed(asRead)) return [];
        const reason = `in: "${term.value}" isn't a set, set type, game, rarity or language`;
        return [{ known: aSetNamed(this.tables.meta.sets, asRead.value), reason }];
      }
      case "function":
      case "art": {
        const kind = term.word;
        const [all, visible] = holdsControlCharacter(term.value)
          ? [0, 0]
          : (tagCounts.get(`${kind}|${squashTag(term.value)}`) ?? [0, 0]);
        return [
          { known: all > 0, reason: `no ${kind} tag is named "${term.value}"` },
          { known: visible > 0, reason: `the ${kind} tag "${term.value}" is hidden` },
        ];
      }
      default:
        return [];
    }
  }

  // shops.ts keptWarnings: a shop: term naming no shop, or only shops outside the area.
  private async keptWarnings(reading: SearchReading): Promise<SearchWarning[]> {
    const shopTerms = reading.terms.filter(
      (term) => term.treatment.kind === "searched" && term.word === "shop",
    );
    if (shopTerms.length > 0 && this.area && !this.metres) {
      const { lat, lng } = this.area.place;
      this.metres = (await this.send({ op: "distances", lat, lng })).metres as number[];
    }
    return shopTerms.flatMap((term) => {
      const warning = this.shopWarning(term);
      if (!warning) return [];
      const { span } = term;
      return [{ text: reading.text.slice(span.start, span.end), ...warning, span }];
    });
  }

  private shopWarning(term: Term): Pick<SearchWarning, "kind" | "reason"> | undefined {
    const area = this.area;
    if (this.shopsNamed(term.value, area ? true : undefined).length > 0) return undefined;
    const outside = area ? this.shopsNamed(term.value, false) : [];
    if (!area || outside.length === 0) {
      return { kind: "no-such-shop", reason: `no shop matches "${term.value}"` };
    }
    const { slug, name } = this.tables.meta.shops;
    const away = outside
      .map((k) => ({ k, miles: Math.round(this.metres![k]! * 1e8) / 1e8 / METRES_PER_MILE }))
      .sort((a, b) => a.miles - b.miles || slug[a.k]!.localeCompare(slug[b.k]!, "en-US"))
      .map(({ k, miles }) => `${name[k]} is ${miles.toFixed(1)} miles away`);
    const reason = `${away.join(", ")}, outside the ${Number(area.miles.toFixed(1))}-mile search area`;
    return { kind: "outside-area", reason };
  }

  // names.ts suggestCorrection: the typed name words go along with the search as leaves,
  // and the daemon answers with the names of allowed printings like them when nothing
  // matched and no printing holds every word.
  private typedNames(root: Part): TypedNames | undefined {
    const words = typedNameWords(root);
    if (words.length === 0) return undefined;
    const typed = words.map((word) => `${word.typed}${word.value}`).join(" ");
    const folded = foldName(typed);
    if (folded === "") return undefined;
    return { words, leaves: words.map((w) => this.leaf(asNameWord(w) ?? w)), typed, folded };
  }
}

function suggestCorrection(
  root: Part,
  text: string,
  { words, typed }: TypedNames,
  names: string[],
): DidYouMean | undefined {
  const name = bestFace(typed, names);
  return name === undefined ? undefined : correction(root, text, words, name);
}

// The face most like the typed words (similarity of at least SUGGESTION_SIMILARITY) among
// the names found, as names.ts's suggestedName orders them.
function bestFace(typedWords: string, names: string[]): string | undefined {
  const typed = unaccentedLower(nameLettersAsRead(typedWords));
  let best: { face: string; score: number; folded: string } | undefined;
  for (const name of names) {
    // a one-faced name is its only face
    const faces = name.includes(" // ") ? [...name.split(" // "), name] : [name];
    for (const face of faces) {
      const score = similarity(typed, unaccentedLower(nameLettersAsRead(face)));
      if (score < SUGGESTION_SIMILARITY) continue;
      const folded = foldName(face);
      const sooner =
        !best ||
        score > best.score ||
        (score === best.score &&
          (folded < best.folded ||
            (folded === best.folded && face.localeCompare(best.face, "en-US") < 0)));
      if (sooner) best = { face, score, folded };
    }
  }
  return best?.face;
}

function aNumber(term: Term) {
  return readValue(readNumberValue(term.value), "number");
}

// lcb-search writes each card as one flat row: card key, 1 when the oracle id is that key
// (0 for none), name, scryfall id, set, collector number, release day, 1 when in stock, then
// a shop index and its lowest price for each shop, in shown order.
type Row = (string | number | null)[];

function cardOf(row: Row, slug: string[], name: string[], distance: Float64Array): SearchCard {
  const shops: SearchCard["shops"] = [];
  for (let z = 8; z < row.length; z += 2) {
    const k = row[z] as number;
    const lowestShopPrice = row[z + 1] as string | null;
    const miles = distance[k]!;
    const shop = { slug: slug[k]!, name: name[k]! };
    shops.push(
      Number.isNaN(miles)
        ? { ...shop, lowestShopPrice }
        : { ...shop, distanceMiles: miles, lowestShopPrice },
    );
  }
  const cardKey = row[0] as string;
  return {
    cardKey,
    oracleId: row[1] ? cardKey : null,
    name: row[2] as string,
    printing: {
      scryfallId: row[3] as string,
      setCode: row[4] as string,
      collectorNumber: row[5] as string,
      releasedAt: row[6] as string,
    },
    inStock: row[7] === 1,
    shops,
  };
}
