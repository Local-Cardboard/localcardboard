import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";

// Planted to trip the test file tripwire through hooks alone. Reverted before review.
beforeAll(() => delay(31_000));
afterAll(() => delay(31_000));

it("is fast itself", () => expect(1).toBe(1));
