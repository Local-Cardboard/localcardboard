// The search daemon has the name suggester's steps in Rust too, and both must give the same
// answer to the last bit. This file and searchd/tests/suggest_twins.rs each run their own
// language's code on the same texts and mix what it gives into one number for each step.
// Both compare the numbers with suggest-twins.json, so a change to one language alone fails.
// After changing both on purpose, copy the numbers a failure prints into the file.
import { expect, it } from "vitest";
import {
  distances,
  distancesWithin,
  fullDistance,
  likeness,
  steadyLn,
  trigramSet,
} from "@/lib/search/suggest-distance";
import {
  britishNormalize,
  consonantSkeleton,
  deletes1,
  KEY_KIND,
  keyRange,
  magicPhonetic,
  suggestKey,
} from "@/lib/search/suggest-keys";
import { deletes2, isStopword, KEY_BITS, planOf, WHOLE_KEY_BITS } from "@/lib/search/suggest-plan";
import twins from "./suggest-twins.json";

const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";

class Mixed {
  private mixed = 0x811c9dc5;

  add(...values: (number | boolean)[]): void {
    for (const value of values) {
      this.mixed = Math.imul(this.mixed ^ Number(value), 0x9e3779b1);
      this.mixed ^= this.mixed >>> 15;
    }
  }

  text(text: string): void {
    this.add(text.length);
    for (let i = 0; i < text.length; i++) this.add(text.charCodeAt(i));
  }

  key(key: string | bigint): void {
    this.add(Number(BigInt(key) >> 32n), Number(BigInt(key) & 0xffffffffn));
  }

  bits(value: number): void {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value);
    this.add(view.getUint32(0), view.getUint32(4));
  }

  get value(): number {
    return this.mixed >>> 0;
  }
}

// Numbers that look random, the same in both languages.
class Picks {
  private state = 7;

  below(most: number): number {
    this.state = (Math.imul(this.state, 1_664_525) + 1_013_904_223) >>> 0;
    return (this.state >>> 16) % most;
  }

  text(letters: string, length: number): string {
    return Array.from({ length }, () => letters[this.below(letters.length)]).join("");
  }

  joined(parts: string[], count: number, between = ""): string {
    return Array.from({ length: count }, () => parts[this.below(parts.length)]).join(between);
  }
}

function words(letters: string, most: number): string[] {
  const all: string[] = [];
  let last = [""];
  for (let length = 1; length <= most; length++) {
    last = last.flatMap((word) => [...letters].map((letter) => word + letter));
    all.push(...last);
  }
  return all;
}

const PARTS =
  "armour artefact centre colour defence favour flavour grey harbour honour jewelled manoeuvre " +
  "plough rumour saviour sceptre spectre theatre valour vigour the of and into a to in x qu kn gh " +
  "wr ae ph ck sc dg ce ou re ll ey ef light nin bolt sol ring dragon jace 2 10 s e b mm";

const steps: Record<string, (mixed: Mixed, picks: Picks) => void> = {
  "swap costs": (mixed) => {
    for (const a of LETTERS) for (const b of LETTERS) mixed.add(distances(a, b).full);
  },
  "distances of short words": (mixed) => {
    const typed = words("aesdt", 3);
    for (const a of typed) {
      for (const b of typed) {
        for (const most of [0, 60, 100, 155, 220, 300, 65_535]) {
          const { full, prefix, prefixEnd } = distancesWithin(a, b, most);
          mixed.add(full, prefix, prefixEnd, fullDistance(a, b, most));
        }
      }
    }
  },
  "distances of long texts": (mixed, picks) => {
    const compare = (a: string, b: string, most: number) => {
      const { full, prefix, prefixEnd } = distancesWithin(a, b, most);
      mixed.add(full, prefix, prefixEnd, fullDistance(a, b, most));
    };
    for (let i = 0; i < 3_000; i++) {
      const a = picks.text("abcdeost1", picks.below(i % 50 === 0 ? 200 : 40));
      const at = picks.below(a.length + 1);
      const b = a.slice(0, at) + picks.text("abcdeost1", picks.below(5)) + a.slice(at + 2);
      compare(a, b, picks.below(1_500));
      compare(b, a.slice(0, 60), 65_535);
    }
    // The dearest texts the daemon's 16-bit band takes, and the first past it.
    for (const [m, n] of [
      [189, 63],
      [190, 63],
      [189, 64],
      [1, 63],
      [189, 1],
    ] as const) {
      for (const most of [0, 18_900, 65_535])
        compare("bd".repeat(95).slice(0, m), "x".repeat(n), most);
    }
  },
  "logs of popularity ranks": (mixed) => {
    for (let prior = 0; prior <= 100_000; prior++) mixed.bits(steadyLn(prior + 50));
    for (let bit = 17; bit < 31; bit++) mixed.bits(steadyLn(2 ** bit + 12_345));
  },
  "sounds and skeletons": (mixed) => {
    for (const word of ["", ...words(LETTERS, 2), ...words("aceghklopqswxyz", 4)]) {
      mixed.text(magicPhonetic(word));
      mixed.text(consonantSkeleton(word));
    }
  },
  "dropped letters": (mixed, picks) => {
    for (let i = 0; i < 400; i++) {
      const word = picks.text("abc", picks.below(i % 40 === 0 ? 70 : 12));
      for (const text of deletes1(word)) mixed.text(text);
      for (const text of deletes2(word)) mixed.text(text);
    }
  },
  "hashed keys": (mixed, picks) => {
    for (const kind of Object.values(KEY_KIND)) {
      for (let i = 0; i < 300; i++) {
        const text = picks.text(LETTERS, picks.below(70));
        mixed.key(suggestKey(kind, text));
        mixed.key(keyRange(kind, text, KEY_BITS[kind] ?? WHOLE_KEY_BITS)[0]);
      }
    }
  },
  "British spellings": (mixed, picks) => {
    for (let i = 0; i < 4_000; i++) {
      const american = britishNormalize(picks.joined(PARTS.split(" "), 1 + picks.below(8)));
      mixed.add(american !== null);
      mixed.text(american ?? "");
    }
  },
  "trigram likeness": (mixed, picks) => {
    for (let i = 0; i < 2_000; i++) {
      const [a, b] = [1, 1].map((least) =>
        picks.joined(PARTS.split(" "), least + picks.below(4), " "),
      );
      mixed.bits(likeness(trigramSet(a!), b!));
    }
  },
  "lookup plans": (mixed, picks) => {
    for (let i = 0; i < 300; i++) {
      const spaced = Array.from({ length: 1 + picks.below(i % 20 === 0 ? 11 : 4) }, () =>
        picks.joined(PARTS.split(" "), 1 + picks.below(3)),
      ).join(" ");
      const plan = planOf({
        typedFolded: spaced.replaceAll(" ", ""),
        typedSpaced: spaced,
        readWords: spaced.split(" ").slice(0, 1 + picks.below(9)),
        markedWords: [],
        joinedByOr: picks.below(9) === 0,
      });
      for (const word of [...plan.words, ...plan.readWords]) mixed.text(word);
      mixed.add(plan.rawWordCount, plan.acronymKey !== null, plan.fuzzy !== null);
      for (const key of plan.trigramKeys) mixed.key(key);
      if (plan.fuzzy === null) continue;
      for (const probe of plan.fuzzy.probes) {
        mixed.text(probe.text);
        mixed.key(probe.low);
        mixed.add(probe.word, probe.spelling, probe.how, probe.most, probe.strength, probe.strong);
        mixed.add(probe.unlessWord, probe.strongBelow, probe.stopword, probe.second);
      }
      for (const probe of plan.fuzzy.nameProbes) {
        mixed.text(probe.text);
        mixed.key(probe.low);
        mixed.add(probe.how, probe.mostWords, probe.mostNames, probe.weight);
      }
      for (const word of plan.fuzzy.words) mixed.add(isStopword(word) && plan.fuzzy.anyNonStop);
      mixed.text(plan.fuzzy.lastWordPrefix ?? "");
    }
  },
};

it("gives what the daemon gives at each step", () => {
  const mixed = Object.entries(steps).map(([name, run]) => {
    const step = new Mixed();
    run(step, new Picks());
    return [name, step.value];
  });
  expect(Object.fromEntries(mixed)).toEqual(twins);
});
