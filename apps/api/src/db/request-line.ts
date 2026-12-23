export class RequestLine {
  private active = 0;
  private readonly waiting = new Set<(admit: boolean) => void>();

  private stalled?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly maxWaiting: number,
    private readonly maxStallMs?: number,
  ) {}

  full(limit: number) {
    return this.active >= limit;
  }

  take(limit: number) {
    if (this.full(limit)) return false;
    this.active++;
    return true;
  }

  wait(signal: AbortSignal, until: number) {
    const left = until - performance.now();
    if (left <= 0 || signal.aborted || this.waiting.size >= this.maxWaiting) return false;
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
      this.waiting.add(finish);
      if (this.waiting.size === 1) this.watchProgress();
    });
  }

  release(limit: number) {
    this.active--;
    for (const wake of this.waiting) {
      if (this.active >= limit) break;
      wake(true);
    }
    this.watchProgress();
  }

  private watchProgress() {
    if (this.maxStallMs === undefined || !this.waiting.size) return;
    clearTimeout(this.stalled);
    this.stalled = setTimeout(() => {
      for (const wake of this.waiting) wake(false);
    }, this.maxStallMs);
  }
}
