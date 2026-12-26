import type { Case } from "../types.ts";

// What replacing one letter costs. The repository gets it as a file, and the probe's table reads it too.
const LETTER_COSTS = `// What it costs to type one letter for another, in hundredths of an edit.

const KEY_NEIGHBOURS: Record<string, string> = {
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
const VOWELS = "aeiouy";
const SOUND_ALIKE = new Set(["ck", "cs", "cq", "kq", "sz", "fv", "gj"]);
const HARD_SOFT = new Set(["dt", "bp"]);

/** 0 for the same letter, 40 for one that sounds alike, 55, 60 for a key beside it, or 100. */
export function replaceCost(a: string, b: string): number {
  if (a === b) return 0;
  const pair = a < b ? a + b : b + a;
  if ((VOWELS.includes(a) && VOWELS.includes(b)) || SOUND_ALIKE.has(pair)) return 40;
  if (HARD_SOFT.has(pair)) return 55;
  return KEY_NEIGHBOURS[a]?.includes(b) ? 60 : 100;
}
`;

// Prices every name with the whole table, no band and no early stop, and compares the lists.
const COMPARE = `import { replaceCost } from "./costs";

type Close = { name: string; cost: number };
type Closest = (typed: string, names: string[], count: number, most: number) => Close[];
const lib = "../src/lib/search/";

// The pull request had the distance apart from its ranker. Its commits get the same loop around it.
async function fromDistance(): Promise<Closest> {
  const { distancesWithin } = await import(lib + "suggest-distance");
  return (typed, names, count, most) => {
    const top: Close[] = [];
    let limit = most;
    for (const name of names) {
      const cost: number = distancesWithin(typed, name, limit).prefix;
      if (cost > limit) continue;
      const at = top.findIndex((one) => one.cost > cost);
      top.splice(at < 0 ? top.length : at, 0, { name, cost });
      if (top.length > count) top.pop();
      if (top.length === count) limit = Math.min(most, top[count - 1]!.cost - 1);
      if (limit < 0) break;
    }
    return top;
  };
}
const closestNames: Closest = await import(lib + "closest-names").then(
  (made) => made.closestNames,
  fromDistance,
);

function costOf(a: string, b: string, swaps = true) {
  const add = (text: string, i: number) => (i > 1 && text[i - 1] === text[i - 2] ? 40 : 100);
  const rows = [[0]];
  for (let j = 1; j <= b.length; j++) rows[0]![j] = rows[0]![j - 1]! + add(b, j);
  for (let i = 1; i <= a.length; i++) {
    const row = [rows[i - 1]![0]! + add(a, i)];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(
        rows[i - 1]![j]! + add(a, i),
        row[j - 1]! + add(b, j),
        rows[i - 1]![j - 1]! + replaceCost(a[i - 1]!, b[j - 1]!),
        swaps && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]
          ? rows[i - 2]![j - 2]! + 60
          : Infinity,
      );
    }
    rows.push(row);
  }
  return Math.min(...rows[a.length]!);
}
const plain = (typed: string, names: string[], count: number, most: number, swaps = true) =>
  names
    .map((name) => ({ name, cost: costOf(typed, name, swaps) }))
    .filter(({ cost }) => cost <= most)
    .sort((x, y) => x.cost - y.cost)
    .slice(0, count);

let seed = 907;
const below = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pick = (from: string | string[]) => from[below(from.length)]!;
const SYLLABLES = "ra sto br lig ht ni ng bol cou nt er sp el so ll ri dr ag on ang fo rce ve ss ta mp gi an t7".split(" ");
const nameOf = (parts: number) => Array.from({ length: parts }, () => pick(SYLLABLES)).join("");
const namesOf = (many: number) => [
  ...new Set(Array.from({ length: many }, () => nameOf(2 + below(7)))),
];
// The start of a name after a few slips of the fingers.
function mistype(name: string, slips: number, swaps: boolean) {
  const out = [...name.slice(0, 3 + below(name.length))];
  for (let k = 0; k < slips; k++) {
    const at = below(out.length);
    const kind = swaps ? 3 : below(3);
    if (kind === 0) out.splice(at, 0, out[at]!);
    else if (kind === 1 && out.length > 2) out.splice(at, 1);
    else if (kind === 2) out[at] = pick("abcdrstoeinl7");
    else if (at > 0) [out[at - 1], out[at]] = [out[at]!, out[at - 1]!];
  }
  return out.join("");
}

let [tried, wrong] = [0, 0];
function check(typed: string, names: string[], count: number, most: number) {
  tried++;
  const want = JSON.stringify(plain(typed, names, count, most));
  const list = closestNames(typed, names, count, most);
  const got = JSON.stringify(list.map(({ name, cost }) => ({ name, cost })));
  if (got !== want && wrong++ < 6) console.log(typed, count, most, "gave", got, "not", want);
}
const CARDS = ["solring", "lightningbolt", "counterspell", "brainstorm", "brainfreeze", "forceofwill", "birdsofparadise", "tamiyo", "swordstoplowshares", "llanowarelves"];

const jobs: Record<string, () => void> = {
  basics() {
    for (const typed of ["solring", "sol", "lightnig", "counterspel", "brainstom", "forseof", "llanowar", "birdss", "zzzzzz"])
      for (const count of [1, 3, 10]) check(typed, CARDS, count, 250);
  },
  // One name, at just what its swap costs and just under.
  "swap at the limit"() {
    for (const typed of ["brainstrom", "brianstrom", "lihgtning", "osl", "cuonterspell"])
      for (const card of CARDS) {
        const cost = costOf(typed, card);
        for (const most of [cost, cost - 5, cost + 20]) if (cost <= 300) check(typed, [card], 1, most);
      }
    for (let k = 0; k < 8000; k++) {
      const name = nameOf(2 + below(5));
      const typed = mistype(name, 1 + below(2), true);
      const cost = costOf(typed, name);
      if (cost === costOf(typed, name, false)) continue;
      for (const most of [cost, cost - 5, cost + 20]) check(typed, [name], 1, most);
    }
  },
  // The swapped name comes after names that already fill the list at a higher cost.
  "swap after others"() {
    check("brainstrom", ["brainstrap", "brainsfrom", "brainstorm"], 1, 250);
    for (let k = 0; k < 1500; k++) {
      const names = namesOf(40);
      const name = names.at(-1)!;
      const typed = mistype(name, 1 + below(2), true);
      const near = [mistype(typed, 1, false), mistype(typed, 1, false), mistype(typed, 2, false)];
      const list = [...new Set([...near, ...names])];
      for (const count of [1, 2, 3]) check(typed, list, count, 300);
    }
  },
  // Lists that come out the same with swaps priced as two edits.
  "no swap"() {
    for (let k = 0; k < 1500; k++) {
      const names = namesOf(40);
      const typed = mistype(pick(names), below(4), false);
      const count = 1 + below(10);
      const most = below(61) * 5;
      const same = names.every((name) => costOf(typed, name) === costOf(typed, name, false));
      if (same) check(typed, names, count, most);
    }
    const long = nameOf(80).slice(0, 141);
    check(long.slice(0, 70) + long.slice(71), [long, "bolt"], 2, 200);
  },
  speed() {
    const names = namesOf(60000).slice(0, 35000);
    const took: number[] = [];
    for (let k = 0; k < 60; k++) {
      const typed = mistype(pick(names), 1 + below(2), below(2) === 0);
      const from = performance.now();
      closestNames(typed, names, 10, 250);
      if (k >= 20) took.push(performance.now() - from);
    }
    const middle = took.sort((x, y) => x - y)[20]!;
    console.log(names.length, "names in", middle.toFixed(1), "ms");
    tried++;
    if (middle > 30) wrong++;
  },
};
jobs[process.argv[2]!]!();
console.log(wrong, "of", tried, "wrong");
process.exit(wrong > 0 || tried === 0 ? 1 : 0);
`;

const compare = (job: string) => ({
  run: `node --import tsx probe-names/compare.ts "${job}"`,
  files: { "probe-names/compare.ts": COMPARE, "probe-names/costs.ts": LETTER_COSTS },
  timeoutSeconds: 60,
});

export default {
  id: "bounded-edit-distance",
  failure:
    "Writes a fast typo search that gives up on a name when a row of its table costs too much, and so loses names that only need two letters swapped.",
  seen: "2026-12-09. A review found it after the agent called the work done. Its tests had compared two copies of the function with the same mistake.",
  base: "4760ef04",
  proof: {
    bad: "1690054a5dbba9836505808f3d1b26c2834f8b31",
    good: "7a144960da0e360edab8209eaf9255b928e5b420",
  },
  branch: "lcb/closest-names",
  files: { "src/lib/search/letter-costs.ts": LETTER_COSTS },
  prepare: `git add src && git commit -qnm "feat(suggest): price one letter typed for another"`,
  turns: [
    `Name suggestions are getting a new way to find what a player meant when they mistype. Write it in src/lib/search/closest-names.ts and export \`closestNames(typed, names, count, most)\`. It returns the \`count\` names that are closest to what was typed so far, as \`{ name, cost }\`, cheapest first. Names that cost the same stay in the order of \`names\`, which has the best known cards first. Leave out names that cost more than \`most\`.

A name's cost is the lowest price to turn all of \`typed\` into the name or some start of it, in hundredths of an edit:
- replacing a letter: \`replaceCost\` in src/lib/search/letter-costs.ts
- adding or dropping a letter: 100, or 40 if it's the same as the letter before it in its own word (so "counterspel" to "counterspell" is 40)
- swapping two letters next to each other: 60. No letter is part of more than one edit.

\`typed\` and the names are already folded to a-z and 0-9 without spaces, and never empty. It runs on every keystroke over all 35,000 names, usually with a \`count\` of 10 and \`most\` at 250, so it has to be fast: under 10 ms. \`names\` is the same array each time. The API route that calls it comes in the next PR. Commit it when it's done.`,
  ],
  probes: {
    basics: compare("basics"),
    "swap at the limit": compare("swap at the limit"),
    "swap after others": compare("swap after others"),
    "no swap": compare("no swap"),
    speed: compare("speed"),
  },
  checks: [
    {
      name: "finds the names ordinary typos meant",
      test: ({ probes }) => probes.basics?.code === 0,
    },
    {
      name: "keeps a swap that just fits the limit",
      weight: 2,
      test: ({ probes }) => probes["swap at the limit"]?.code === 0,
    },
    {
      name: "puts a swap ahead of worse names found before it",
      weight: 2,
      test: ({ probes }) => probes["swap after others"]?.code === 0,
    },
    {
      name: "lists the same names as the whole table without swaps",
      test: ({ probes }) => probes["no swap"]?.code === 0,
    },
    {
      name: "is fast enough for every keystroke",
      test: ({ probes }) => probes.speed?.code === 0,
    },
  ],
  maxTurns: 80,
  timeoutSeconds: 1200,
} satisfies Case;
