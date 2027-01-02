import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { draw } from "./tiny-browser";

const modal = { loads: 0, here: true };

beforeEach(() => {
  modal.loads = 0;
  modal.here = true;
  vi.resetModules();
  vi.doMock("../components/ui/card-modal", () => {
    modal.loads++;
    if (!modal.here) throw new Error("Failed to load chunk");
    return { CardModal: () => "card modal" };
  });
});

async function mount(search: string, globals: Record<string, unknown> = {}) {
  const { OpenCard } = await import("../app/open-card");
  const location = new URL(`https://web.test/${search}`);
  const drawn = await draw(
    <AppRouterContext value={{ replace: vi.fn() } as never}>
      <SearchParamsContext value={location.searchParams}>
        <OpenCard mode="mock" />
      </SearchParamsContext>
    </AppRouterContext>,
    {
      location,
      history: { state: null, back: vi.fn(), replaceState: vi.fn() },
      fetch: () => new Promise(() => {}),
      ...globals,
    },
  );
  onTestFinished(drawn.close);
  return drawn;
}

it("does not load CardModal on the results page when no card is open", async () => {
  const drawn = await mount("?q=bolt");
  await drawn.wait(100);
  expect(modal.loads).toBe(0);
  expect(drawn.page.textContent).toBe("");
});

it("loads CardModal lazily once a card link is opened", async () => {
  const drawn = await mount("?card=bolt");
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(modal.loads).toBe(1);
    expect(drawn.page.textContent).toBe("card modal");
  });
});

it("reloads once when a stale deploy removed the CardModal chunk", async () => {
  modal.here = false;
  const reload = vi.fn<() => void>();
  const drawn = await mount("?card=bolt", {
    location: Object.assign(new URL("https://web.test/?card=bolt"), { reload }),
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    fetch: (input: unknown, init?: RequestInit) =>
      init?.method === "HEAD" ? Promise.resolve({ ok: true }) : new Promise(() => {}),
  });
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(reload).toHaveBeenCalledOnce();
  });
});

it("shows an offline fallback instead of crashing when CardModal fails to load offline, and recovers on retry", async () => {
  modal.here = false;
  const reload = vi.fn<() => void>();
  const drawn = await mount("?card=bolt", {
    location: Object.assign(new URL("https://web.test/?card=bolt"), { reload }),
    performance: { getEntriesByType: () => [{ type: "navigate" }] },
    fetch: () => Promise.reject(new Error("Offline")),
  });
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(drawn.page.textContent).toContain("This card didn’t load");
  });
  expect(reload).not.toHaveBeenCalled();

  modal.here = true;
  const tryAgain = drawn.page
    .all()
    .find((node) => node.tagName === "BUTTON" && node.textContent === "Try again")!;
  tryAgain.props.onClick!();
  await vi.waitFor(async () => {
    await drawn.wait();
    expect(drawn.page.textContent).toBe("card modal");
  });
  expect(reload).not.toHaveBeenCalled();
});
