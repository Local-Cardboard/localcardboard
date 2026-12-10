import { describe, expect, it } from "vitest";
import { createHttpClient } from "@/lib/http-client";
import { fetchMeta } from "@/lib/mtgjson/files";
import { fakeMtgjson, FIXTURE_DATE } from "./mtgjson-fixtures";

const metaFrom = (fake: ReturnType<typeof fakeMtgjson>) =>
  fetchMeta(createHttpClient({ fetch: fake.fetch, sleep: async () => {} }));

describe("fetchMeta", () => {
  it("reads the build's date and version", async () => {
    expect(await metaFrom(fakeMtgjson())).toEqual({
      date: FIXTURE_DATE,
      version: `5.3.0+${FIXTURE_DATE.replaceAll("-", "")}`,
    });
  });

  // The version goes into the run's counts, which Postgres stores as jsonb.
  it("refuses a version holding U+0000, so the failed run can still be logged", async () => {
    await expect(metaFrom(fakeMtgjson({ version: "5.3.0\u0000+1" }))).rejects.toThrow(
      "MTGJSON Meta.json: data.version: has U+0000 or half of a surrogate pair, which Postgres can't store",
    );
  });
});
