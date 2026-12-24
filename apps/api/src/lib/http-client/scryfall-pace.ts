import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const SCRYFALL_GAP_MS = 1000;

const SEND_WINDOW_MS = 50;
const CLOCK_SLACK_MS = 200;
const TURN_MS = SCRYFALL_GAP_MS + SEND_WINDOW_MS + CLOCK_SLACK_MS;

const LONGEST_PAUSE_MS = 60_000;

// All callers need the same monotonic clock to share turns. Node's process.hrtime
// uses the machine's clock. Bun counts from each process's own start.
function monotonicNow(): number {
  if (process.versions.bun) {
    throw new Error(
      "Not sent: requests to Scryfall go from Node, whose clock every process shares",
    );
  }
  return Number(process.hrtime.bigint() / 1_000_000n);
}

const SCRYFALL_ROOTS = ["scryfall.com", "scryfall.io"];

export function isScryfall(url: string): boolean {
  const host = new URL(url).hostname.replace(/\.+$/, "");
  return SCRYFALL_ROOTS.some((root) => host === root || host.endsWith(`.${root}`));
}

export interface ScryfallPace {
  send<T>(request: () => Promise<T>): Promise<T>;
  pause(ms: number): Promise<void>;
}

interface ScryfallPaceOptions {
  dir: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export function createScryfallPace(options: ScryfallPaceOptions): ScryfallPace {
  const { dir } = options;
  const now = options.now ?? monotonicNow;
  const sleep = options.sleep ?? ((ms: number) => delay(ms));

  async function sleepUntil(time: number) {
    for (let wait = time - now(); wait > 0; wait = time - now()) await sleep(wait);
  }

  async function readFolder(): Promise<{ pausedUntil: number; done: string[] }> {
    const names = await readdir(dir);
    const at = now();
    const ends: number[] = [];
    const done: string[] = [];
    for (const name of names) {
      const [, kind, time] = /^(turn|pause)-(\d+)$/.exec(name) ?? [];
      if (kind === "turn") {
        const start = Number(time) * TURN_MS;
        if (at - start >= SEND_WINDOW_MS) done.push(name);
      } else if (kind === "pause") {
        const end = Number(time);
        if (end <= at || end > at + LONGEST_PAUSE_MS) done.push(name);
        else ends.push(end);
      }
    }
    return { pausedUntil: Math.max(0, ...ends), done: done.map((name) => join(dir, name)) };
  }

  const turnFiles = (first: number, span: number) =>
    Array.from({ length: span }, (_, index) => join(dir, `turn-${first + index}`));
  const remove = (files: string[]) => Promise.all(files.map((file) => rm(file, { force: true })));

  function firstOpenTurn(): number {
    const at = now();
    const turn = Math.floor(at / TURN_MS);
    return at - turn * TURN_MS < SEND_WINDOW_MS ? turn : turn + 1;
  }

  async function claimTurns(span: number): Promise<number> {
    for (let first = firstOpenTurn(); ;) {
      const files = turnFiles(first, span);
      const made = await makeEach(files);
      if (made < span) {
        await remove(files.slice(0, made));
        first += made + 1;
      } else if (now() - first * TURN_MS < SEND_WINDOW_MS) {
        return first;
      } else {
        await remove(files);
        first = firstOpenTurn();
      }
    }
  }

  async function makeEach(files: string[]): Promise<number> {
    for (const [made, file] of files.entries()) {
      try {
        await writeFile(file, "", { flag: "wx" });
      } catch (error) {
        if (!alreadyThere(error)) throw error;
        return made;
      }
    }
    return files.length;
  }

  return {
    async send(request) {
      await mkdir(dir, { recursive: true });
      for (let span = 1; ;) {
        const { pausedUntil, done } = await readFolder();
        await remove(done);
        await sleepUntil(pausedUntil);
        const first = await claimTurns(span);
        await sleepUntil(first * TURN_MS);
        // Nothing is waited for between this check and the request, so a pause another
        // process writes meanwhile isn't missed.
        if ((await readFolder()).pausedUntil > now()) continue;
        if (now() < (first + span - 1) * TURN_MS + SEND_WINDOW_MS) return request();
        span++;
      }
    },

    async pause(ms) {
      await mkdir(dir, { recursive: true });
      const end = now() + Math.min(Math.ceil(ms), LONGEST_PAUSE_MS);
      try {
        await writeFile(join(dir, `pause-${end}`), "", { flag: "wx" });
      } catch (error) {
        if (!alreadyThere(error)) throw error;
      }
    },
  };
}

function alreadyThere(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "EEXIST";
}

export const scryfallPace = createScryfallPace({
  dir: join(userInfo().homedir, ".cache", "localcardboard", "scryfall-pace"),
});
