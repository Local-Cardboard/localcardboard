export type Read<T> = { ok: true; value: T } | { ok: false; problem: string };

export function problemOf(read: Read<unknown>): string | undefined {
  return read.ok ? undefined : read.problem;
}

export function readValue<T>(read: Read<T>, condition: string): T {
  if (!read.ok) throw new Error(`search has no ${condition} condition: ${read.problem}`);
  return read.value;
}
