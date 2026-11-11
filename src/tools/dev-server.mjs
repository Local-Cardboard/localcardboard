// The dev server a browser check runs against: the one already on port 3000, or
// one of its own for the length of the run.

import { spawn } from "node:child_process";

/**
 * Waits until `url` answers, starting `next dev` on 127.0.0.1:3000 when
 * nothing does. Any answer counts, a 500 too: a broken page is the caller's
 * to report, and the server is there. Resolves to a function that stops the
 * server it started, and does nothing when the server was someone else's.
 * `canStart: false` (the caller was pointed at a server elsewhere) throws
 * instead of starting one.
 */
export async function ensureDevServer(url, { canStart = true } = {}) {
  const up = () =>
    fetch(url).then(
      () => true,
      () => false,
    );
  if (await up()) return () => {};
  if (!canStart) throw new Error(`No dev server answers at ${url}.`);
  // Its own process group, so stopping it takes Next's child processes too.
  const ownServer = spawn("npx", ["next", "dev", "-H", "127.0.0.1", "-p", "3000"], {
    detached: true,
    stdio: "ignore",
  });
  const stop = () => process.kill(-ownServer.pid);
  const giveUp = Date.now() + 90_000;
  while (!(await up())) {
    if (Date.now() > giveUp) {
      stop();
      throw new Error(
        "The dev server didn't answer within 90s. Is port 3000 taken by something else?",
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return stop;
}
