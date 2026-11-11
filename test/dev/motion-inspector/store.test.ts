import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CaptureStore } from "@/dev/motion-inspector/store";
import type { AnnotationCapture } from "@/dev/motion-inspector/types";

const capture = (id: string) => ({ id, comment: id }) as unknown as AnnotationCapture;

describe("CaptureStore across in-app page moves (#274)", () => {
  let data: Map<string, string>;
  beforeEach(() => {
    data = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("saves a capture under the page it was made on, after a move", () => {
    let path = "/motion-test";
    const store = new CaptureStore(() => path);
    path = "/preview";
    store.set(capture("a"));
    expect([...data.keys()]).toEqual(["motion-inspector:captures:v1:/preview"]);
  });

  it("shows each page its own captures, and finds them again on return", () => {
    let path = "/motion-test";
    const store = new CaptureStore(() => path);
    store.set(capture("a"));
    path = "/preview";
    expect(store.all()).toEqual([]);
    store.set(capture("b"));
    expect(store.get("a")).toBeUndefined();
    path = "/motion-test";
    expect(store.all().map((c) => c.id)).toEqual(["a"]);
  });

  it("keeps a capture storage refused to save across a move and back (Greptile, #267)", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: () => {},
    });
    let path = "/motion-test";
    const store = new CaptureStore(() => path);
    store.set(capture("a"));
    path = "/preview";
    expect(store.all()).toEqual([]);
    path = "/motion-test";
    expect(store.all().map((c) => c.id)).toEqual(["a"]);
  });

  it("on return reads what another tab saved for the page, keeping its own unsaved ones (Greptile, #267)", () => {
    let path = "/motion-test";
    const store = new CaptureStore(() => path);
    store.set(capture("a"));
    path = "/preview";
    store.all();
    // Another tab adds a note to /motion-test meanwhile.
    data.set(
      "motion-inspector:captures:v1:/motion-test",
      JSON.stringify({ captures: [capture("a"), capture("other-tab")] }),
    );
    path = "/motion-test";
    store.set(capture("c"));
    const saved = JSON.parse(data.get("motion-inspector:captures:v1:/motion-test")!) as {
      captures: { id: string }[];
    };
    expect(saved.captures.map((c) => c.id).sort()).toEqual(["a", "c", "other-tab"]);
  });

  it("deletes from the current page's captures only", () => {
    let path = "/motion-test";
    const store = new CaptureStore(() => path);
    store.set(capture("a"));
    path = "/preview";
    store.set(capture("b"));
    store.delete(["a", "b"]);
    expect([...data.keys()]).toEqual(["motion-inspector:captures:v1:/motion-test"]);
  });

  it("keepOnly and updateComment act on the current page", () => {
    let path = "/preview";
    const store = new CaptureStore(() => path);
    store.set(capture("b"));
    path = "/motion-test";
    store.set(capture("a"));
    store.updateComment("a", "new");
    store.keepOnly(new Set(["zzz"]));
    expect(data.has("motion-inspector:captures:v1:/motion-test")).toBe(false);
    expect(data.has("motion-inspector:captures:v1:/preview")).toBe(true);
  });

  it("prunes the page it is on after a move", () => {
    let path = "/motion-test";
    const store = new CaptureStore(() => path);
    store.set(capture("a"));
    path = "/preview";
    store.set(capture("b"));
    path = "/motion-test";
    store.keepOnly(new Set(["zzz"]));
    expect(data.has("motion-inspector:captures:v1:/motion-test")).toBe(false);
    expect(data.has("motion-inspector:captures:v1:/preview")).toBe(true);
  });

  it("saves a capture under the page it was made on when the page moved meanwhile", () => {
    let path = "/preview";
    const store = new CaptureStore(() => path);
    path = "/motion-test";
    store.set(capture("a"), "/preview");
    expect([...data.keys()]).toEqual(["motion-inspector:captures:v1:/preview"]);
    expect(store.all()).toEqual([]);
  });
});
