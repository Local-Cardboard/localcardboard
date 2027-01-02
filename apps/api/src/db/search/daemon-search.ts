import {
  escapesAsRead,
  foldAeLigature,
  holdsControlCharacter,
  lettersLowered,
  marksAsRead,
  nameLettersAsRead,
  nameWordAsMatched,
  phraseAsMatched,
  phraseValueCaseFolded,
  shopNameFolded,
} from "@/db/fold";
import { METRES_PER_MILE, milesFromMetres, type Area } from "@/db/geography";
import { isTimedOut, type Db } from "@/db/query";
import type { DaemonSearchMeta } from "@/db/response-cache";
import { CARD_IMAGE_BASE, isCardImage, shownImages } from "@/db/shown-printings";
import { stockCoverage } from "@/db/stock";
import type { CardImage } from "@/lib/contract";
import { readColours, readProducedMana, withoutMarks } from "@/lib/search/colours";
import { readDate } from "@/lib/search/dates";
import { ANY_LANGUAGE, readLanguage } from "@/lib/search/languages";
import { readDevotion, readManaCost } from "@/lib/search/mana";
import { postgresPattern } from "@/lib/search/patterns";
import { readValue } from "@/lib/search/read";
import type { Join, Part, SearchReading, Term } from "@/lib/search/reader";
import { readManaValue, readNumberValue, readStatValue } from "@/lib/search/stats";
import {
  asNameWord,
  canonicalValue,
  readsNoNumber,
  setsNamed,
  valueAsRead,
} from "@/lib/search/words";
import {
  DaemonOutOfTime,
  throughDaemon,
  type SearchDaemon,
  type Send,
  type Tables,
} from "./daemon-client";
import { MIN_MESSAGES, RequestTooDeep } from "./daemon-connection";
import {
  aSetNamed,
  blockRelated,
  CLOSED_WORDS,
  closedKey,
  colourValueTest,
  COMPARE,
  compareSets,
  constant,
  COPY_IS,
  COPY_WORDS,
  copyWordOf,
  costOf,
  dayOfIso,
  extrasShow,
  F,
  foldName,
  groupRelated,
  NUL,
  NULL_DAY,
  numberOp,
  numberOrStat,
  openAsciiTrigramMatcher,
  popcount,
  priceOp,
  reMatcher,
  setIn,
  setsOf,
  sideOp,
  similarity,
  squashTag,
  T,
  termKey,
  textMatcher,
  trigramSet,
  truthTable,
  unaccentedLower,
  type Op,
} from "./daemon-ops";
import type { SearchCard, SearchRequest, SearchResult, SearchWarning } from "./engine";
import { correction, SUGGESTION_SIMILARITY, typedNameWords, type DidYouMean } from "./names";
import { readText, searchedPart, timedOut, warningsFor, type ReadText } from "./refusals";
import {
  colourComparison,
  hasTrigram,
  LEFT_OUT_SET_TYPES,
  MULTICOLOUR_AS_COUNT,
  placeNamed,
  termPattern,
  TODAY,
  typesFoundBy,
  typesGiven,
  wholeTypes,
} from "./sql-helpers";
import { missingShopWarning, type KeptWarning } from "./word-group";

const FINISH_BIT: Record<string, number> = { nonfoil: 1, foil: 2, etched: 4 };
const KEPT_WARNING_WORD = "shop";

type Page = Required<Pick<SearchRequest, "text" | "page" | "pageSize">> & {
  area?: Area;
  includeUnstocked?: boolean;
  read?: ReadText;
  onCacheMeta?: (meta: DaemonSearchMeta) => void;
};

export async function searchWithDaemon<Hit extends object = never>(
  db: Db,
  request: Page,
  hiddenTags: readonly string[],
  deadline: number,
  signal?: AbortSignal,
  onGeneration?: (generation: string) => Hit | undefined,
): Promise<SearchResult | Hit | undefined> {
  try {
    return await throughDaemon(
      db,
      deadline,
      (daemon, reserveFallback, generation) =>
        daemon.withTables(
          deadline,
          (tables, send) => new Query(tables, send, hiddenTags, request.area).run(request),
          reserveFallback,
          generation,
        ),
      undefined,
      signal,
      onGeneration,
    );
  } catch (error) {
    if (!isTimedOut(error)) throw error;
    const read = readText(request.text);
    return "reading" in read ? timedOut(warningsFor(read.reading, [])) : read;
  }
}

/** Runs a small search on this reader alone. Throws unless the site can use its reply. */
export async function testSearch(reader: SearchDaemon, deadline: number, generation: string) {
  const request = { text: "sol ring", page: 1, pageSize: 1, includeUnstocked: true };
  const result = await reader.withTables(
    deadline,
    (tables, send) => new Query(tables, send, [], undefined).run(request),
    false,
    generation,
  );
  if (!result.ok) throw new Error(`the test search was refused as ${result.refusal}`);
}

const MOST_SHORT_TERMS = 4;
const MOST_SHORT_WORDS = 30;

const searchesPattern = ({ terms }: SearchReading) =>
  terms.some(({ form, treatment }) => form === "regex" && treatment.kind === "searched");

/**
 * One with a pattern, or with more terms than most players type. Words of a name have a limit of
 * their own, above the longest card name's. An exact name is a term like any other.
 */
export function isLongSearch(reading: SearchReading): boolean {
  const searched = reading.terms.filter(({ treatment }) => treatment.kind === "searched");
  const words = searched.filter(({ word, exact }) => word === "name" && !exact).length;
  return (
    searchesPattern(reading) ||
    searched.length - words > MOST_SHORT_TERMS ||
    words > MOST_SHORT_WORDS
  );
}

interface Leaf {
  p: Op;
  q?: Op;
}
type Node = { l: number; n: boolean } | { j: Join; n: boolean; c: Node[] };

type TagCounts = Map<string, [number, number]>;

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
  private metres: number[] | undefined;

  constructor(
    private readonly tables: Tables,
    private readonly send: Send,
    private readonly hiddenTags: readonly string[],
    private readonly area: Area | undefined,
  ) {
    this.today = dayOfIso(tables.dateFormat.format(new Date()));
  }

  async run(request: Page): Promise<SearchResult> {
    const { text, page, pageSize, includeUnstocked } = request;
    // Consume any pre-parsed reading once so retries after a stale generation re-parse
    // cleanly without seeing mutated term treatments.
    const read = request.read ?? readText(text);
    request.read = undefined;
    if (!("reading" in read)) return read;
    const { reading, displayOptions } = read;
    // Before any term is marked as ignored, as the endpoint counts them.
    const long = isLongSearch(reading);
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
        long,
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
        unstocked: Boolean(includeUnstocked) || displayOptions.unstockedShown,
        page,
        pageSize,
        ...(area && { area: { lat: area.place.lat, lng: area.place.lng, miles: area.miles } }),
        dym: typedNames ? { words: typedNames.leaves, folded: typedNames.folded } : null,
      });
      const { slug, name, arrived } = this.tables.meta.shops;
      const distance = new Float64Array(slug.length).fill(NaN);
      const areaShops = reply.areaShops as [number, number | null][];
      let shopsWithArrivals = 0;
      for (const [k, miles] of areaShops) {
        if (arrived[k]) shopsWithArrivals++;
        if (miles !== null) distance[k] = miles;
      }
      const rows = reply.rows as Row[];
      const { images } = reply;
      if (!Array.isArray(images) || images.length !== rows.length) {
        throw new Error("the search daemon sent a page without printing images");
      }
      const legacyOnly = reply.messages === MIN_MESSAGES;
      const cards = rows.map((row, i) =>
        cardOf(row, images[i] as CompactImages, slug, name, distance, legacyOnly),
      );
      const total = reply.total as number;
      const leftOut = reply.leftOut as number;
      const names = reply.dym as string[] | null | undefined;
      const didYouMean =
        total === 0 && leftOut === 0 && typedNames && Array.isArray(names)
          ? suggestCorrection(reading.root!, text, typedNames, names)
          : undefined;
      if (!(total === 0 && leftOut === 0 && didYouMean === undefined)) {
        request.onCacheMeta?.({
          generation: this.tables.meta.generation,
          today: this.today,
          timeZone: this.tables.meta.timeZone,
        });
      }
      return {
        ok: true,
        cards,
        coverage: stockCoverage(areaShops.length, shopsWithArrivals),
        total,
        leftOut,
        page,
        pageSize,
        warnings,
        ...(didYouMean && { didYouMean }),
      };
    } catch (error) {
      // A pattern too slow for the daemon is usually too slow for Postgres. Four of those would
      // hold all of its places, and every other search would be turned away until they ended.
      const isSlowPattern = error instanceof DaemonOutOfTime && searchesPattern(reading);
      // A search nested too deep for the daemon would always run on Postgres, so four of those
      // could hold its places too, with a pattern or without.
      const staysOffPostgres = isSlowPattern || error instanceof RequestTooDeep;
      if (!staysOffPostgres && !isTimedOut(error)) throw error;
      return timedOut(warningsFor(reading, kept));
    }
  }

  private node(part: Part): Node {
    if (part.type === "term") return { l: this.leaf(asNameWord(part) ?? part), n: part.negated };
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

  private printingOp(term: Term): Op {
    if (readsNoNumber(term)) return constant(F);
    const copy = copyWordOf(term);
    if (copy) return this.copyPrintingSide(term, copy);
    if (CLOSED_WORDS.has(term.word)) {
      const canonical = canonicalValue(term.word, term.value);
      const key = closedKey(term.word, term.comparison, canonical);
      const found = canonical === undefined ? undefined : this.tables.closedIndex.get(key);
      if (found === undefined) throw new Error(`the snapshot has no closed term ${key}`);
      return { op: "closed", k: found };
    }
    const make = Query.conditions[term.word];
    if (!make) throw new Error(`the search daemon has no condition for ${term.word}:`);
    return make(this, term);
  }

  static readonly conditions: Record<string, (query: Query, term: Term) => Op> = {
    name: (q, t) => q.nameCondition(t),
    t: (q, t) => q.typeCondition(t),
    o: (q, t) => q.rulesTextCondition(t),
    fo: (q, t) => q.rulesTextCondition(t),
    ft: (q, t) => q.flavourTextCondition(t),
    kw: (_, t) => {
      const folded = foldName(t.value);
      if (folded === "") return constant(F);
      return { op: "strcol", col: "foldedKeywords", m: { k: "inc", s: `|${folded}|` } };
    },
    a: (_, t) => {
      if (holdsControlCharacter(t.value)) return constant(F);
      return { op: "strcol", col: "foldedArtist", m: { k: "inc", s: foldName(t.value) } };
    },
    artists: (_, t) => numberOp("artistCount", t.comparison, aNumber(t)),
    wm: (_, t) => ({
      op: "tupleHas",
      col: "watermarks",
      s: lettersLowered(foldAeLigature(t.value)),
    }),
    border: (_, t) => ({ op: "strcol", col: "border", m: { k: "eq", s: lettersLowered(t.value) } }),
    c: (q, t) => q.colourCondition(t),
    id: (q, t) => q.colourCondition(t),
    produces: (q, t) => q.producedManaCondition(t),
    m: (_, t) => {
      const wanted = readValue(readManaCost(t.value), "mana");
      return {
        op: "mana",
        cmp: t.comparison === ":" ? ">=" : t.comparison,
        generic: String(wanted.generic),
        symbols: Object.entries(wanted.symbols),
      };
    },
    devotion: (_, t) => {
      const { colours, count } = readValue(readDevotion(t.value), "devotion");
      const cmp = t.comparison === ":" ? ">=" : t.comparison;
      return { op: "devotion", cmp, colours: colours.join(""), count };
    },
    mv: (_, t) => {
      const value = readValue(readManaValue(t.value, t.comparison), "mana value");
      if (value.kind === "number" || value.kind === "stat")
        return sideOp("mv", value, t.comparison);
      return { op: "mvParity", rem: value.kind === "even" ? 0 : 1, neg: t.comparison === "!=" };
    },
    pow: (_, t) => sideOp("pow", readValue(readStatValue(t.value, "pow"), "stat"), t.comparison),
    tou: (_, t) => sideOp("tou", readValue(readStatValue(t.value, "tou"), "stat"), t.comparison),
    loy: (_, t) => sideOp("loy", readValue(readStatValue(t.value, "loy"), "stat"), t.comparison),
    pt: (_, t) => sideOp("pt", readValue(readStatValue(t.value, "pt"), "stat"), t.comparison),
    year: (_, t) => {
      const year = readNumberValue(t.value);
      return year.ok ? numberOp("year", t.comparison, year.value) : constant(F);
    },
    date: (q, t) => q.dateCondition(t),
    cn: (q, t) => q.collectorNumberCondition(t),
    s: (q, t) => q.setCodeCondition(t),
    b: (q, t) =>
      setIn(
        setsOf(q.tables.meta.sets, [t.value], (m, n) => blockRelated(q.tables.meta.sets, m, n)),
      ),
    g: (q, t) =>
      setIn(
        setsOf(q.tables.meta.sets, [t.value], (m, n) => groupRelated(q.tables.meta.sets, m, n)),
      ),
    in: (q, t) => q.printedInCondition(t),
    prints: (_, t) => numberOp("printCount", t.comparison, aNumber(t)),
    paperprints: (_, t) => numberOp("paperPrintCount", t.comparison, aNumber(t)),
    sets: (_, t) => numberOp("setCount", t.comparison, aNumber(t)),
    papersets: (_, t) => numberOp("paperSetCount", t.comparison, aNumber(t)),
    illustrations: (_, t) => numberOp("illustrationCount", t.comparison, aNumber(t)),
    edhrec: (_, t) => numberOp("edhrec", t.comparison, aNumber(t)),
    function: (q, t) => q.tagCondition("function", t),
    art: (q, t) => q.tagCondition("art", t),
    usdfoil: (_, t) => priceOp("priceFoil", t),
    oracleid: (_, t) => ({ op: "oracleId", want: t.value.toLowerCase() }),
  };

  private nameCondition(term: Term): Op {
    const read = marksAsRead(term.value);
    if (term.exact) {
      const matched = nameWordAsMatched(read);
      if (matched === "") return constant(T);
      return { op: "nameExact", matched, folded: foldName(read) };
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
        typed: phraseValueCaseFolded(phrase),
        trigram: hasTrigram(matched),
      };
    }
    if (matched === "") return constant(T);
    if (holdsControlCharacter(read)) return constant(F);
    return {
      op: "namePlain",
      folded: foldName(read),
      matched,
      more: /[^a-z0-9]/.test(matched),
      trigram: hasTrigram(matched),
    };
  }

  private typeCondition(term: Term): Op {
    const inside = (): Op => ({ op: "strcol", col: "typeLine", m: textMatcher(term) });
    if (term.form === "regex") return inside();
    const typed = escapesAsRead(foldAeLigature(marksAsRead(term.value)));
    if (typed === null) return constant(F);
    const type = lettersLowered(typed.replace(/\s+/g, " ").trim());
    if (!this.tables.cardTypes.has(type)) return inside();
    const types = typesFoundBy(type);
    return {
      op: "typeKnown",
      line: {
        ...reMatcher(wholeTypes(types), true, false),
        ...(types.length === 1 && /^[\x20-\x7e]+$/.test(type) && { lit: type }),
      },
      given: reMatcher(typesGiven(types), true, false),
    };
  }

  private rulesTextCondition(term: Term): Op {
    const tilde = term.value.includes("~");
    const col =
      term.word === "fo" ? (tilde ? "fTildeFull" : "fFull") : tilde ? "fTilde" : "fOracle";
    return { op: "faces", col, m: textMatcher(term) };
  }

  private flavourTextCondition(term: Term): Op {
    const m = textMatcher(term);
    return term.form === "regex" ? { op: "flavorRegex", m } : { op: "faces", col: "fFlavor", m };
  }

  private colourCondition(term: Term): Op {
    const value = readValue(readColours(withoutMarks(term.value)), "colour");
    const table = truthTable(colourValueTest(colourComparison(term, value), value));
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

  private dateCondition(term: Term): Op {
    const period = readDate(term.value);
    if (period === "invalid") return constant(F);
    let first: number | null;
    let last: number | null;
    if (period === undefined) {
      const lowered = lettersLowered(term.value);
      first = last = TODAY.has(lowered) ? this.today : this.setReleaseDay(lowered);
    } else {
      first = dayOfIso(period.first);
      last = dayOfIso(period.last);
    }
    if (first === null || last === null) return constant(F);
    return { op: "date", cmp: term.comparison, first, last };
  }

  private setReleaseDay(code: string): number | null {
    const { sets } = this.tables.meta;
    let found: number | null = null;
    for (let k = 0; k < sets.code.length; k++) {
      if (sets.code[k] !== code || !sets.current[k]) continue;
      if (found !== null)
        throw new Error("more than one row returned by a subquery used as an expression");
      found = sets.released[k] === NULL_DAY ? null : sets.released[k]!;
    }
    return found;
  }

  private collectorNumberCondition(term: Term): Op {
    if (term.form === "plain") {
      const number = readNumberValue(term.value);
      if (number.ok) return numberOp("collectorValue", term.comparison, number.value);
    }
    const typed = escapesAsRead(term.value);
    if (typed === null) return constant(F);
    return { op: "strcol", col: "collectorNumber", m: { k: "cn", s: lettersLowered(typed) } };
  }

  private setCodeCondition(term: Term): Op {
    const typed = readValue(setsNamed(term.value), "s");
    const values = typed.map((v) => foldAeLigature(valueAsRead("s", v)));
    const codes = new Set(values.map(lettersLowered));
    const { code } = this.tables.meta.sets;
    for (const named of setsOf(this.tables.meta.sets, values, (m, n) => code[m] === code[n]))
      codes.add(named);
    return setIn(codes);
  }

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
    const place = placeNamed(term.value);
    if (place === undefined) return undefined;
    if ("game" in place) return { op: "tupleHas", col: "games", s: place.game };
    if ("setType" in place) {
      return { op: "ownSetIn", sets: this.setsOfType((t) => t === place.setType) };
    }
    const leftOut = this.setsOfType((t) => LEFT_OUT_SET_TYPES.includes(t));
    return { op: "rarityIn", rarity: place.rarity, leftOut };
  }

  private setsOfType(test: (type: string) => boolean): number[] {
    return this.tables.meta.sets.type.flatMap((type, k) =>
      type !== null && test(type) ? [k] : [],
    );
  }

  private tagCondition(kind: "function" | "art", term: Term): Op {
    if (holdsControlCharacter(term.value)) return constant(F);
    return { op: "tag", kind, key: `${kind}|${squashTag(term.value)}` };
  }

  private copyPrintingSide(term: Term, copy: string): Op {
    if (copy === "is") {
      const canonical = canonicalValue("is", term.value);
      const found = this.tables.closedIndex.get(closedKey("is", ":", canonical));
      if (found === undefined) throw new Error(`the snapshot has no closed term is:${canonical}`);
      return { op: "closed", k: found };
    }
    if (copy === "usd") return priceOp("price", term);
    if (copy === "lang") {
      const code = readValue(readLanguage(term.value), "lang");
      return code === ANY_LANGUAGE ? constant(T) : { op: "lang", code };
    }
    return constant(NUL);
  }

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

  private shopInArea(k: number, area: Area): boolean {
    return this.metres![k]! <= area.miles * METRES_PER_MILE;
  }

  private shopsNamed(value: string, inArea?: boolean): number[] {
    const { slug, name, listed } = this.tables.meta.shops;
    const typed = shopNameFolded(value);
    const out: number[] = [];
    for (let k = 0; k < slug.length; k++) {
      if (!listed[k]) continue;
      const named = slug[k]!.toLowerCase() === typed || shopNameFolded(name[k]!).includes(typed);
      if (!named) continue;
      if (this.area && inArea !== undefined && this.shopInArea(k, this.area) !== inArea) continue;
      out.push(k);
    }
    return out;
  }

  private async markIgnoredTerms(reading: SearchReading): Promise<void> {
    const tagKeys: string[] = [];
    const patterns = new Map<Term, string>();
    for (const term of reading.terms) {
      if (term.treatment.kind !== "searched") continue;
      if (term.form === "regex") {
        patterns.set(term, termPattern(term));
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
    const tagCounts: TagCounts = new Map();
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
      const searched = asNameWord(term) ?? term;
      const checks = Query.checks[searched.word]?.(this, searched, tagCounts) ?? [];
      const unknown = checks.find((check) => !check.known);
      if (unknown) term.treatment = { kind: "unknown", reason: unknown.reason };
    }
  }

  static readonly checks: Record<
    string,
    (query: Query, term: Term, tagCounts: TagCounts) => { known: boolean; reason: string }[]
  > = {
    kw: (q, term) => {
      const folded = foldName(term.value);
      const known =
        !holdsControlCharacter(term.value) && folded !== "" && q.tables.keywords.has(folded);
      return [{ known, reason: `unknown keyword "${term.value}"` }];
    },
    date: (q, term) => {
      if (readDate(term.value) !== undefined || TODAY.has(term.value.toLowerCase())) return [];
      const code = lettersLowered(term.value);
      const sets = q.tables.meta.sets;
      const known = sets.code.some((c, k) => c === code && sets.current[k] === 1);
      return [{ known, reason: `date: "${term.value}" isn't a date or a set code` }];
    },
    in: (q, term) => {
      const asRead = { ...term, value: valueAsRead(term.word, term.value) };
      if (placeNamed(asRead.value)) return [];
      const reason = `in: "${term.value}" isn't a set, set type, game, rarity or language`;
      return [{ known: aSetNamed(q.tables.meta.sets, asRead.value), reason }];
    },
    function: (_, term, tagCounts) => tagChecks("function", term, tagCounts),
    art: (_, term, tagCounts) => tagChecks("art", term, tagCounts),
  };

  private async keptWarnings(reading: SearchReading): Promise<SearchWarning[]> {
    const shopTerms = reading.terms.filter(
      (term) => term.treatment.kind === "searched" && term.word === KEPT_WARNING_WORD,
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

  private shopWarning(term: Term): KeptWarning | undefined {
    const area = this.area;
    if (this.shopsNamed(term.value, area ? true : undefined).length > 0) return undefined;
    const { slug, name } = this.tables.meta.shops;
    const miles = (k: number) => milesFromMetres(this.metres![k]!);
    const outside = (area ? this.shopsNamed(term.value, false) : [])
      .map((k) => ({ k, name: name[k]!, distanceMiles: miles(k) }))
      .sort(
        (a, b) =>
          a.distanceMiles - b.distanceMiles || slug[a.k]!.localeCompare(slug[b.k]!, "en-US"),
      );
    return missingShopWarning(term.value, area, outside);
  }

  private typedNames(root: Part): TypedNames | undefined {
    const words = typedNameWords(root);
    if (words.length === 0) return undefined;
    const typed = words.map((word) => `${word.typed}${word.value}`).join(" ");
    const folded = foldName(typed);
    if (folded === "") return undefined;
    return { words, leaves: words.map((w) => this.leaf(asNameWord(w) ?? w)), typed, folded };
  }
}

function tagChecks(kind: "function" | "art", term: Term, tagCounts: TagCounts) {
  const [all, visible] = holdsControlCharacter(term.value)
    ? [0, 0]
    : (tagCounts.get(`${kind}|${squashTag(term.value)}`) ?? [0, 0]);
  return [
    { known: all > 0, reason: `no ${kind} tag is named "${term.value}"` },
    { known: visible > 0, reason: `the ${kind} tag "${term.value}" is hidden` },
  ];
}

// @internal
export function daemonWords() {
  return {
    conditions: new Set(Object.keys(Query.conditions)),
    closedWords: CLOSED_WORDS,
    copyWords: COPY_WORDS,
    copyIsWords: COPY_IS,
    checks: new Set(Object.keys(Query.checks)),
    keptWarnings: new Set([KEPT_WARNING_WORD]),
  };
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

// @internal
export function bestFace(typedWords: string, names: string[]): string | undefined {
  const typedLetters = unaccentedLower(nameLettersAsRead(typedWords));
  const ascii = openAsciiTrigramMatcher(typedLetters);
  let typedSet: Set<string> | undefined = ascii ? undefined : trigramSet(typedLetters);
  const typedSize = ascii ? ascii.size : typedSet!.size;
  if (typedSize === 0) {
    ascii?.release();
    return undefined;
  }
  const minTrigrams = typedSize * SUGGESTION_SIMILARITY;
  let best: { face: string; score: number; folded: string } | undefined;

  const consider = (source: string, start: number, end: number) => {
    let score = ascii ? ascii.score(source, start, end, minTrigrams) : -1;
    let face: string | undefined;
    if (score < 0) {
      face = start === 0 && end === source.length ? source : source.slice(start, end);
      const letters = unaccentedLower(nameLettersAsRead(face));
      // A text has at most one trigram more than it has characters, so this face is too short.
      if (letters.length + 1 < minTrigrams) return;
      typedSet ??= trigramSet(typedLetters);
      score = similarity(typedSet, letters);
    }
    if (score < SUGGESTION_SIMILARITY || (best && score < best.score)) return;
    face ??= start === 0 && end === source.length ? source : source.slice(start, end);
    const folded = foldName(face);
    const sooner =
      !best ||
      score > best.score ||
      (score === best.score &&
        (folded < best.folded || (folded === best.folded && face < best.face)));
    if (sooner) best = { face, score, folded };
  };

  try {
    for (const name of names) {
      const sep = name.indexOf(" // ");
      if (sep === -1) {
        consider(name, 0, name.length);
      } else {
        let pos = 0;
        let next = sep;
        while (next !== -1) {
          consider(name, pos, next);
          pos = next + 4;
          next = name.indexOf(" // ", pos);
        }
        consider(name, pos, name.length);
        consider(name, 0, name.length);
      }
    }
  } finally {
    ascii?.release();
  }
  return best?.face;
}

function aNumber(term: Term) {
  return readValue(readNumberValue(term.value), "number");
}

type CompactImageFace =
  | [face: number, side: 0 | 1, ts: number, name?: string]
  | { face: number; name: string; urls: { thumb: unknown; grid: unknown; display: unknown } };

export type CompactImages = null | number | string | CompactImageFace[];

function isCardImageUrl(url: unknown): url is string {
  return typeof url === "string" && isCardImage(url);
}

function templateUrls(side: "front" | "back", scryfallId: string, ts: number) {
  const tail = `/${side}/${scryfallId[0]}/${scryfallId[1]}/${scryfallId}.webp?${ts}`;
  return {
    thumb: `${CARD_IMAGE_BASE}thumb${tail}`,
    grid: `${CARD_IMAGE_BASE}grid${tail}`,
    display: `${CARD_IMAGE_BASE}display${tail}`,
  };
}

// @internal
export function hydrateImages(
  picture: CompactImages,
  printingName: string,
  scryfallId: string,
  legacyOnly = false,
): CardImage[] {
  if (picture === null) return [];
  if (!legacyOnly && typeof picture === "number") {
    if (!Number.isSafeInteger(picture)) {
      throw new Error("the search daemon sent malformed printing images");
    }
    if (picture >= 0) {
      return [
        {
          face: 0,
          name: printingName,
          urls: templateUrls("front", scryfallId, picture),
        },
      ];
    }
    const ts = -picture - 1;
    const sep = printingName.indexOf(" // ");
    const suffix = `/${scryfallId[0]}/${scryfallId[1]}/${scryfallId}.webp?${ts}`;
    const front = `/front${suffix}`;
    const back = `/back${suffix}`;
    return [
      {
        face: 0,
        name: sep === -1 ? printingName : printingName.slice(0, sep),
        urls: {
          thumb: `${CARD_IMAGE_BASE}thumb${front}`,
          grid: `${CARD_IMAGE_BASE}grid${front}`,
          display: `${CARD_IMAGE_BASE}display${front}`,
        },
      },
      {
        face: 1,
        name: sep === -1 ? printingName : printingName.slice(sep + 4),
        urls: {
          thumb: `${CARD_IMAGE_BASE}thumb${back}`,
          grid: `${CARD_IMAGE_BASE}grid${back}`,
          display: `${CARD_IMAGE_BASE}display${back}`,
        },
      },
    ];
  }
  if (typeof picture === "string") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(picture);
    } catch (error) {
      throw new Error("the search daemon sent malformed printing images", { cause: error });
    }
    if (!Array.isArray(parsed)) {
      throw new Error("the search daemon sent malformed printing images");
    }
    return shownImages(parsed as CardImage[]);
  }
  if (legacyOnly || !Array.isArray(picture)) {
    throw new Error("the search daemon sent malformed printing images");
  }
  const out: CardImage[] = [];
  for (let i = 0; i < picture.length; i++) {
    const entry = picture[i]!;
    if (Array.isArray(entry)) {
      const [face, side, ts, faceName] = entry;
      if (
        typeof face !== "number" ||
        !Number.isSafeInteger(face) ||
        (side !== 0 && side !== 1) ||
        typeof ts !== "number" ||
        !Number.isSafeInteger(ts) ||
        ts < 0 ||
        (faceName !== undefined && typeof faceName !== "string")
      ) {
        throw new Error("the search daemon sent malformed printing images");
      }
      out.push({
        face,
        name: faceName ?? printingName,
        urls: templateUrls(side === 0 ? "front" : "back", scryfallId, ts),
      });
    } else if (
      entry &&
      typeof entry === "object" &&
      typeof entry.face === "number" &&
      typeof entry.name === "string" &&
      entry.urls &&
      typeof entry.urls === "object" &&
      isCardImageUrl(entry.urls.thumb) &&
      isCardImageUrl(entry.urls.grid) &&
      isCardImageUrl(entry.urls.display)
    ) {
      out.push({
        face: entry.face,
        name: entry.name,
        urls: {
          thumb: entry.urls.thumb,
          grid: entry.urls.grid,
          display: entry.urls.display,
        },
      });
    }
  }
  return out;
}

type Row = (string | number | null)[];

function cardOf(
  row: Row,
  picture: CompactImages,
  slug: string[],
  name: string[],
  distance: Float64Array,
  legacyOnly: boolean,
): SearchCard {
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
  const cardName = row[2] as string;
  const scryfallId = row[3] as string;
  return {
    cardKey,
    oracleId: row[1] ? cardKey : null,
    name: cardName,
    printing: {
      scryfallId,
      setCode: row[4] as string,
      collectorNumber: row[5] as string,
      releasedAt: row[6] as string,
      images: hydrateImages(picture, cardName, scryfallId, legacyOnly),
    },
    inStock: row[7] === 1,
    shops,
  };
}
