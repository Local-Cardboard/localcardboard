import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    // Only db:migrate connects; db:generate works without it.
    url: process.env.DATABASE_URL ?? "",
  },
});
