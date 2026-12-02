import { execFile } from "node:child_process";
import { readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { isScryfall, SCRYFALL_GAP_MS } from "@/lib/http-client/scryfall-pace";
import { fakeMachine, gaps, paceFolder, paceOn } from "./fake-machine";

const run = promisify(execFile);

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

  it("keeps two callers in one process at least a second apart when they ask at the same moment", async () => {
    const machine = fakeMachine();
    const pace = paceOn(machine, await paceFolder());
    const { sent, request } = recorder(machine);

    await Promise.all([1, 2, 3].map(() => machine.run(() => pace.send(request))));

    expect(sent).toHaveLength(3);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("keeps two processes, each with its own pace on the one folder, at least a second apart", async () => {
    const machine = fakeMachine(40);
    const dir = await paceFolder();
    const first = paceOn(machine, dir);
    const second = paceOn(machine, dir);
    const { sent, request } = recorder(machine);

    await Promise.all(
      [first, second].flatMap((pace) => [1, 2, 3].map(() => machine.run(() => pace.send(request)))),
    );

    expect(sent).toHaveLength(6);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  // LOC-163: main's waitForTurn sent a search as soon as its sleep returned, so a sleep
  // 25 ms early sent it 975 ms after the last. The pace sleeps again until the turn has
  // started, and checks the time in the tick it sends.
  it("keeps requests a second apart when the timers of two processes fire early", async () => {
    const machine = fakeMachine(5000);
    const dir = await paceFolder();
    const paces = [1, 2].map(() => paceOn(machine, dir, machine.sleepEarly(25)));
    const { sent, request } = recorder(machine);

    await Promise.all(
      paces.map((pace) =>
        machine.run(async () => {
          for (let i = 0; i < 3; i++) await pace.send(request);
        }),
      ),
    );

    expect(sent).toHaveLength(6);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("gives up a turn its process wakes too late for, and sends in a later one", async () => {
    const machine = fakeMachine(500);
    const dir = await paceFolder();
    const late = paceOn(machine, dir, machine.sleepLate(150));
    const onTime = paceOn(machine, dir);
    const lateSends = recorder(machine);
    const onTimeSends = recorder(machine);

    await Promise.all([
      machine.run(() => late.send(lateSends.request)),
      ...[1, 2].map(() => machine.run(() => onTime.send(onTimeSends.request))),
    ]);

    expect(lateSends.sent).toHaveLength(1);
    expect(onTimeSends.sent).toHaveLength(2);
    for (const gap of gaps([...lateSends.sent, ...onTimeSends.sent])) {
      expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
    }
  });

  it("keeps any number of processes whose timers fire late by any amount at least a second apart", async () => {
    // A fixed sequence of lateness, so a failure repeats.
    let seed = 7;
    const lateness = () => {
      seed = (seed * 48271) % 2147483647;
      return seed % 300;
    };
    const machine = fakeMachine(1234);
    const dir = await paceFolder();
    const paces = [1, 2, 3].map(() => paceOn(machine, dir, (ms) => machine.sleep(ms + lateness())));
    const { sent, request } = recorder(machine);

    await Promise.all(
      paces.flatMap((pace) => [1, 2, 3, 4].map(() => machine.run(() => pace.send(request)))),
    );

    expect(sent).toHaveLength(12);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });

  it("reserves its turn before sleeping, so a process asking while it sleeps goes after it", async () => {
    const machine = fakeMachine(500);
    const dir = await paceFolder();
    let firstAsleep!: () => void;
    const asleep = new Promise<void>((resolve) => (firstAsleep = resolve));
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

  // Two real processes on the machine's own clock, each sending three times at once.
  it("keeps two real processes at least a second apart", { timeout: 60_000 }, async () => {
    const dir = await paceFolder();
    const sender = () =>
      run(resolve("node_modules/.bin/tsx"), [resolve("test/scryfall-pace-sender.ts"), dir, "3"]);

    const outputs = await Promise.all([sender(), sender()]);

    const sent = outputs.flatMap(({ stdout }) => stdout.trim().split("\n").map(Number));
    expect(sent).toHaveLength(6);
    for (const gap of gaps(sent)) expect(gap).toBeGreaterThanOrEqual(SCRYFALL_GAP_MS);
  });
});
