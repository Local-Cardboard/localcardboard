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

  it("keeps an AggregateError's own message beside those it holds", () => {
    const refused = [new Error("::1 refused"), new Error("127.0.0.1 refused")];
    expect(errorMessage(new AggregateError(refused, "no address answered"))).toBe(
      "no address answered: ::1 refused; 127.0.0.1 refused",
    );
    expect(errorMessage(new AggregateError([], "no address answered"))).toBe("no address answered");
  });

  it("says each error once when an error leads back to itself", () => {
    const outer = new Error("outer");
    outer.cause = new AggregateError([new Error("inner", { cause: outer })], "both", {
      cause: outer,
    });
    expect(errorMessage(outer)).toBe("outer: both: inner");
    const refused = new Error("refused");
    expect(errorMessage(new AggregateError([refused, refused, new Error("")], "both"))).toBe(
      "both: refused",
    );
  });
});
