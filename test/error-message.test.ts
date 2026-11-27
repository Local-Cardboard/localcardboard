import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { errorMessage } from "@/lib/error-message";
import { openTestDatabase, type TestDatabase } from "./db";

let database: TestDatabase;

beforeAll(async () => {
  database = await openTestDatabase();
});
afterAll(async () => {
  await database.close();
});

async function failure(query: SQL): Promise<string> {
  try {
    await database.db.execute(query);
  } catch (error) {
    return errorMessage(error);
  }
  throw new Error("the query did not fail");
}

describe("errorMessage", () => {
  it("puts Postgres's reason and code before a failed query's SQL, and leaves out its parameters", async () => {
    const url = "postgresql://shop:hunter2@db.example.com/stock";
    const id = "zzz";
    expect(await failure(sql`SELECT ${url}::text AS url, ${id}::uuid AS id`)).toBe(
      'invalid input syntax for type uuid: "zzz" (code 22P02)\n' +
        "Failed query: SELECT $1::text AS url, $2::uuid AS id",
    );
  });
});
