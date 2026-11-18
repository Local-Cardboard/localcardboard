import { describe, expect, it } from "vitest";
import { afterToastExit } from "@/dev/motion-inspector/test-page/toast-exit";

// The toast demo on /motion-test frees its "Show toast" button when the exit animation
// ends, and also when it is cancelled: a cancelled animation's `finished` rejects, and
// before #460 that left the button doing nothing (Greptile on #460).
describe("the toast demo's afterToastExit", () => {
  it("hides the toast and frees the button when the exit animation finishes", async () => {
    const done: string[] = [];
    await afterToastExit(
      Promise.resolve(),
      () => done.push("hidden"),
      () => done.push("free"),
    );
    expect(done).toEqual(["hidden", "free"]);
  });

  it("frees the button, leaving the toast as it is, when the exit animation is cancelled", async () => {
    const done: string[] = [];
    const cancelled = Promise.reject(new DOMException("The user aborted a request.", "AbortError"));
    await afterToastExit(
      cancelled,
      () => done.push("hidden"),
      () => done.push("free"),
    );
    expect(done).toEqual(["free"]);
  });
});
