import type { z } from "zod";

// "collector_number: Invalid input: expected string, received undefined"
export function describeProblem(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(object)"}: ${issue.message}`)
    .join("; ");
}

// Parses or throws an error naming what broke, e.g.
// "Scryfall bulk listing: jsonl_download_uri: Invalid input: expected string, received undefined".
export function parseOrThrow<T>(shape: z.ZodType<T>, value: unknown, what: string): T {
  const result = shape.safeParse(value);
  if (!result.success) throw new Error(`${what}: ${describeProblem(result.error)}`);
  return result.data;
}
