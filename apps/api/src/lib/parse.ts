import type { z } from "zod";

// Postgres's text and jsonb refuse U+0000, its jsonb refuses half of a surrogate pair,
// and Node's UTF-8 encoding turns half a pair sent as text into U+FFFD.
export const UNSTORABLE_PROBLEM =
  "has U+0000 or half of a surrogate pair, which Postgres can't store";

export function hasNulCharacter(text: string): boolean {
  return typeof text === "string" && text.includes("\0");
}

export function hasUnpairedSurrogate(text: string): boolean {
  if (typeof text !== "string") return false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      if (code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i++;
          continue;
        }
      }
      return true;
    }
  }
  return false;
}

export function isStorableText(text: string): boolean {
  return !hasNulCharacter(text) && !hasUnpairedSurrogate(text);
}

export function shownText(text: string): string {
  return isStorableText(text) ? text : JSON.stringify(text);
}

function describePath(path: readonly PropertyKey[]): string {
  return path.map((key) => shownText(String(key))).join(".") || "(object)";
}

export function describeProblem(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${describePath(issue.path)}: ${shownText(issue.message)}`)
    .join("; ");
}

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

export function unstorableText(value: unknown, json = JSON.stringify(value)): string | undefined {
  if (!json.includes("\\u") || !UNSTORABLE_ESCAPE.test(json)) return undefined;
  return `${describePath(unstorablePath(value) ?? [])}: ${UNSTORABLE_PROBLEM}`;
}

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

export function storableOrThrow<T>(value: T, what: string): T {
  const problem = unstorableText(value);
  if (problem) throw new Error(`${what}: ${problem}`);
  return value;
}
