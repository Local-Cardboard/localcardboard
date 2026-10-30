// A search word's value as read: what it means, or what's wrong with it. The words
// module turns away a value with a problem; the search conditions read the rest.
export type Read<T> = { ok: true; value: T } | { ok: false; problem: string };

// What's wrong with a value, if anything.
export function problemOf(read: Read<unknown>): string | undefined {
  return read.ok ? undefined : read.problem;
}

// A value the words module has already let through; `condition` names the search
// condition that asked, for the error if it wasn't.
export function readValue<T>(read: Read<T>, condition: string): T {
  if (!read.ok) throw new Error(`search has no ${condition} condition: ${read.problem}`);
  return read.value;
}
