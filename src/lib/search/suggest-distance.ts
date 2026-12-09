// Edit distances, trigram likeness and a logarithm for the name suggester. The search
// daemon has the same code in Rust (searchd/src/suggest/distance.rs), and both must give
// the same numbers to the last bit, so each step here is done in the same order there.
// Costs are in hundredths of an edit.

const INF = 20_000;
const NOT_WITHIN = 9999;
const LETTERS = 37;

const QWERTY_NEIGHBOURS: Record<string, string> = {
  q: "wa",
  w: "qeas",
  e: "wrsd",
  r: "etdf",
  t: "ryfg",
  y: "tugh",
  u: "yihj",
  i: "uojk",
  o: "ipkl",
  p: "ol",
  a: "qwsz",
  s: "weadzx",
  d: "ersfxc",
  f: "rtdgcv",
  g: "tyfhvb",
  h: "yugjbn",
  j: "uihknm",
  k: "iojlm",
  l: "opk",
  z: "asx",
  x: "sdzc",
  c: "dfxv",
  v: "fgcb",
  b: "ghvn",
  n: "hjbm",
  m: "jkn",
};

const SOUND_ALIKE = new Set(["ck", "cs", "cq", "kq", "sz", "fv", "gj"]);
const HARD_SOFT = new Set(["dt", "bp"]);

// Index 0 to 25 for a to z, 26 to 35 for the digits, 36 for anything else.
const LETTER_INDEX = new Uint8Array(256).fill(36);
for (let i = 0; i < 26; i++) LETTER_INDEX[97 + i] = i;
for (let d = 0; d < 10; d++) LETTER_INDEX[48 + d] = 26 + d;

const SWAP_COST = buildSwapCosts();

function buildSwapCosts(): Uint8Array {
  const costs = new Uint8Array(LETTERS * LETTERS).fill(100);
  for (let i = 0; i < 36; i++) costs[i * LETTERS + i] = 0;
  const isVowelOrY = (letter: string) => "aeiouy".includes(letter);
  for (let a = 0; a < 26; a++) {
    for (let b = 0; b < 26; b++) {
      if (a === b) continue;
      const x = String.fromCharCode(97 + Math.min(a, b));
      const y = String.fromCharCode(97 + Math.max(a, b));
      let cost = 100;
      if ((isVowelOrY(x) && isVowelOrY(y)) || SOUND_ALIKE.has(x + y)) cost = 40;
      else if (HARD_SOFT.has(x + y)) cost = 55;
      else if (
        QWERTY_NEIGHBOURS[String.fromCharCode(97 + a)]!.includes(String.fromCharCode(97 + b))
      ) {
        cost = 60;
      }
      costs[a * LETTERS + b] = cost;
    }
  }
  return costs;
}

const swapCost = (a: number, bIndex: number) => SWAP_COST[LETTER_INDEX[a]! * LETTERS + bIndex]!;

// Three rows of a banded table, reused by every call. The Rust code makes them afresh on
// the stack each call, so each call fills them with INF first, as it does.
const MOST_BANDED = 64;
const rowA = new Int32Array(MOST_BANDED);
const rowB = new Int32Array(MOST_BANDED);
const rowC = new Int32Array(MOST_BANDED);
const bIndexes = new Int32Array(MOST_BANDED);
const insertCosts = new Int32Array(MOST_BANDED);

function freshRows(): [Int32Array, Int32Array, Int32Array] {
  rowA.fill(INF);
  rowB.fill(INF);
  rowC.fill(INF);
  bIndexes.fill(0);
  insertCosts.fill(100);
  return [rowA, rowB, rowC];
}

const code = (text: string, i: number) => text.charCodeAt(i);

// A table in a band around the diagonal. It stops once neither this row nor a swap
// jumping from the previous row can stay within most.
function fullWithinBand(a: string, b: string, most: number): number {
  const m = a.length;
  const n = b.length;
  const diff = Math.abs(m - n);
  const budget = Math.floor(most / 40);
  if (diff > budget) return NOT_WITHIN;
  const slack = Math.floor((budget - diff) / 2);
  const loMargin = m > n ? diff + slack : slack;
  const hiMargin = n > m ? diff + slack : slack;
  let [p2, p1, cur] = freshRows();
  p1[0] = 0;
  bIndexes[1] = LETTER_INDEX[code(b, 0)]!;
  insertCosts[1] = 100;
  const initHi = Math.min(hiMargin, n);
  if (initHi >= 1) p1[1] = 100;
  for (let j = 2; j <= n; j++) {
    const bj = code(b, j - 1);
    bIndexes[j] = LETTER_INDEX[bj]!;
    const ic = bj === code(b, j - 2) ? 40 : 100;
    insertCosts[j] = ic;
    if (j <= initHi) p1[j] = p1[j - 1]! + ic;
  }
  let prevRowMin = 0;
  {
    const a0 = code(a, 0);
    cur[0] = 100;
    const jHi = Math.min(1 + hiMargin, n);
    let rowMin = 100;
    for (let j = 1; j <= jHi; j++) {
      const v = Math.min(
        p1[j]! + 100,
        cur[j - 1]! + insertCosts[j]!,
        p1[j - 1]! + swapCost(a0, bIndexes[j]!),
      );
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (jHi < n) cur[jHi + 1] = INF;
    if (rowMin > most && prevRowMin + 60 > most) return NOT_WITHIN;
    prevRowMin = rowMin;
    [p2, p1, cur] = [p1, cur, p2];
  }
  for (let i = 2; i <= m; i++) {
    const ai = code(a, i - 1);
    const prevA = code(a, i - 2);
    const deleteCost = ai === prevA ? 40 : 100;
    const jLo = Math.max(i - loMargin, 1);
    const jHi = Math.min(i + hiMargin, n);
    if (jLo === 1) cur[0] = p1[0]! + deleteCost;
    else cur[jLo - 1] = INF;
    if (jHi < n) cur[jHi + 1] = INF;
    let rowMin = jLo === 1 ? cur[0]! : INF;
    let j = jLo;
    if (j === 1) {
      const v = Math.min(p1[1]! + deleteCost, cur[0]! + 100, p1[0]! + swapCost(ai, bIndexes[1]!));
      cur[1] = v;
      if (v < rowMin) rowMin = v;
      j = 2;
    }
    for (; j <= jHi; j++) {
      let best = Math.min(
        p1[j]! + deleteCost,
        cur[j - 1]! + insertCosts[j]!,
        p1[j - 1]! + swapCost(ai, bIndexes[j]!),
      );
      if (ai === code(b, j - 2) && prevA === code(b, j - 1)) best = Math.min(best, p2[j - 2]! + 60);
      cur[j] = best;
      if (best < rowMin) rowMin = best;
    }
    if (rowMin > most && prevRowMin + 60 > most) return NOT_WITHIN;
    prevRowMin = rowMin;
    [p2, p1, cur] = [p1, cur, p2];
  }
  return p1[n]! <= most ? p1[n]! : NOT_WITHIN;
}

export interface Distances {
  full: number;
  prefix: number;
  prefixEnd: number;
}

function boundedWithinBand(a: string, b: string, most: number): Distances {
  const m = a.length;
  const n = b.length;
  const checkBound = most < INF;
  if (checkBound && m > n && (m - n) * 40 > most) {
    return { full: NOT_WITHIN, prefix: NOT_WITHIN, prefixEnd: 0 };
  }
  const band = checkBound ? Math.floor(most / 40) + 1 : Math.max(m, n);
  const nEff = Math.min(n, m + band);
  let [p2, p1, cur] = freshRows();
  p1[0] = 0;
  bIndexes[1] = LETTER_INDEX[code(b, 0)]!;
  insertCosts[1] = 100;
  p1[1] = 100;
  const initHi = Math.min(nEff, band);
  for (let j = 2; j <= nEff; j++) {
    const bj = code(b, j - 1);
    bIndexes[j] = LETTER_INDEX[bj]!;
    const ic = bj === code(b, j - 2) ? 40 : 100;
    insertCosts[j] = ic;
    if (j <= initHi) p1[j] = p1[j - 1]! + ic;
  }
  let prevRowMin = 100;
  {
    const a0 = code(a, 0);
    cur[0] = 100;
    const jHi = Math.min(1 + band, nEff);
    for (let j = 1; j <= jHi; j++) {
      const v = Math.min(
        p1[j]! + 100,
        cur[j - 1]! + insertCosts[j]!,
        p1[j - 1]! + swapCost(a0, bIndexes[j]!),
      );
      cur[j] = v;
      if (v < prevRowMin) prevRowMin = v;
    }
    if (jHi < nEff) cur[jHi + 1] = INF;
    [p2, p1, cur] = [p1, cur, p2];
  }
  for (let i = 2; i <= m; i++) {
    const ai = code(a, i - 1);
    const prevA = code(a, i - 2);
    const deleteCost = ai === prevA ? 40 : 100;
    const jLo = Math.max(i - band, 1);
    const jHi = Math.min(i + band, nEff);
    if (jLo === 1) cur[0] = p1[0]! + deleteCost;
    else cur[jLo - 1] = INF;
    if (jHi < nEff) cur[jHi + 1] = INF;
    let rowMin = jLo === 1 ? cur[0]! : INF;
    let j = jLo;
    if (j === 1) {
      const v = Math.min(p1[1]! + deleteCost, cur[0]! + 100, p1[0]! + swapCost(ai, bIndexes[1]!));
      cur[1] = v;
      if (v < rowMin) rowMin = v;
      j = 2;
    }
    for (; j <= jHi; j++) {
      let best = Math.min(
        p1[j]! + deleteCost,
        cur[j - 1]! + insertCosts[j]!,
        p1[j - 1]! + swapCost(ai, bIndexes[j]!),
      );
      if (ai === code(b, j - 2) && prevA === code(b, j - 1)) best = Math.min(best, p2[j - 2]! + 60);
      cur[j] = best;
      if (best < rowMin) rowMin = best;
    }
    if (checkBound && rowMin > most && prevRowMin + 60 > most) {
      return { full: NOT_WITHIN, prefix: NOT_WITHIN, prefixEnd: 0 };
    }
    prevRowMin = rowMin;
    [p2, p1, cur] = [p1, cur, p2];
  }
  const full = n <= nEff && p1[n]! <= most && p1[n]! < INF ? p1[n]! : NOT_WITHIN;
  let bestPrefix = p1[nEff]!;
  let bestEnd = nEff;
  for (let j = Math.max(m - band, 1); j <= nEff; j++) {
    const v = p1[j]!;
    if (v < bestPrefix || (v === bestPrefix && j > bestEnd)) {
      bestPrefix = v;
      bestEnd = j;
    }
  }
  const prefix = bestPrefix <= most && bestPrefix < INF ? bestPrefix : NOT_WITHIN;
  return { full, prefix, prefixEnd: bestEnd };
}

// The whole table, for texts too long for the band's fixed rows.
function wholeTable(a: string, b: string): Distances {
  const m = a.length;
  const n = b.length;
  let prev2 = new Int32Array(n + 1);
  let prev1 = new Int32Array(n + 1);
  let cur = new Int32Array(n + 1);
  for (let j = 1; j <= n; j++) {
    const ic = j >= 2 && code(b, j - 1) === code(b, j - 2) ? 40 : 100;
    prev1[j] = prev1[j - 1]! + ic;
  }
  for (let i = 1; i <= m; i++) {
    const ai = code(a, i - 1);
    const deleteCost = i >= 2 && ai === code(a, i - 2) ? 40 : 100;
    cur[0] = prev1[0]! + deleteCost;
    for (let j = 1; j <= n; j++) {
      const bj = code(b, j - 1);
      const ic = j >= 2 && bj === code(b, j - 2) ? 40 : 100;
      let best = Math.min(
        prev1[j]! + deleteCost,
        cur[j - 1]! + ic,
        prev1[j - 1]! + swapCost(ai, LETTER_INDEX[bj]!),
      );
      if (i > 1 && j > 1 && ai === code(b, j - 2) && code(a, i - 2) === bj) {
        best = Math.min(best, prev2[j - 2]! + 60);
      }
      cur[j] = best;
    }
    [prev2, prev1, cur] = [prev1, cur, prev2];
  }
  const full = prev1[n]!;
  let prefix = full;
  let prefixEnd = n;
  for (let j = 1; j <= n; j++) {
    const v = prev1[j]!;
    if (v < prefix || (v === prefix && j > prefixEnd)) {
      prefix = v;
      prefixEnd = j;
    }
  }
  return { full, prefix, prefixEnd };
}

// The band's rows hold 16-bit costs in the daemon. Shorter texts keep them under 65,536.
const fitsBand = (m: number, n: number) => n < MOST_BANDED && m < 190;

/** The cost to turn all of a into all of b, and into the start of b, when each is at most `most`. */
export function distancesWithin(a: string, b: string, most: number): Distances {
  const m = a.length;
  const n = b.length;
  if (m === 0) return { full: n * 100, prefix: 0, prefixEnd: 0 };
  if (n === 0) return { full: m * 100, prefix: m * 100, prefixEnd: 0 };
  return fitsBand(m, n) ? boundedWithinBand(a, b, most) : wholeTable(a, b);
}

const UNBOUNDED = 65_535;

export function distances(a: string, b: string): Distances {
  return distancesWithin(a, b, UNBOUNDED);
}

/** The cost to turn all of a into all of b, or NOT_WITHIN when it's more than `most`. */
export function fullDistance(a: string, b: string, most: number): number {
  const m = a.length;
  const n = b.length;
  if (a === b) return 0;
  if (m === 0 || n === 0) {
    const cost = (m + n) * 100;
    return cost <= most ? cost : NOT_WITHIN;
  }
  if (fitsBand(m, n)) return fullWithinBand(a, b, most);
  const { full } = wholeTable(a, b);
  return full <= most ? full : NOT_WITHIN;
}

export { NOT_WITHIN };

const SPACE = 32;

// pg_trgm's trigrams of a text: each word padded with two spaces before and one after.
function trigrams(text: string): number[] {
  const out: number[] = [];
  let [a, b] = [SPACE, SPACE];
  let inWord = false;
  for (let i = 0; i < text.length; i++) {
    const c = code(text, i);
    if (c === SPACE) {
      if (inWord) {
        out.push(a * 65536 + b * 256 + SPACE);
        inWord = false;
        [a, b] = [SPACE, SPACE];
      }
      continue;
    }
    inWord = true;
    out.push(a * 65536 + b * 256 + c);
    [a, b] = [b, c];
  }
  if (inWord) out.push(a * 65536 + b * 256 + SPACE);
  return out;
}

export function trigramSet(text: string): number[] {
  return [...new Set(trigrams(text))].sort((x, y) => x - y);
}

/** pg_trgm's similarity: the trigrams both share over the trigrams either has. */
export function likeness(typed: number[], text: string): number {
  const other = trigramSet(text);
  if (typed.length === 0 || other.length === 0) return 0;
  let [i, j, shared] = [0, 0, 0];
  while (i < typed.length && j < other.length) {
    if (typed[i] === other[j]) {
      shared++;
      i++;
      j++;
    } else if (typed[i]! < other[j]!) i++;
    else j++;
  }
  return shared / (typed.length + other.length - shared);
}

const LN_2 = 0.6931471805599453;
const LN_TERMS = 41;

/**
 * The natural log by a fixed series of adds, multiplies and divides, which give the same
 * bits in Rust and JavaScript. Math.log may not.
 */
export function steadyLn(x: number): number {
  let twos = 0;
  let m = x;
  while (m >= 2) {
    m /= 2;
    twos++;
  }
  while (m < 1) {
    m *= 2;
    twos--;
  }
  const z = (m - 1) / (m + 1);
  const z2 = z * z;
  let power = z;
  let sum = 0;
  for (let k = 1; k <= LN_TERMS; k += 2) {
    sum += power / k;
    power *= z2;
  }
  return twos * LN_2 + 2 * sum;
}
