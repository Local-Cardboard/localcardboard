import type { z } from "zod";

// Postgres's text and jsonb refuse U+0000, its jsonb refuses half of a surrogate pair,
// and Node's UTF-8 encoding turns half a pair sent as text into U+FFFD.
export const UNSTORABLE_PROBLEM =
  "has U+0000 or half of a surrogate pair, which Postgres can't store";

export function hasNulCharacter(text: string): boolean {
  return text.includes("\0");
}

export function hasUnpairedSurrogate(text: string): boolean {
  return /\p{Surrogate}/u.test(text);
}

export function isStorableText(text: string): boolean {
  return !hasNulCharacter(text) && !hasUnpairedSurrogate(text);
}

// Text as a diagnostic shows it: as it is, or written as JSON when it holds a character
// Postgres can't store, so the run log can store the diagnostic.
export function shownText(text: string): string {
  return isStorableText(text) ? text : JSON.stringify(text);
}

// "card_faces.0.artist", or "(object)" for the value itself.
function describePath(path: readonly PropertyKey[]): string {
  return path.map((key) => shownText(String(key))).join(".") || "(object)";
}

// "collector_number: Invalid input: expected string, received undefined"
export function describeProblem(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${describePath(issue.path)}: ${shownText(issue.message)}`)
    .join("; ");
}

// Parses or throws an error naming what broke, e.g.
// "Scryfall bulk listing: jsonl_download_uri: Invalid input: expected string, received undefined".
export function parseOrThrow<T>(shape: z.ZodType<T>, value: unknown, what: string): T {
  const result = shape.safeParse(value);
  if (!result.success) throw new Error(`${what}: ${describeProblem(result.error)}`);
  return result.data;
}

// JSON.stringify writes U+0000 as the escape \u0000 and half of a surrogate pair as one of
// \ud800 to \udfff, in lower case. Each backslash it writes starts an escape, so a run of
// backslashes is escaped backslashes in pairs and maybe one escape's start: one of these
// escapes is a \u after an even run.
const UNSTORABLE_ESCAPE = /(?<!\\)(?:\\\\)*\\u(?:0000|d[89a-f])/;

// Where `value`, a parsed JSON value, holds a key or a string Postgres can't store, as
// "card_faces.0.artist: has U+0000 …", or undefined when it can store all of it. `json`
// is `value` as JSON.stringify writes it: one pass over it checks the whole value, and
// only a value that fails is gone through again to say where.
export function unstorableText(value: unknown, json = JSON.stringify(value)): string | undefined {
  // Scryfall's JSON almost never holds a \u escape (none of the 110,851 printings in the
  // Nov 1, 2026 card file did), and looking for one takes a fifth of the pattern's time.
  if (!json.includes("\\u") || !UNSTORABLE_ESCAPE.test(json)) return undefined;
  return `${describePath(unstorablePath(value) ?? [])}: ${UNSTORABLE_PROBLEM}`;
}

// The path to the first key or string in `value` that Postgres can't store.
function unstorablePath(value: unknown): string[] | undefined {
  if (typeof value === "string") return isStorableText(value) ? undefined : [];
  if (typeof value !== "object" || value === null) return undefined;
  for (const [key, inner] of Object.entries(value)) {
    if (!isStorableText(key)) return [key];
    const path = unstorablePath(inner);
    if (path) return [key, ...path];
  }
  return undefined;
}

// Throws an error naming `what` and where, when `value` holds text Postgres can't store,
// for a list with no room for odd records (decision 39); returns it otherwise.
export function storableOrThrow<T>(value: T, what: string): T {
  const problem = unstorableText(value);
  if (problem) throw new Error(`${what}: ${problem}`);
  return value;
}
