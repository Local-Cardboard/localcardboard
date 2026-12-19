import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { Preview } from "../components/Preview";
import { fixture } from "../components/examples";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let element: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  element = document.createElement("div");
  document.body.append(element);
  root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  element.remove();
});
it("expands and collapses a suggestion preview", async () => {
  await act(async () => root.render(<Preview reply={fixture} />));
  const button = element.querySelector("button")!;
  expect(element.querySelectorAll("li")).toHaveLength(2);
  expect(button.textContent).toBe("Show all");
  await act(async () => button.click());
  expect(element.querySelectorAll("li")).toHaveLength(fixture.names.length);
  expect(element.textContent).toContain("Paper Harbor");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  await act(async () => button.click());
  expect(element.querySelectorAll("li")).toHaveLength(2);
});
it("honors a refusal", async () => {
  await act(async () =>
    root.render(
      <Preview reply={{ ok: false, refusal: "unavailable", message: "Please retry." }} />,
    ),
  );
  expect(element.querySelector("[role=alert]")?.textContent).toBe("Please retry.");
  expect(element.querySelector("button")).toBeNull();
});
it("handles a successful empty result", async () => {
  await act(async () => root.render(<Preview reply={{ ...fixture, names: [] }} />));
  expect(element.textContent).toBe("No suggestions");
});
