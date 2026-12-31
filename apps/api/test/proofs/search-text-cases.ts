import { readdirSync, readFileSync } from "node:fs";

// What the search-text proofs share. LCB_PROOFS=full runs each over its larger bounds.
export const full = process.env.LCB_PROOFS === "full";
export const LONG = { timeout: 1_800_000 };

// Calls `visit` with every text of 1 to `most` of the parts.
export function eachText(
  parts: string | readonly string[],
  most: number,
  visit: (text: string) => void,
): void {
  const extend = (text: string, left: number) => {
    for (const part of parts) {
      visit(text + part);
      if (left > 1) extend(text + part, left - 1);
    }
  };
  extend("", most);
}

export function textsOf(parts: string | readonly string[], most: number): string[] {
  const texts: string[] = [];
  eachText(parts, most, (text) => texts.push(text));
  return texts;
}

const codes = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => String.fromCharCode(from + i));

// Every UTF-16 code unit. A normal run takes Latin letters, the common marks and symbols, and
// every space there is.
export const CHARACTERS = full
  ? codes(0, 0xffff)
  : [...codes(0, 0x17f), "\u1680", ...codes(0x2000, 0x214f), "\u3000", "\ufeff"];

// Counts the cases checked and keeps the first that break the law.
export class Checked {
  count = 0;
  readonly broken: string[] = [];
  that(holds: boolean, what: string): void {
    this.count++;
    if (!holds && this.broken.length < 20) this.broken.push(what);
  }
}

export interface Printing {
  id: string;
  name: string;
  set: string;
  collector_number: string;
  finishes: ("nonfoil" | "foil" | "etched")[];
  games: string[];
}

// Each printing in a folder of test files, once.
export function printingsIn(folder: string): { line: string; printing: Printing }[] {
  const lines = readdirSync(folder)
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) => readFileSync(`${folder}/${file}`, "utf8").split("\n").filter(Boolean));
  const found = lines
    .map((line) => ({ line, printing: JSON.parse(line) as Partial<Printing> }))
    .filter(({ printing: { name, set, collector_number } }) => name && set && collector_number);
  return [...new Map(found.map((each) => [each.printing.id, each])).values()] as {
    line: string;
    printing: Printing;
  }[];
}
