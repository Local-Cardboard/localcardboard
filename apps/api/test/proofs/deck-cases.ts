import { readdirSync, readFileSync } from "node:fs";

// LCB_PROOFS=full runs the bounds a proof claims. A normal run checks the same laws on less.
export const full = process.env.LCB_PROOFS === "full";

/** Every list of up to `most` items, in every order. */
export function* lists<T>(items: readonly T[], most: number, from: T[] = []): Generator<T[]> {
  yield from;
  if (from.length === most) return;
  for (const item of items) yield* lists(items, most, [...from, item]);
}

/** Every line of the Scryfall files among the test fixtures. A normal run reads the search ones. */
export function fixtureLines(): string[] {
  return readdirSync("test/fixtures", { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".jsonl") && (full || path.startsWith("search")))
    .flatMap((path) => readFileSync(`test/fixtures/${path}`, "utf8").trim().split("\n"));
}
