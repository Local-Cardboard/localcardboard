import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createScryfallPace, isScryfall, SCRYFALL_GAP_MS } from "@/lib/http-client/scryfall-pace";
import { fakeMachine, gaps, paceFolder, paceOn } from "./fake-machine";

// Each send records when its request was called, on the machine's clock.
function recorder(machine: { now: () => number }) {
  const sent: number[] = [];
  const request = async () => {
    sent.push(machine.now());
  };
  return { sent, request };
}

describe("isScryfall", () => {
  it("covers Scryfall's API, its site and its file hosts, and nothing that only ends like them", () => {
    for (const url of [
      "https://api.scryfall.com/sets",
      "https://scryfall.com/docs/api",
      "https://data.scryfall.io/default-cards/x.jsonl.gz",
      "https://cards.scryfall.io/normal/front/x.jpg",
      "https://svgs.scryfall.io/sets/blb.svg",
      "https://API.SCRYFALL.COM./sets",
    ]) {
      expect(isScryfall(url), url).toBe(true);
    }
    for (const url of [
      "https://notscryfall.com/x",
      "https://scryfall.com.example.net/x",
      "https://mtgjson.com/api/v5/Meta.json",
      "http://127.0.0.1:3000/api/suggest",
    ]) {
      expect(isScryfall(url), url).toBe(false);
    }
  });
});

describe("the machine's turns for Scryfall", () => {
  it("sends at once when no other request is waiting", async () => {
    const machine = fakeMachine();
    const pace = paceOn(machine, await paceFolder());
    const { sent, request } = recorder(machine);

    await machine.run(() => pace.send(request));

    expect(sent).toEqual([0]);
  });

  it("keeps two sends a second apart at opposite edges of consecutive turns", async () => {
    const machine = fakeMachine(49);
    const dir = await paceFolder();
    const { sent, request } = recorder(machine);

    await machine.run(() => paceOn(machine, dir).send(request));
    await machine.run(() => paceOn(machine, dir).send(request));

    expect(gaps(sent)[0]).toBeGreaterThanOrEqual(1000);
    expect(sent).toEqual([49, 1250]);
  });

  it("keeps one caller's requests at least a second apart", async () => {
    const machine = fakeMachine(250);
    const pace = paceOn(machine, await paceFolder());
    const { sent, request } = recorder(machine);

    await machine.run(async () => {
      for (let i = 0; i < 4; i++) await pace.send(request);
    });

    expect(sent).toHaveLength(4);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
    // Not slower than a turn each, a turn being a second and a quarter.
    expect(sent.at(-1)!).toBeLessThanOrEqual(4 * 1.25 * SCRYFALL_GAP_MS);
  });

  it("reserves its turn before sleeping, so a process asking while it sleeps goes after it", async () => {
    const machine = fakeMachine(500);
    const dir = await paceFolder();
    const { promise: asleep, resolve: firstAsleep } = Promise.withResolvers<void>();
    const first = paceOn(machine, dir, (ms) => {
      firstAsleep();
      return machine.sleep(ms);
    });
    const second = paceOn(machine, dir);
    const order: string[] = [];
    const times: number[] = [];
    const as = (who: string) => async () => {
      order.push(who);
      times.push(machine.now());
    };

    await Promise.all([
      machine.run(() => first.send(as("first"))),
      machine.run(async () => {
        await asleep;
        return second.send(as("second"));
      }),
    ]);

    expect(order).toEqual(["first", "second"]);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("holds every process through another's pause, and a waiting one gives up its turn to wait it out", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const limited = paceOn(machine, dir);
    const waiting = paceOn(machine, dir);
    const later = paceOn(machine, dir);
    let waitingAsleep!: () => void;
    const asleep = new Promise<void>((resolve) => (waitingAsleep = resolve));
    const sleepy = paceOn(machine, dir, (ms) => {
      waitingAsleep();
      return machine.sleep(ms);
    });
    const { sent, request } = recorder(machine);

    await machine.run(() => waiting.send(request)); // at 0, so the next one sleeps
    await Promise.all([
      machine.run(() => sleepy.send(request)),
      machine.run(async () => {
        await asleep;
        await limited.pause(30_000);
        await later.send(request);
      }),
    ]);

    expect(sent).toHaveLength(3);
    expect(sent[0]).toBe(0);
    for (const time of sent.slice(1)) expect(time).toBeGreaterThanOrEqual(30_000);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("holds requests for a minute at most, however long the pause asked", async () => {
    const machine = fakeMachine();
    const pace = paceOn(machine, await paceFolder());
    const { sent, request } = recorder(machine);

    await machine.run(async () => {
      await pace.pause(3_600_000);
      await pace.send(request);
    });

    expect(sent[0]).toBeGreaterThanOrEqual(60_000);
    expect(sent[0]).toBeLessThan(60_000 + 2 * SCRYFALL_GAP_MS);
  });

  it("takes the same pause from two processes at once", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();

    await machine.run(() =>
      Promise.all([paceOn(machine, dir).pause(30_000), paceOn(machine, dir).pause(30_000)]),
    );

    expect(await readdir(dir)).toEqual(["pause-30000"]);
  });

  it("removes what no request can use, as two processes clear the same files at once", async () => {
    const machine = fakeMachine(1_000_000);
    const dir = await paceFolder();
    // Turns whose windows closed long before 1,000 s, an ended pause, and a pause left
    // from before a restart, when the clock had run further.
    const leftover = [
      ...Array.from({ length: 100 }, (_, turn) => `turn-${turn}`),
      "pause-999000",
      "pause-999999999",
    ];
    await Promise.all(leftover.map((name) => writeFile(join(dir, name), "")));
    const { sent, request } = recorder(machine);

    await Promise.all(
      [paceOn(machine, dir), paceOn(machine, dir)].map((pace) =>
        machine.run(() => pace.send(request)),
      ),
    );

    expect(sent).toHaveLength(2);
    expect(sent[0]).toBeLessThan(1_000_000 + 2 * SCRYFALL_GAP_MS);
    const kept = await readdir(dir);
    expect(kept.filter((name) => leftover.includes(name))).toEqual([]);
  });

  it("skips a turn left from before a restart as a taken one", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    await writeFile(join(dir, "turn-0"), "");
    const { sent, request } = recorder(machine);

    await machine.run(() => paceOn(machine, dir).send(request));

    expect(sent[0]).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
    expect(sent[0]).toBeLessThan(2 * SCRYFALL_GAP_MS);
  });

  it("leaves every turn other processes hold, however far ahead", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    // A queue over ten minutes long: turns held by processes still asleep.
    const held = Array.from({ length: 560 }, (_, index) => `turn-${index + 1}`);
    await Promise.all(held.map((name) => writeFile(join(dir, name), "")));
    const { sent, request } = recorder(machine);

    await machine.run(() => paceOn(machine, dir).send(request));

    expect(sent).toEqual([0]);
    const kept = await readdir(dir);
    expect(held.filter((name) => !kept.includes(name))).toEqual([]);
  });

  it("keeps requests a second apart when the system stops a late process for 49 ms between its check and its call", async () => {
    const machine = fakeMachine();
    const dir = await paceFolder();
    const late = paceOn(machine, dir, machine.sleepLate(85));
    const onTime = paceOn(machine, dir);
    const sent: number[] = [];
    const stalled = async () => {
      machine.stall(49);
      sent.push(machine.now());
    };
    const request = async () => {
      sent.push(machine.now());
    };

    await Promise.all([
      ...[1, 2].map(() => machine.run(() => late.send(stalled))),
      ...[1, 2].map(() => machine.run(() => onTime.send(request))),
    ]);

    expect(sent).toHaveLength(4);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("sends nothing when it can't keep its turns", async () => {
    const machine = fakeMachine();
    const file = join(await paceFolder(), "not-a-folder");
    await writeFile(file, "");
    const { sent, request } = recorder(machine);

    await expect(machine.run(() => paceOn(machine, file).send(request))).rejects.toThrow();

    expect(sent).toEqual([]);
  });

  it("releases an unused turn file when aborted before dispatch, so a healthy caller reuses that turn with no extra 1.25s delay", async () => {
    const dir = await paceFolder();
    let clock = 0;
    const wakeSleepers: (() => void)[] = [];
    const sleep = (_ms: number) =>
      new Promise<void>((resolve) => {
        wakeSleepers.push(resolve);
      });
    const pace = createScryfallPace({ dir, now: () => clock, sleep });

    // Occupy turn-0 at t=0 so the next open turn is turn-1 (starts at 1250 ms)
    const sent: { who: string; at: number }[] = [];
    await pace.send(async () => {
      sent.push({ who: "initial", at: clock });
    });
    expect(await readdir(dir)).toEqual(["turn-0"]);

    // 4 consecutive callers claim turn-1, wait on it, and abort before dispatch
    for (let i = 0; i < 4; i++) {
      const sleepersBefore = wakeSleepers.length;
      const controller = new AbortController();
      const pending = pace.send(async () => {
        sent.push({ who: `aborted-${i}`, at: clock });
      }, controller.signal);
      // Wait until turn-1 is claimed AND sleepUntil has entered sleep()
      while (wakeSleepers.length < sleepersBefore + 1) {
        await new Promise((r) => setImmediate(r));
      }
      expect((await readdir(dir)).sort()).toEqual(["turn-0", "turn-1"]);

      controller.abort();
      await expect(pending).rejects.toThrow();
      // Unused turn-1 file must be removed immediately before send() rejects
      expect(await readdir(dir)).toEqual(["turn-0"]);
    }

    // Healthy caller claims the exact same turn-1 (not turn-5!) and dispatches at t=1250
    const sleepersBeforeHealthy = wakeSleepers.length;
    const healthy = pace.send(async () => {
      sent.push({ who: "healthy", at: clock });
    });
    while (wakeSleepers.length < sleepersBeforeHealthy + 1) {
      await new Promise((r) => setImmediate(r));
    }
    expect((await readdir(dir)).sort()).toEqual(["turn-0", "turn-1"]);
    clock = 1250;
    for (const wake of wakeSleepers.splice(0)) wake();
    await healthy;

    expect(sent).toEqual([
      { who: "initial", at: 0 },
      { who: "healthy", at: 1250 },
    ]);
  });

  it("cancels real timer waits immediately on abort and keeps turn files once request() has been dispatched", async () => {
    // Part 1: real default delay() sleep aborts immediately without waiting 1.25s and unlinks the unused turn
    const realDir = await paceFolder();
    const realPace = createScryfallPace({ dir: realDir });
    await realPace.send(async () => {});
    const initialFiles = await readdir(realDir);
    expect(initialFiles).toHaveLength(1);

    const cReal = new AbortController();
    let ran = false;
    const startedAt = performance.now();
    const pendingReal = realPace.send(async () => {
      ran = true;
    }, cReal.signal);
    while ((await readdir(realDir)).length < 2) {
      await new Promise((r) => setTimeout(r, 5));
    }
    cReal.abort();
    await expect(pendingReal).rejects.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(500);
    expect(ran).toBe(false);
    expect(await readdir(realDir)).toEqual(initialFiles);

    // Part 2: once request() is invoked, aborting mid-request must NOT delete the turn file
    const dir = await paceFolder();
    let clock = 0;
    const pace = createScryfallPace({
      dir,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    const { promise: dispatched, resolve: notifyDispatched } = Promise.withResolvers<void>();
    const { promise: finishFirst, resolve: releaseFirst } = Promise.withResolvers<void>();
    const cMid = new AbortController();
    const first = pace.send(async () => {
      notifyDispatched();
      await finishFirst;
      throw new Error("aborted mid-request");
    }, cMid.signal);

    await dispatched;
    cMid.abort();
    releaseFirst();
    await expect(first).rejects.toThrow("aborted mid-request");

    // turn-0 MUST remain on disk so the next caller waits >= 1000ms (turn-1 at 1250ms)
    expect(await readdir(dir)).toEqual(["turn-0"]);
    let secondAt = -1;
    await pace.send(async () => {
      secondAt = clock;
    });
    expect(secondAt).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });
});
