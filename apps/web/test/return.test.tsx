import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReloadOldResults } from "../app/return";

const MINUTE = 60_000;

/** Runs the page's own script in a browser with only what it uses. */
function load({ type = "navigate", path = "/", clockAhead = 0 } = {}) {
  const html = renderToStaticMarkup(<ReloadOldResults />);
  const script = html.slice(html.indexOf(">") + 1, html.lastIndexOf("</script>"));
  return (sinceRendered = 0) => {
    vi.setSystemTime(Date.now() + sinceRendered + clockAhead);
    const page = new EventTarget();
    const reload = vi.fn();
    const reset = vi.fn();
    const style = { visibility: "" };
    vi.stubGlobal("location", { pathname: path, reload });
    vi.stubGlobal("performance", { now: () => 0, getEntriesByType: () => [{ type }] });
    vi.stubGlobal("document", {
      readyState: "loading",
      documentElement: { style },
      querySelectorAll: () => [{ reset }],
    });
    vi.stubGlobal("scrollY", 0);
    vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
    vi.stubGlobal("dispatchEvent", page.dispatchEvent.bind(page));
    const returned = vi.fn();
    page.addEventListener("return", returned);
    new Function(script)();
    const send = (name: string, more = {}) =>
      page.dispatchEvent(Object.assign(new Event(name), more));
    return { send, reload, reset, returned, style };
  };
}

beforeEach(() => void vi.useFakeTimers({ now: Date.UTC(2026, 11, 25) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps results from memory for three minutes after they loaded, whatever the server's clock says", () => {
  const page = load({ clockAhead: 60 * MINUTE })();
  vi.advanceTimersByTime(3 * MINUTE);
  page.send("pageshow", { persisted: true });
  expect(page.reload).not.toHaveBeenCalled();
  expect(page.reset).toHaveBeenCalledOnce();
  expect(page.returned).toHaveBeenCalledOnce();

  vi.advanceTimersByTime(1);
  page.send("pageshow", { persisted: true });
  expect(page.reload).toHaveBeenCalledOnce();
  expect(page.returned).toHaveBeenCalledOnce();
  expect(page.style.visibility).toBe("hidden");
});

it("loads an old copy from disk again without showing it, once its scroll position is back", () => {
  const page = load({ type: "back_forward" })(4 * MINUTE);
  expect(page.style.visibility).toBe("hidden");
  expect(page.reload).not.toHaveBeenCalled();
  page.send("scroll");
  expect(page.reload).toHaveBeenCalledOnce();
});

it("counts a copy from disk from when the server made it", () => {
  const page = load({ type: "back_forward" })(2 * MINUTE);
  expect(page.style.visibility).toBe("");
  vi.advanceTimersByTime(2 * MINUTE);
  page.send("pageshow", { persisted: true });
  expect(page.reload).toHaveBeenCalledOnce();
});

it("never loads a page again after a reload, a first visit or on other pages", () => {
  for (const options of [{ type: "reload" }, {}, { type: "back_forward", path: "/kitchen-sink" }]) {
    const page = load(options)(60 * MINUTE);
    for (const name of ["pageshow", "scroll", "DOMContentLoaded"]) page.send(name);
    expect(page.reload).not.toHaveBeenCalled();
  }
});
