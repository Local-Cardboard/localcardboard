export type Path = (string | number)[];

/** Every place in a JSON value that holds text, an object's own keys aside. */
export function textsIn(value: unknown): Path[] {
  if (typeof value === "string") return [[]];
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, held]) =>
    textsIn(held).map((path) => [Array.isArray(value) ? Number(key) : key, ...path]),
  );
}

/** The value with its text at `path` changed. The rest is shared with the value given. */
export function withText<T>(value: T, path: Path, change: (text: string) => string): T {
  if (path.length === 0) return change(value as string) as T;
  const [key, ...rest] = path;
  const copy = (Array.isArray(value) ? [...value] : { ...value }) as Record<string, unknown>;
  copy[key!] = withText(copy[key!], rest, change);
  return copy as T;
}
