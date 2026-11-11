// Every animation we've seen, kept for a while after it finishes (the browser's
// getAnimations() drops finished ones), plus JS-driven motion detected from
// inline style changes.

import { animationTarget, camelToKebab, isToolUI } from "./dom";
import { rawPlaybackRate } from "./patches";
import { realTime } from "./realtime";
import { styleRuleOf } from "./rule";
import type { StyleRule } from "./types";

/** Naming the rule is an extra: a stylesheet it can't read must not stop the animation being seen. */
function ruleOrNone(anim: Animation): StyleRule | null {
  try {
    return styleRuleOf(anim);
  } catch (err) {
    console.warn("[motion-inspector] couldn't find an animation's stylesheet rule", err);
    return null;
  }
}

export interface SeenAnimation {
  anim: Animation;
  target: Element;
  startedAt: number; // virtual ms
  endedAt: number | null; // virtual ms
  endedReal: number | null;
  /** Real time at which prune first found its element off the page; null while it is on it. */
  offPageSince: number | null;
  canceled: boolean;
  /** The stylesheet rule that set it, read when it was first seen. */
  rule: StyleRule | null;
}

interface JsProp {
  changes: number[]; // virtual timestamps of recent changes
}

const KEEP_FINISHED_REAL_MS = 5000;
// JS motion = a property changed at least JS_MIN_CHANGES times, the last one
// within JS_ACTIVE_MS of virtual time.
const JS_MIN_CHANGES = 3;
const JS_ACTIVE_MS = 300;
const JS_BURST_GAP_MS = 150;

export class Registry {
  private seen = new Map<Animation, SeenAnimation>();
  private jsElements = new Map<Element, Map<string, JsProp>>();
  private lastStyle = new WeakMap<Element, Map<string, string>>();

  constructor(
    private readonly now: () => number, // virtual
    private readonly speed: () => number,
  ) {}

  /** Record an animation. Returns null for tool UI and targetless animations. */
  add(anim: Animation): SeenAnimation | null {
    const existing = this.seen.get(anim);
    if (existing) return existing;
    const target = animationTarget(anim);
    if (!target || isToolUI(target)) return null;
    const ct = typeof anim.currentTime === "number" ? anim.currentTime : 0;
    // Animation time runs at playbackRate per real ms; virtual time at speed per real ms.
    const rate = rawPlaybackRate(anim) || 1; // what the browser runs it at, our speed included
    const elapsedVirtual = (ct / rate) * this.speed();
    const entry: SeenAnimation = {
      anim,
      target,
      startedAt: this.now() - Math.max(0, elapsedVirtual),
      endedAt: null,
      endedReal: null,
      offPageSince: null,
      canceled: false,
      rule: ruleOrNone(anim),
    };
    this.seen.set(anim, entry);
    this.watchEnd(entry);
    return entry;
  }

  private watchEnd(entry: SeenAnimation): void {
    entry.anim.finished.then(
      () => this.markEnded(entry, false),
      () => this.markEnded(entry, true),
    );
  }

  /** A finished animation played again is running, not finished: wait for its next end. */
  private revive(entry: SeenAnimation): void {
    entry.endedAt = entry.endedReal = null;
    entry.canceled = false;
    this.watchEnd(entry);
  }

  private markEnded(entry: SeenAnimation, canceled: boolean): void {
    entry.endedAt = this.now();
    entry.endedReal = realTime.now();
    entry.canceled = canceled;
  }

  get(anim: Animation): SeenAnimation | undefined {
    return this.seen.get(anim);
  }

  /** Finished (not canceled) animations that ended within `withinVirtualMs`. */
  recentlyFinished(withinVirtualMs: number): SeenAnimation[] {
    const now = this.now();
    const out: SeenAnimation[] = [];
    for (const entry of this.seen.values()) {
      if (entry.endedAt !== null && entry.anim.playState === "running") this.revive(entry);
      if (entry.endedAt === null || entry.canceled) continue;
      if (now - entry.endedAt > withinVirtualMs) continue;
      if (!entry.target.isConnected) continue;
      out.push(entry);
    }
    return out;
  }

  /** Elements with any animation seen recently, or JS motion. */
  trackedElementCount(): number {
    const set = new Set<Element>();
    for (const entry of this.seen.values()) if (entry.target.isConnected) set.add(entry.target);
    for (const el of this.jsElements.keys()) if (el.isConnected) set.add(el);
    return set.size;
  }

  prune(): void {
    const real = realTime.now();
    for (const [anim, entry] of this.seen) {
      if (entry.endedAt !== null && anim.playState === "running") this.revive(entry);
      // An element off the page for a while lets go of its animation, finished or not
      // (an endless script animation never finishes, and would keep the element alive).
      if (entry.target.isConnected) entry.offPageSince = null;
      else entry.offPageSince ??= real;
      const gone = entry.offPageSince !== null && real - entry.offPageSince > KEEP_FINISHED_REAL_MS;
      const old = entry.endedReal !== null && real - entry.endedReal > KEEP_FINISHED_REAL_MS;
      if (gone || old) this.seen.delete(anim);
    }
    const now = this.now();
    for (const [el, props] of this.jsElements) {
      if (!el.isConnected) {
        this.jsElements.delete(el);
        continue;
      }
      for (const [prop, info] of props) {
        const last = info.changes[info.changes.length - 1];
        if (last === undefined || now - last > 10_000) props.delete(prop);
      }
      if (props.size === 0) this.jsElements.delete(el);
    }
  }

  // ---- JS-driven motion ----

  /** Called for each `style` attribute mutation. */
  noteStyleChange(el: Element): void {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) return;
    const style = el.style;
    const prev = this.lastStyle.get(el) ?? new Map<string, string>();
    const next = new Map<string, string>();
    for (let i = 0; i < style.length; i++) {
      const prop = style.item(i);
      next.set(prop, style.getPropertyValue(prop));
    }
    const changed: string[] = [];
    for (const [prop, value] of next) if (prev.get(prop) !== value) changed.push(prop);
    this.lastStyle.set(el, next);
    if (changed.length === 0) return;
    const now = this.now();
    let props = this.jsElements.get(el);
    if (!props) this.jsElements.set(el, (props = new Map()));
    for (const prop of changed) {
      const key = camelToKebab(prop);
      const info = props.get(key) ?? { changes: [] };
      info.changes.push(now);
      if (info.changes.length > 64) info.changes.splice(0, info.changes.length - 64);
      props.set(key, info);
    }
  }

  /** Elements with JS motion right now, with each moving property and when its burst started. */
  activeJsMotion(): { el: Element; props: { property: string; startedAt: number }[] }[] {
    const now = this.now();
    const out: { el: Element; props: { property: string; startedAt: number }[] }[] = [];
    for (const [el, props] of this.jsElements) {
      if (!el.isConnected || isToolUI(el)) continue;
      const active: { property: string; startedAt: number }[] = [];
      for (const [property, info] of props) {
        const c = info.changes;
        if (c.length < JS_MIN_CHANGES) continue;
        const last = c[c.length - 1]!;
        if (now - last > JS_ACTIVE_MS) continue;
        let i = c.length - 1;
        while (i > 0 && c[i]! - c[i - 1]! <= JS_BURST_GAP_MS) i--;
        if (c.length - i < JS_MIN_CHANGES) continue;
        active.push({ property, startedAt: c[i]! });
      }
      if (active.length) out.push({ el, props: active });
    }
    return out;
  }
}
