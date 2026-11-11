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

/**
 * The current page's captures. Agentation keeps a page's notes under the path
 * it reads live, so a router move (no reload) changes the page under us:
 * every call reads the path again and, when it moved, loads that page's
 * captures (the last page's were saved on each change).
 */
export class CaptureStore {
  private captures = new Map<string, AnnotationCapture>();
  private path: string;
  /** Each page visited in this load, by path, so what storage refused to save survives a move and back. */
  private readonly pages = new Map<string, Map<string, AnnotationCapture>>();

  constructor(private readonly currentPath: () => string = () => location.pathname) {
    this.path = currentPath();
    this.load();
  }

  private get key(): string {
    return PREFIX + this.path;
  }

  /** Follows the route: a different path means that page's captures. */
  private follow(path = this.currentPath()): void {
    if (path === this.path) return;
    this.pages.set(this.path, this.captures);
    this.path = path;
    // Storage first, since another tab may have saved notes for the page since; then
    // what this tab held that storage hasn't (a save it refused).
    const known = this.pages.get(path);
    this.captures = new Map();
    this.load();
    for (const [id, c] of known ?? []) if (!this.captures.has(id)) this.captures.set(id, c);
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
    this.follow();
    return this.captures.get(id);
  }

  all(): AnnotationCapture[] {
    this.follow();
    return Array.from(this.captures.values());
  }

  /** `path`: the page the note was made on, when the page may have moved since. */
  set(capture: AnnotationCapture, path?: string): void {
    this.follow(path);
    this.captures.set(capture.id, capture);
    this.save();
  }

  updateComment(id: string, comment: string): void {
    this.follow();
    const c = this.captures.get(id);
    if (!c) return;
    c.comment = comment;
    this.save();
  }

  delete(ids: string[]): void {
    this.follow();
    let changed = false;
    for (const id of ids) changed = this.captures.delete(id) || changed;
    if (changed) this.save();
  }

  /** Drop captures whose annotation no longer exists in Agentation. */
  keepOnly(ids: Set<string>): void {
    this.follow();
    this.delete(Array.from(this.captures.keys()).filter((id) => !ids.has(id)));
  }
}
