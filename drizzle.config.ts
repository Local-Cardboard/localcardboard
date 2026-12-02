import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  // The card names view lives apart from the tables: it reads the shown printings and
  // extras rules, which import the tables.
  schema: ["./src/db/schema.ts", "./src/db/card-names.ts"],
  out: "./drizzle",
  dbCredentials: {
    // Only db:migrate connects; db:generate works without it.
    url: process.env.DATABASE_URL ?? "",
  },
});
