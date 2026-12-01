import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// At most one request a second from this machine to Scryfall, its API and its file hosts
// alike, whichever process sends it (Ronny, Nov 27, 2026; decision 139).
// @internal Only tests read it: the turns below are longer (LOC-215).
export const SCRYFALL_GAP_MS = 1000;

// Turns start every TURN_MS, and a turn's request goes out in its first SEND_WINDOW_MS or
// not at all: one that wakes later takes another turn. So two calls in turns are more
// than 1,200 ms apart however late a process wakes. The 200 to spare are for what comes
// after the call: Scryfall's transport writes the request at the call, on a connection it
// opened before the turn, but the system may stop a process between the check and the
// write, and the network may hold a request on its way.
const TURN_MS = 1250;
const SEND_WINDOW_MS = 50;

// The machine holds its requests for at most a minute after a 429; a job asked to wait
// longer stops instead (decision 139). So a pause further off than this is left from
// before the machine restarted, when the clock had run further.
const LONGEST_PAUSE_MS = 60_000;

// The machine's monotonic clock, in milliseconds: one clock for every process, which
// setting the date never moves back. Node reads it as the time since the machine
// started; Bun's process.hrtime counts from the process's own start, so a turn would mean
// something else there, and Node runs everything (decision 86).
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
  // Calls `request` in a turn of its own and gives back what it returns. The call is made
  // in the same tick as the check that the turn is still open.
  send<T>(request: () => Promise<T>): Promise<T>;
  // Holds every request to Scryfall from this machine for `ms`, a minute at most, as
  // after a 429.
  pause(ms: number): Promise<void>;
}

interface ScryfallPaceOptions {
  // Each turn and each pause is a file of its own here, created only if it isn't there:
  // no process rewrites another's, so a process killed at any point leaves nothing
  // half-written.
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

  // When the latest pause ends. Files no request can use any more go on the way: a turn
  // whose window has closed, a pause that has ended or is left from before a restart. A
  // turn left from before a restart is only skipped, as a taken one, until it closes.
  async function pausedUntil(): Promise<number> {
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
    await Promise.all(done.map((name) => rm(join(dir, name), { force: true })));
    return Math.max(0, ...ends);
  }

  const turnFiles = (first: number, span: number) =>
    Array.from({ length: span }, (_, index) => join(dir, `turn-${first + index}`));
  const giveBack = (files: string[]) => Promise.all(files.map((file) => rm(file, { force: true })));

  function firstOpenTurn(): number {
    const at = now();
    const turn = Math.floor(at / TURN_MS);
    return at - turn * TURN_MS < SEND_WINDOW_MS ? turn : turn + 1;
  }

  // `span` free turns in a row. Their files are the reservation, made before sleeping, so
  // every process that asks later sees them. The run counts only if its first turn's
  // window is still open once all are made: a turn already used, and removed once its
  // window closed, can be made again by a process that stalled, but never sent in.
  async function claimTurns(span: number): Promise<number> {
    for (let first = firstOpenTurn(); ;) {
      const files = turnFiles(first, span);
      const made = await makeEach(files);
      if (made < span) {
        await giveBack(files.slice(0, made));
        first += made + 1;
      } else if (now() - first * TURN_MS < SEND_WINDOW_MS) {
        return first;
      } else {
        await giveBack(files);
        first = firstOpenTurn();
      }
    }
  }

  // Makes the files in order and stops at the first that another process holds: how many
  // it made.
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
      // A request holds one more turn in a row each time its process wakes too late, and
      // may go out until the last one's window closes, so a process whose timers always
      // run late still sends. No other process can send inside the run.
      for (let span = 1; ;) {
        await sleepUntil(await pausedUntil());
        const first = await claimTurns(span);
        await sleepUntil(first * TURN_MS);
        // A 429 while this one waited: its turns are given up, and the pause waited out.
        if ((await pausedUntil()) > now()) continue;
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
        // Another process recorded the same pause.
        if (!alreadyThere(error)) throw error;
      }
    },
  };
}

function alreadyThere(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "EEXIST";
}

// One folder for every process this account runs: every agent and tool on the server
// runs as one account. It comes from the account's own record, not HOME, so a process
// started with another HOME still takes its turn with the rest.
export const scryfallPace = createScryfallPace({
  dir: join(userInfo().homedir, ".cache", "localcardboard", "scryfall-pace"),
});
