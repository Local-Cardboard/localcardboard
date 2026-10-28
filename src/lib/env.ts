import { z } from "zod";

const databaseUrl = z
  .string({ error: "DATABASE_URL is missing" })
  .min(1, "DATABASE_URL is missing")
  .refine((value) => /^postgres(ql)?:\/\//.test(value), {
    error: "DATABASE_URL must start with postgres:// or postgresql://",
  });

// Read on first use, not at import, so the web app runs without a database.
export function getDatabaseUrl(env: Record<string, string | undefined> = process.env): string {
  const result = databaseUrl.safeParse(env.DATABASE_URL);
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => issue.message).join("; "));
  }
  return result.data;
}
