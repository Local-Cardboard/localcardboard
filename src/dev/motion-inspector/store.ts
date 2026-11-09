// Annotation captures, saved in localStorage next to Agentation's own
// annotations, plus the click-to-annotation matching.

import type { AnnotationCapture } from "./types";

/**
 * Agentation's annotation ID is Date.now() read in its click handler, which
 * runs just after ours. Pick the latest click stamped at or before the ID.
 */
export function pickPending<T extends { stamp: number }>(
  pending: T[],
  annotationId: number,
  windowMs = 2000,
): T | null {
  let best: T | null = null;
  for (const p of pending) {
    if (p.stamp > annotationId || annotationId - p.stamp > windowMs) continue;
    if (!best || p.stamp > best.stamp) best = p;
  }
  return best;
}

const PREFIX = "motion-inspector:captures:v1:";

export class CaptureStore {
  private captures = new Map<string, AnnotationCapture>();
  private readonly key: string;

  constructor(pathname: string) {
    this.key = PREFIX + pathname;
    this.load();
  }

  private load(): void {
    try {
      const raw = localStorage.getItem(this.key);
      if (!raw) return;
      const data = JSON.parse(raw) as { captures?: AnnotationCapture[] };
      for (const c of data.captures ?? []) this.captures.set(c.id, c);
    } catch {
      // unreadable or blocked storage: start empty
    }
  }

  private save(): void {
    try {
      if (this.captures.size === 0) localStorage.removeItem(this.key);
      else
        localStorage.setItem(
          this.key,
          JSON.stringify({ captures: Array.from(this.captures.values()) }),
        );
    } catch {
      // quota or blocked storage: captures still work for this page load
    }
  }

  get(id: string): AnnotationCapture | undefined {
    return this.captures.get(id);
  }

  all(): AnnotationCapture[] {
    return Array.from(this.captures.values());
  }

  set(capture: AnnotationCapture): void {
    this.captures.set(capture.id, capture);
    this.save();
  }

  updateComment(id: string, comment: string): void {
    const c = this.captures.get(id);
    if (!c) return;
    c.comment = comment;
    this.save();
  }

  delete(ids: string[]): void {
    let changed = false;
    for (const id of ids) changed = this.captures.delete(id) || changed;
    if (changed) this.save();
  }

  /** Drop captures whose annotation no longer exists in Agentation. */
  keepOnly(ids: Set<string>): void {
    this.delete(Array.from(this.captures.keys()).filter((id) => !ids.has(id)));
  }
}
