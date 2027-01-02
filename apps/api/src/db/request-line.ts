export class RequestLine {
  private active = 0;
  private readonly waiting = new Map<(admit: boolean) => void, number>();
  private lastCame = -Infinity;
  private readonly progressListeners = new Set<() => void>();

  private stalled?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly maxWaiting: number,
    private readonly maxStallMs?: number,
  ) {}

  get idle() {
    return this.active === 0 && this.waiting.size === 0;
  }

  get waitingCount() {
    return this.waiting.size;
  }

  onProgress(listener: () => void): () => void {
    this.progressListeners.add(listener);
    return () => {
      this.progressListeners.delete(listener);
    };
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
    if (left <= 0 || signal.aborted) return false;
    let behind: [(admit: boolean) => void, number][] | undefined;
    if (this.waiting.size > 0 && !(since >= this.lastCame)) {
      behind = [];
      for (const entry of this.waiting) {
        if (entry[1] > since) behind.push(entry);
      }
    }
    const full = this.waiting.size >= this.maxWaiting && !behind?.length;
    if (full) return false;
    return new Promise<boolean>((resolve) => {
      const cancel = () => finish(false);
      const timer = setTimeout(cancel, left);
      const finish = (admit: boolean) => {
        const removed = this.waiting.delete(finish);
        if (!this.waiting.size) {
          clearTimeout(this.stalled);
          this.lastCame = -Infinity;
        }
        clearTimeout(timer);
        signal.removeEventListener("abort", cancel);
        const ready = admit && performance.now() < until;
        if (ready) this.active++;
        if (removed && !admit) this.notifyProgress();
        resolve(ready);
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (behind?.length) {
        for (const [wake] of behind) this.waiting.delete(wake);
        this.waiting.set(finish, since);
        for (const [wake, came] of behind) this.waiting.set(wake, came);
        this.lastCame = behind.at(-1)![1];
      } else {
        this.waiting.set(finish, since);
        this.lastCame = since;
      }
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
    this.notifyProgress();
  }

  private notifyProgress() {
    if (!this.progressListeners.size) return;
    for (const listener of [...this.progressListeners]) listener();
  }

  private watchProgress() {
    if (this.maxStallMs === undefined || !this.waiting.size) return;
    clearTimeout(this.stalled);
    this.stalled = setTimeout(() => {
      for (const wake of this.waiting.keys()) wake(false);
    }, this.maxStallMs);
  }
}
