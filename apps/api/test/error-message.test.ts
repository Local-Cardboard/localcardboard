import { describe, expect, it } from "vitest";
import { errorMessage } from "@/lib/error-message";

describe("errorMessage", () => {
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
