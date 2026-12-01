import { expect, test } from "vitest";

// Trial only (draft PR #824, never merges): a test file that takes 75 s, so the test file
// tripwire has a real file over its 60 s limit to catch.
test("takes longer than the tripwire's limit", async () => {
  await new Promise((resolve) => setTimeout(resolve, 75_000));
  expect(true).toBe(true);
}, 90_000);
