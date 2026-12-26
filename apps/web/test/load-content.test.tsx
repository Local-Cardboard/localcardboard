import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import type { CardModalProps } from "../components/ui/card-modal/context";
import { draw, found } from "./tiny-browser";

// The file with the code for a card that is here: whether the site still has it.
const file = { here: false, loads: 0 };
beforeEach(() => {
  file.loads = 0;
  vi.resetModules();
  vi.doMock("../components/ui/card-modal/content", () => {
    file.loads++;
    if (!file.here) throw new Error("Failed to load chunk");
    return { Content: () => "the card" };
  });
});

/** Opens a card whose details are here, on a page that was loaded or reloaded. */
async function open(type: "navigate" | "reload", online: boolean) {
  file.here = false;
  const net = { online };
  const reload = vi.fn<() => void>();
  const { useContent } = await import("../components/ui/card-modal/load-content");
  const { details } = found("a", ["a"]);
  let shown: ReturnType<typeof useContent>;
  const given = { details, status: "ready", printings: [], link: "/" } as unknown as CardModalProps;
  const Modal = () => {
    shown = useContent(given);
    return null;
  };
  const { wait, close } = await draw(<Modal />, {
    location: { href: "https://web.test/?card=bolt", reload },
    performance: { getEntriesByType: () => [{ type }] },
    fetch: () =>
      net.online ? Promise.resolve({ ok: true }) : Promise.reject(new Error("Offline")),
  });
  onTestFinished(close);
  await vi.waitFor(async () => {
    await wait();
    expect(reload.mock.calls.length > 0 || shown.props.status === "failed").toBe(true);
  });
  return { net, reload, wait, shown: () => shown };
}

it("reloads the card's address when a new version of the site no longer has the code", async () => {
  const card = await open("navigate", true);
  expect(card.reload).toHaveBeenCalledOnce();
});

it("doesn't reload by itself again after a reload, which could go on forever", async () => {
  const card = await open("reload", true);
  expect(card.reload).not.toHaveBeenCalled();
  expect(card.shown().props).toMatchObject({ status: "failed", name: "Bolt", details: undefined });
});

it("never reloads without a connection, and shows the card when trying again works", async () => {
  const card = await open("navigate", false);
  expect(card.reload).not.toHaveBeenCalled();
  file.here = true;
  card.shown().props.onRetry();
  await vi.waitFor(async () => {
    await card.wait();
    expect(card.shown().Content).toBeDefined();
  });
  expect(card.shown().props.status).toBe("ready");
  expect(card.reload).not.toHaveBeenCalled();
});

it("defers loading the modal content chunk until user intent instead of on module import", async () => {
  file.here = false;
  vi.stubGlobal("window", {});
  const { preloadContent } = await import("../components/ui/card-modal/load-content");
  expect(file.loads).toBe(0);
  // Concurrent intent calls share a single in-flight import.
  preloadContent();
  preloadContent();
  await vi.waitFor(() => expect(file.loads).toBe(1));
  vi.unstubAllGlobals();
});
