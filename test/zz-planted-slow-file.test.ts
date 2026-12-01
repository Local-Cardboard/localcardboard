import { expect, it } from "vitest";

// Planted for the tripwire's proof run; reverted before review.
it("takes 63 s", async () => {
  await new Promise((resolve) => setTimeout(resolve, 63_000));
  expect(true).toBe(true);
}, 70_000);
