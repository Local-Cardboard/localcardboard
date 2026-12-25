export class RequestLine {
  private active = 0;
  private readonly waiting = new Map<(admit: boolean) => void, number>();

  private stalled?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly maxWaiting: number,
    private readonly maxStallMs?: number,
  ) {}

  get idle() {
    return this.active === 0 && this.waiting.size === 0;
  }

  full(limit: number) {
    return this.active >= limit;
  }

  take(limit: number) {
    if (this.full(limit)) return false;
    this.active++;
    return true;
  }

  // Someone sent back to the line gets the place they had, ahead of those who came after `since`.
  // They get it in a full line too, or they would be turned away while newer players stay.
  wait(signal: AbortSignal, until: number, since = performance.now()) {
    const left = until - performance.now();
    const behind = [...this.waiting].filter(([, came]) => came > since);
    const full = this.waiting.size >= this.maxWaiting && !behind.length;
    if (left <= 0 || signal.aborted || full) return false;
    return new Promise<boolean>((resolve) => {
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, left);
      const finish = (admit: boolean) => {
        this.waiting.delete(finish);
        if (!this.waiting.size) clearTimeout(this.stalled);
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        const ready = admit && performance.now() < until;
        if (ready) this.active++;
        resolve(ready);
      };
      signal.addEventListener("abort", cancel, { once: true });
      for (const [wake] of behind) this.waiting.delete(wake);
      for (const [wake, came] of [[finish, since] as const, ...behind])
        this.waiting.set(wake, came);
      if (this.waiting.size === 1) this.watchProgress();
    });
  }

  release(limit: number) {
    this.active--;
    for (const wake of this.waiting.keys()) {
      if (this.active >= limit) break;
      wake(true);
    }
    this.watchProgress();
  }

  private watchProgress() {
    if (this.maxStallMs === undefined || !this.waiting.size) return;
    clearTimeout(this.stalled);
    this.stalled = setTimeout(() => {
      for (const wake of this.waiting.keys()) wake(false);
    }, this.maxStallMs);
  }
}
