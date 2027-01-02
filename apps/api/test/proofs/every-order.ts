// Runs real code through every order of outside events. Each order starts anew, so `start` must
// leave nothing from the last one.

export interface Event {
  name: string;
  run: () => void;
}

export interface Play {
  // Every event that can come next, in an order that depends on the play so far alone.
  events(): Event[];
  // Lets everything the last event started run until it waits for another event.
  settle(): Promise<void>;
}

/** Calls `look` after each event and at the end of each order. Returns the number of orders. */
export async function everyOrder<P extends Play>(
  start: () => P,
  look: (play: P, steps: readonly string[], over: boolean) => void,
): Promise<number> {
  let orders = 0;
  // The event taken at each step, and how many there were to take.
  const path: { taken: number; of: number }[] = [];
  do {
    const play = start();
    const steps: string[] = [];
    for (;;) {
      const events = play.events();
      if (events.length === 0) break;
      const choice = (path[steps.length] ??= { taken: 0, of: events.length });
      if (choice.of !== events.length) {
        const next = events.map((event) => event.name).join(", ");
        throw new Error(
          `the same events led somewhere else after ${steps.join(" → ") || "start"}\n` +
            `Expected ${choice.of} choices, got ${events.length} (${next})`,
        );
      }
      const event = events[choice.taken]!;
      steps.push(event.name);
      event.run();
      await play.settle();
      look(play, steps, false);
    }
    look(play, steps, true);
    orders++;
    while (path.length > 0 && path.at(-1)!.taken + 1 === path.at(-1)!.of) path.pop();
    if (path.length > 0) path.at(-1)!.taken++;
  } while (path.length > 0);
  return orders;
}

// Node reads nothing from outside in these plays, so a few turns of its loop run all that one
// event leads to.
export async function turns(count = 4): Promise<void> {
  for (let k = 0; k < count; k++) await new Promise<void>((resolve) => setImmediate(resolve));
}
