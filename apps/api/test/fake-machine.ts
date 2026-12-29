import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { createScryfallPace, type ScryfallPace } from "@/lib/http-client/scryfall-pace";

// One clock for every sender in a test, as the machine's monotonic clock is for its
// processes. It moves only once every sender is asleep, to the earliest wake-up, so
// senders interleave as they would in real time and the test never waits.
export function fakeMachine(start = 0) {
  let time = start;
  let running = 0;
  const sleepers: { at: number; wake: () => void }[] = [];

  const advance = () => {
    if (running === 0 || sleepers.length < running) return;
    sleepers.sort((a, b) => a.at - b.at);
    const next = sleepers.shift()!;
    time = Math.max(time, next.at);
    next.wake();
  };

  const sleep = (ms: number) =>
    new Promise<void>((wake) => {
      sleepers.push({ at: time + ms, wake });
      advance();
    });

  return {
    now: () => time,
    sleep,
    // A process whose timers fire `ms` late.
    sleepLate: (ms: number) => (wait: number) => sleep(wait + ms),
    // A process whose timers fire `ms` early, as a timer may, though never at once.
    sleepEarly: (ms: number) => (wait: number) => sleep(Math.max(1, wait - ms)),
    // The system stops the awake process for `ms`, between two of its steps.
    stall: (ms: number) => {
      time += ms;
    },
    // Runs `work` as one sender: the clock doesn't move while it is awake.
    async run<T>(work: () => Promise<T>): Promise<T> {
      running++;
      try {
        return await work();
      } finally {
        running--;
        advance();
      }
    },
  };
}

export type FakeMachine = ReturnType<typeof fakeMachine>;

// A folder of the test's own for the paces it makes, removed when the test ends.
export async function paceFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "lcb-scryfall-pace-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// A pace in `dir` on the fake machine's clock, as a process of its own would make.
export function paceOn(
  machine: FakeMachine,
  dir: string,
  sleep: (ms: number) => Promise<void> = machine.sleep,
): ScryfallPace {
  return createScryfallPace({ dir, now: machine.now, sleep });
}

// A pace that counts the turns taken and sends at once, and keeps the pauses asked for.
export function countedPace() {
  const turns = { taken: 0 };
  const pauses: number[] = [];
  const pace: ScryfallPace = {
    send: (request) => {
      turns.taken++;
      return request();
    },
    pause: async (ms) => void pauses.push(ms),
  };
  return { pace, turns, pauses };
}

// The gaps between sends, in the order they went out.
export function gaps(times: number[]): number[] {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted.slice(1).map((time, index) => time - sorted[index]!);
}
